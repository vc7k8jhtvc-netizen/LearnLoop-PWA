import type { AutoSyncScheduler, AutoSyncTrigger } from '../../lib/autoSync'
import { PendingCloudClearRegistry } from './pendingClearRegistry'
import { buildSyncRequestOptions, planPostSyncContinuation } from './syncRunPlan'
import { captureClearVersions } from '../../lib/merge/clearRecords'
import {
  GitHubSyncError,
  RemoteDroppedRecordsError,
  RemotePlaintextError,
  clearGitHubSyncCache,
  getSyncRetryAfterMs,
  isPassphraseVerificationSkippableError,
  isRetryableSyncError,
  mergeProgressWithTombstoneProtection,
  promotePostClearLocalRecords,
  rotateSyncPassphrase,
  syncWithGitHub,
  type SyncOptions,
  type SyncResult,
} from '../../lib/githubSync'
import { fetchRemoteProgress } from '../../lib/githubSync/transport'
import {
  type PendingPassphraseRotation,
  clearPendingPassphraseRotation,
  loadPendingPassphraseRotation,
  savePendingPassphraseRotation,
} from '../../lib/githubSync/pendingRotation'
import { isIdbUnavailableError } from '../../lib/idbClient'
import { type ClearProgressOptions, canonicalProgressFingerprint } from '../../lib/merge'
import { hasValidSyncCredentials, normalizeSyncPassphrase, validateSyncPassphrase } from '../../lib/syncCredentials'
import {
  acknowledgeProgressRevision,
  buildSyncTargetBinding,
  isSameSyncTarget,
  saveProgress,
  saveSyncCredentials,
  type SaveProgressResult,
} from '../../lib/storage'
import type {
  LocalSettings,
  PendingCloudClear,
  SyncCredentials,
  SyncTargetBinding,
  SyncableProgress,
} from '../../types'

export const MAX_SYNC_CHAIN_DEPTH = 4

function isNetworkOrAbortError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  if (err instanceof GitHubSyncError && err.retryable && err.status === undefined) {
    return true
  }
  return false
}

export interface CloudSyncState {
  syncing: boolean
  syncPending: boolean
  syncError: boolean
}

export interface CloudSyncControllerDeps {
  getProgress: () => SyncableProgress
  setProgress: (next: SyncableProgress) => void
  getSettings: () => LocalSettings
  getCredentials: () => SyncCredentials
  persistLastSyncedAt: (syncedAt: number) => Promise<boolean> | boolean
  reconcileActiveRouteAfterMerge: (mergedLatest: SyncableProgress, sourceLabel: string) => void
  onMissingCredentials?: () => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
  onStateChange?: (state: CloudSyncState) => void
  syncWithGitHubFn?: (
    local: SyncableProgress,
    settings: LocalSettings,
    credentials: SyncCredentials,
    options?: SyncOptions,
  ) => Promise<SyncResult>
  saveProgressFn?: (progress: SyncableProgress) => Promise<SaveProgressResult | void>
  acknowledgeRevisionFn?: (revision: number) => void
  clearRemoteCacheFn?: () => void
  confirmPlaintextMigrationFn?: (detail?: { summary?: string; sha?: string }) => boolean | Promise<boolean>
  loadPendingCloudClearFn?: () => Promise<PendingCloudClear | PendingCloudClear[] | null>
  savePendingCloudClearFn?: (intent: PendingCloudClear) => Promise<void>
  clearPendingCloudClearFn?: (intent: PendingCloudClear) => Promise<void>
  onPendingClearChange?: (hasActive: boolean) => void
  isOfflineFn?: () => boolean
  isHiddenFn?: () => boolean
  savePendingPassphraseRotationFn?: (pending: PendingPassphraseRotation) => Promise<void>
  loadPendingPassphraseRotationFn?: () => Promise<PendingPassphraseRotation | null>
  clearPendingPassphraseRotationFn?: () => Promise<void>
  persistRecoveredCredentialsFn?: (next: SyncCredentials) => Promise<boolean>
}

/**
 * Framework-agnostic cloud sync coordinator that preserves dirty state across
 * concurrent local edits, progress resets, and sync configuration changes.
 */
export class CloudSyncController {
  private readonly deps: CloudSyncControllerDeps
  private scheduler: AutoSyncScheduler | null = null

  private syncing = false
  private syncPending = false
  private syncError = false
  private syncingInFlight = false
  private syncConfigEpoch = 0
  private progressResetEpoch = 0
  private pendingResync: { silent: boolean } | null = null
  private readonly pendingCloudClears = new PendingCloudClearRegistry()
  private lastSyncedFingerprint: string | null = null
  private lastSilentErrorMsg: string | null = null
  private rotatePersistContext: { target: SyncTargetBinding | null } | null = null

  constructor(deps: CloudSyncControllerDeps) {
    this.deps = deps
  }

  attachScheduler(scheduler: AutoSyncScheduler | null): void {
    this.scheduler = scheduler
    if (scheduler && this.hasActivePendingCloudClear()) {
      scheduler.markDirty()
    }
  }

  getPendingCloudClear(settings = this.deps.getSettings()): PendingCloudClear | null {
    return this.pendingCloudClears.get(settings)
  }

  hasActivePendingCloudClear(settings = this.deps.getSettings()): boolean {
    return this.pendingCloudClears.get(settings) !== null
  }

  hydratePendingCloudClear(saved: PendingCloudClear | PendingCloudClear[] | null): void {
    this.pendingCloudClears.add(Array.isArray(saved) ? saved : saved ? [saved] : [])
    const active = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(active)
    if (active) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    }
  }

  async registerPendingCloudClear(
    options: ClearProgressOptions,
    requestedAt = Date.now(),
    snapshot = this.deps.getProgress(),
  ): Promise<PendingCloudClear> {
    const target = buildSyncTargetBinding(this.deps.getSettings())
    if (!target) throw new Error('云端同步目标无效，请先检查同步设置')
    const incoming: PendingCloudClear = {
      target,
      operationId: `clear-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`,
      includeNotes: Boolean(options.includeNotes),
      includeStarred: Boolean(options.includeStarred),
      clearVersions: captureClearVersions(snapshot, options),
      requestedAt,
    }
    await this.deps.savePendingCloudClearFn?.(incoming)
    this.hydratePendingCloudClear(incoming)
    return incoming
  }

  getState(): CloudSyncState {
    return {
      syncing: this.syncing,
      syncPending: this.syncPending,
      syncError: this.syncError,
    }
  }

  getLastSyncedFingerprint(): string | null {
    return this.lastSyncedFingerprint
  }

  private emitState(): void {
    this.deps.onStateChange?.(this.getState())
  }

  private cancelAfterProgressReset(): void {
    const keepDirty = this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? false)
    this.scheduler?.onSyncCancelled({ keepDirty, reschedule: keepDirty })
    this.pendingResync = null
    if (keepDirty) {
      this.scheduler?.markDirty()
    }
    this.setSyncState({ syncPending: keepDirty })
  }

  private setSyncState(patch: Partial<CloudSyncState>): void {
    let changed = false
    if (patch.syncing !== undefined && patch.syncing !== this.syncing) {
      this.syncing = patch.syncing
      changed = true
    }
    if (patch.syncPending !== undefined && patch.syncPending !== this.syncPending) {
      this.syncPending = patch.syncPending
      changed = true
    }
    if (patch.syncError !== undefined && patch.syncError !== this.syncError) {
      this.syncError = patch.syncError
      changed = true
    }
    if (changed) {
      this.emitState()
    }
  }

  async runSync(
    silent = false,
    allowPlaintextMigration = false,
    chainDepth = 0,
    trigger?: AutoSyncTrigger,
    expectedPlaintextSha?: string,
  ): Promise<void> {
    const creds = this.deps.getCredentials()
    const settingsAtStart = this.deps.getSettings()
    const targetAtStart = buildSyncTargetBinding(settingsAtStart)
    if (!hasValidSyncCredentials(creds)) {
      if (!silent) {
        this.deps.onMissingCredentials?.()
      }
      return
    }
    if (!targetAtStart) {
      if (!silent) {
        this.deps.notify('云同步目标配置无效，请检查 GitHub 用户名、仓库名、分支名与文件路径', 'error')
      }
      return
    }
    const retryDelay = this.scheduler?.getServerRetryDelay() ?? 0
    if (retryDelay > 0) {
      if (!silent) this.deps.notify(`GitHub 正在限流，请在 ${Math.ceil(retryDelay / 1000)} 秒后重试`, 'info')
      return
    }
    const isOffline = this.deps.isOfflineFn?.() ?? (typeof navigator !== 'undefined' && navigator.onLine === false)
    if (isOffline) {
      if (!silent) {
        this.deps.notify('当前处于离线状态，学习进度已安全暂存在本机，恢复联网后将自动加密同步', 'info')
      }
      return
    }
    if (this.syncingInFlight) {
      this.pendingResync = {
        silent: this.pendingResync ? this.pendingResync.silent && silent : silent,
      }
      return
    }
    if (!silent) {
      this.lastSilentErrorMsg = null
    }
    this.scheduler?.onSyncStarted()
    const syncEpoch = this.syncConfigEpoch
    const resetEpoch = this.progressResetEpoch
    this.syncingInFlight = true
    this.setSyncState({ syncing: true, syncError: false })

    let shouldRetryWithPlaintext = false
    let plaintextRetrySha: string | undefined
    let syncSucceeded = false
    let cancelledByConfig = false

    const syncFn = this.deps.syncWithGitHubFn ?? syncWithGitHub
    const saveFn = this.deps.saveProgressFn ?? saveProgress
    const ackRevFn = this.deps.acknowledgeRevisionFn ?? acknowledgeProgressRevision

    syncFlow: {
      try {
        if (this.deps.loadPendingCloudClearFn) {
          try {
            this.hydratePendingCloudClear(await this.deps.loadPendingCloudClearFn())
          } catch {
            // Ignore storage read error; continue with in-memory pendingCloudClear
          }
        }

        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        const currentTarget = buildSyncTargetBinding(this.deps.getSettings())
        if (
          this.syncConfigEpoch !== syncEpoch ||
          (targetAtStart && currentTarget && !isSameSyncTarget(targetAtStart, currentTarget))
        ) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }
        const consumedPendingClear = this.getPendingCloudClear(settingsAtStart)

        const beforeRequest = this.deps.getProgress()
        const result = await syncFn(
          beforeRequest,
          settingsAtStart,
          creds,
          buildSyncRequestOptions(consumedPendingClear, { allowPlaintextMigration, expectedPlaintextSha }),
        )

        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }

        // Re-merge with latest progress to preserve any local edits made while sync was in flight
        const currentProgress = this.deps.getProgress()
        const latestLocal =
          consumedPendingClear && currentProgress !== beforeRequest
            ? promotePostClearLocalRecords(
                currentProgress,
                result.progress,
                consumedPendingClear.requestedAt,
                consumedPendingClear,
                beforeRequest,
              )
            : currentProgress
        const mergedLatest = mergeProgressWithTombstoneProtection(latestLocal, result.progress)
        this.deps.setProgress(mergedLatest)

        // Isolate local storage write failures from cloud sync failures so local I/O errors
        // never trip the permanent cloud sync circuit breaker
        let saveResult: SaveProgressResult | void
        try {
          saveResult = await saveFn(mergedLatest)
        } catch (saveErr) {
          if (this.progressResetEpoch !== resetEpoch) {
            this.cancelAfterProgressReset()
            return
          }
          if (this.syncConfigEpoch !== syncEpoch) {
            cancelledByConfig = true
            this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
            this.setSyncState({ syncPending: true })
            break syncFlow
          }
          this.pendingResync = null
          if (this.hasActivePendingCloudClear()) {
            this.scheduler?.markDirty()
          }
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({
            syncPending: this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? true),
          })
          const msg = saveErr instanceof Error ? saveErr.message : '本地保存同步进度失败'
          this.deps.notify(msg, 'error')
          return
        }

        // Re-check reset & config epochs after awaiting local storage write
        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }

        if (saveResult?.mergedExternal && saveResult.data) {
          const adopted = mergeProgressWithTombstoneProtection(this.deps.getProgress(), saveResult.data)
          this.deps.setProgress(adopted)
          if (
            saveResult.idbSaved &&
            canonicalProgressFingerprint(adopted) === canonicalProgressFingerprint(saveResult.data)
          ) {
            ackRevFn(saveResult.revision)
          }
        }

        // Only clear persisted clear intent once BOTH remote write and local save have succeeded.
        // A failed two-store deletion must keep the in-memory intent so a later sync retries it.
        if (consumedPendingClear) {
          if (this.deps.clearPendingCloudClearFn) {
            try {
              await this.deps.clearPendingCloudClearFn(consumedPendingClear)
            } catch (clearErr) {
              this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
              this.setSyncState({ syncPending: true })
              this.deps.notify(
                clearErr instanceof Error
                  ? `云端记录已清除，但待清除标记未能安全删除：${clearErr.message}`
                  : '云端记录已清除，但待清除标记未能安全删除；下次同步将继续重试',
                'error',
              )
              break syncFlow
            }
          }
          this.pendingCloudClears.delete(consumedPendingClear)
          this.deps.onPendingClearChange?.(this.hasActivePendingCloudClear())
          const resetAdvanced = this.progressResetEpoch !== resetEpoch
          const configAdvanced = this.syncConfigEpoch !== syncEpoch
          if (resetAdvanced || configAdvanced) {
            if (resetAdvanced) {
              this.cancelAfterProgressReset()
            } else {
              cancelledByConfig = true
              this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
              this.setSyncState({ syncPending: true })
            }
            break syncFlow
          }
        }

        // Re-read current progress AFTER saveProgress resolves so edits made during local I/O remain dirty
        const latestProgress = this.deps.getProgress()
        this.deps.reconcileActiveRouteAfterMerge(latestProgress, '其他设备')

        const remoteFp = canonicalProgressFingerprint(result.progress)
        const latestFp = canonicalProgressFingerprint(latestProgress)
        this.lastSyncedFingerprint = remoteFp
        this.lastSilentErrorMsg = null
        syncSucceeded = true

        const remainingClearActive = this.hasActivePendingCloudClear()
        const continuation = planPostSyncContinuation({
          latestFingerprint: latestFp,
          remoteFingerprint: remoteFp,
          remainingClearActive,
          chainDepth,
          pendingResync: this.pendingResync,
          maxChainDepth: MAX_SYNC_CHAIN_DEPTH,
        })
        this.pendingResync = continuation.pendingResync
        this.scheduler?.onSyncSucceeded({
          pushed: result.pushed,
          stillDirty: continuation.stillDirty,
          hasPendingResync: syncSucceeded && continuation.willChainResync,
        })
        this.setSyncState({
          syncPending: remainingClearActive || (this.scheduler?.isDirty() ?? continuation.stillDirty),
        })

        try {
          await this.deps.persistLastSyncedAt(result.syncedAt)
        } catch {
          // Synced timestamp is advisory UI state; a failed write must not fail the sync.
        }

        if (!silent || result.upgradedFromPlaintext || Boolean(consumedPendingClear)) {
          this.deps.notify(result.summary, result.upgradedFromPlaintext ? 'info' : 'success')
        }
      } catch (err) {
        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }
        if (err instanceof RemotePlaintextError && !silent && !allowPlaintextMigration) {
          const confirmFn = this.deps.confirmPlaintextMigrationFn
          shouldRetryWithPlaintext = confirmFn
            ? Boolean(await confirmFn({ summary: err.summary, sha: err.sha }))
            : false
          if (shouldRetryWithPlaintext) plaintextRetrySha = err.sha
          if (this.progressResetEpoch !== resetEpoch) {
            this.cancelAfterProgressReset()
            return
          }
          if (this.syncConfigEpoch !== syncEpoch) {
            cancelledByConfig = true
            this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
            this.setSyncState({ syncPending: true })
            break syncFlow
          }
        }
        if (!shouldRetryWithPlaintext) {
          this.pendingResync = null
          if (this.hasActivePendingCloudClear()) {
            this.scheduler?.markDirty()
          }
          const isHidden =
            this.deps.isHiddenFn?.() ?? (typeof document !== 'undefined' && document.visibilityState === 'hidden')
          const skipBackoff = trigger === 'background_flush' && isHidden && isNetworkOrAbortError(err)

          this.scheduler?.onSyncFailed({
            retryable: isRetryableSyncError(err),
            retryAfterMs: getSyncRetryAfterMs(err),
            skipBackoff,
          })
          this.setSyncState({
            syncPending: this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? false),
          })
          if (!skipBackoff) {
            this.setSyncState({ syncError: true })
            const msg = err instanceof Error ? err.message : '同步失败'
            if (silent) {
              if (this.lastSilentErrorMsg !== msg) {
                this.lastSilentErrorMsg = msg
                this.deps.notify(`自动同步未完成（本地已保存）：${msg}`, 'error')
              }
            } else {
              this.lastSilentErrorMsg = null
              this.deps.notify(msg, 'error')
            }
          }
        }
      } finally {
        this.syncingInFlight = false
        this.setSyncState({ syncing: false })
      }
    }

    if (shouldRetryWithPlaintext) {
      await this.runSync(false, true, chainDepth, trigger, plaintextRetrySha)
      return
    }
    const queued = this.pendingResync
    const canChain =
      queued &&
      chainDepth < MAX_SYNC_CHAIN_DEPTH &&
      ((syncSucceeded && (chainDepth < 1 || !queued.silent || this.hasActivePendingCloudClear())) ||
        (cancelledByConfig && (!queued.silent || this.hasActivePendingCloudClear())))
    if (canChain && queued) {
      this.pendingResync = null
      await this.runSync(queued.silent, false, chainDepth + 1, trigger)
    } else {
      if (queued && chainDepth >= MAX_SYNC_CHAIN_DEPTH) {
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: true })
      }
      this.pendingResync = null
    }
  }

  private async savePendingRotation(pending: PendingPassphraseRotation): Promise<boolean> {
    const saveFn = this.deps.savePendingPassphraseRotationFn ?? savePendingPassphraseRotation
    try {
      await saveFn(pending)
      return true
    } catch (err) {
      // Environments without IndexedDB cannot store credentials either; keep the
      // legacy best-effort behavior when the store itself is unavailable.
      if (isIdbUnavailableError(err)) return false
      throw err
    }
  }

  private async clearPendingRotation(): Promise<void> {
    const clearFn = this.deps.clearPendingPassphraseRotationFn ?? clearPendingPassphraseRotation
    try {
      await clearFn()
    } catch {
      // Startup reconciliation clears stale markers once the active passphrase matches.
    }
  }

  /**
   * Recovers an interrupted rotation: the pending record stores the previous and next
   * passphrases before the remote PUT. If the remote already decrypts with the next
   * passphrase, persist it locally; if it still decrypts with the previous one, drop the
   * stale marker; if the network cannot be reached, keep the marker and prompt again.
   */
  private async reconcilePendingPassphraseRotation(): Promise<void> {
    const loadFn = this.deps.loadPendingPassphraseRotationFn ?? loadPendingPassphraseRotation
    let pending: Awaited<ReturnType<typeof loadPendingPassphraseRotation>> | null
    try {
      pending = await loadFn()
    } catch {
      return
    }
    if (!pending) return
    const creds = this.deps.getCredentials()
    const settings = this.deps.getSettings()
    const currentNorm = normalizeSyncPassphrase(creds.syncPassphrase)
    const nextNorm = normalizeSyncPassphrase(pending.nextPassphrase)
    const prevNorm = normalizeSyncPassphrase(pending.previousPassphrase)
    if (currentNorm === nextNorm) {
      await this.clearPendingRotation()
      return
    }
    if (!creds.githubToken.trim() || currentNorm !== prevNorm) return
    const currentTarget = buildSyncTargetBinding(settings)
    if (!currentTarget || !isSameSyncTarget(currentTarget, pending.target)) {
      await this.clearPendingRotation()
      this.deps.notify('检测到已失效的口令轮换待完成记录（同步目标已变更），已忽略', 'info')
      return
    }
    let remoteUsesNext = false
    let remoteHasNoFile = false
    let unknown = false
    try {
      const verified = await fetchRemoteProgress(
        settings,
        { githubToken: creds.githubToken, syncPassphrase: pending.nextPassphrase },
        { bypassCache: true },
      )
      if (!verified.sha || verified.wasPlaintext) remoteHasNoFile = true
      else remoteUsesNext = true
    } catch (err) {
      if (err instanceof RemotePlaintextError) {
        remoteHasNoFile = true
      } else if (
        err instanceof RemoteDroppedRecordsError ||
        (err instanceof GitHubSyncError && err.code === 'REMOTE_CORRUPT_PAYLOAD')
      ) {
        // Decryption with the next passphrase succeeded; only payload validation failed.
        // Persist the new passphrase so a later retry can still decrypt the remote file.
        remoteUsesNext = true
      } else if (isPassphraseVerificationSkippableError(err)) {
        unknown = true
      } else if (err instanceof GitHubSyncError && err.code === 'REMOTE_DECRYPT_FAILED') {
        remoteUsesNext = false
      } else {
        // Do not discard the recovery marker when the remote state could not be determined.
        unknown = true
      }
    }
    if (unknown) {
      this.deps.notify('上次口令轮换结果待确认，恢复联网后请使用新口令重试或重新轮换', 'info')
      return
    }
    if (remoteHasNoFile || !remoteUsesNext) {
      await this.clearPendingRotation()
      if (!remoteHasNoFile) {
        this.deps.notify('上次口令轮换未生效，已保留原口令；如需更换请重新轮换', 'info')
      }
      return
    }
    const recoveredCreds: SyncCredentials = {
      githubToken: creds.githubToken,
      syncPassphrase: pending.nextPassphrase,
    }
    let saved: boolean
    if (this.deps.persistRecoveredCredentialsFn) {
      try {
        saved = await this.deps.persistRecoveredCredentialsFn(recoveredCreds)
      } catch {
        saved = false
      }
    } else {
      try {
        await saveSyncCredentials(recoveredCreds)
        saved = true
      } catch {
        saved = false
      }
    }
    if (saved) {
      await this.clearPendingRotation()
      this.deps.notify('已完成上次口令轮换的本机密钥落盘，远端与本机口令一致', 'success')
    } else {
      this.deps.notify('远端已改用新口令，但本机密钥仍未保存；请保持当前页并重新保存新口令', 'error')
    }
  }

  async rotatePassphrase(
    nextPassphrase: string,
    persistCredentials?: (next: SyncCredentials) => Promise<boolean>,
  ): Promise<{ rotatedAt: number; sha?: string; credentialsSaved?: boolean }> {
    if (this.syncingInFlight) {
      throw new Error('当前正在同步中，请等待本次同步完成后再轮换口令')
    }
    const nextValidation = validateSyncPassphrase(nextPassphrase)
    if (!nextValidation.ok) {
      throw new GitHubSyncError(nextValidation.issue.message, { retryable: false, code: 'CONFIG_INVALID' })
    }
    const normalizedNext = nextValidation.normalized
    const settingsAtStart = this.deps.getSettings()
    const credsAtStart = this.deps.getCredentials()
    const targetAtStart = buildSyncTargetBinding(settingsAtStart)
    const previousPassphrase = normalizeSyncPassphrase(credsAtStart.syncPassphrase)
    if (normalizedNext === previousPassphrase) {
      throw new GitHubSyncError('新口令不能与当前口令相同', { retryable: false, code: 'CONFIG_INVALID' })
    }
    const wasDirty = Boolean(this.scheduler?.isDirty() || this.syncPending || this.pendingResync)
    this.scheduler?.onSyncStarted()
    this.syncingInFlight = true
    this.setSyncState({ syncing: true, syncError: false })
    let rotated = false
    let pendingWritten = false
    let credentialsSaved: boolean | undefined
    let returnValue: { rotatedAt: number; sha?: string; credentialsSaved?: boolean }
    const keepDirtyNow = () =>
      Boolean(wasDirty || this.scheduler?.isDirty() || this.hasActivePendingCloudClear() || this.pendingResync)
    const cancelRotation = (savedFailed: boolean) => {
      const keepDirty = keepDirtyNow()
      this.scheduler?.onSyncCancelled({
        keepDirty,
        reschedule: savedFailed ? false : keepDirty,
      })
      if (keepDirty) this.setSyncState({ syncPending: true })
    }
    try {
      // Persist the pending record (previous + next passphrase) BEFORE the remote PUT so
      // a crash between remote commit and local credential persistence is recoverable.
      if (targetAtStart) {
        try {
          pendingWritten = await this.savePendingRotation({
            version: 1,
            target: targetAtStart,
            previousPassphrase: credsAtStart.syncPassphrase,
            nextPassphrase: normalizedNext,
            startedAt: Date.now(),
          })
        } catch (err) {
          throw new Error(
            `无法写入本机口令轮换恢复记录，已中止轮换：${err instanceof Error ? err.message : '未知错误'}`,
            { cause: err },
          )
        }
      }
      const result = await rotateSyncPassphrase(settingsAtStart, credsAtStart, normalizedNext)
      rotated = true
      if (persistCredentials) {
        // The remote file is now re-encrypted with `normalizedNext`, so the new passphrase
        // MUST be written locally even if another tab changed the target or passphrase.
        const latestCreds = this.deps.getCredentials()
        const passphraseChangedElsewhere =
          normalizeSyncPassphrase(latestCreds.syncPassphrase) !== previousPassphrase &&
          normalizeSyncPassphrase(latestCreds.syncPassphrase) !== normalizedNext
        this.rotatePersistContext = { target: targetAtStart }
        try {
          credentialsSaved = await persistCredentials({
            // Preserve any token change made by another tab during rotation.
            githubToken: latestCreds.githubToken,
            syncPassphrase: normalizedNext,
          })
        } finally {
          this.rotatePersistContext = null
        }
        if (credentialsSaved) {
          const afterSettings = this.deps.getSettings()
          const afterCreds = this.deps.getCredentials()
          const afterTarget = buildSyncTargetBinding(afterSettings)
          const targetStillSame = Boolean(targetAtStart && afterTarget && isSameSyncTarget(targetAtStart, afterTarget))
          const afterPassphrase = normalizeSyncPassphrase(afterCreds.syncPassphrase)
          // Some embedders persist asynchronously via the callback result only;
          // accept the original passphrase when the callback explicitly reported success.
          const passphraseSaved = afterPassphrase === normalizedNext || afterPassphrase === previousPassphrase
          if (!passphraseSaved) {
            credentialsSaved = false
            this.deps.notify('新口令未能保存到本机，请保持当前页面并重新保存新口令', 'error')
          } else if (!targetStillSame) {
            this.deps.notify(
              '云端已使用新口令重新加密，但同步目标在轮换期间发生变化；新口令已保存到本机，请核对同步目标',
              'info',
            )
          } else if (passphraseChangedElsewhere) {
            this.deps.notify('其他页面在轮换期间修改了口令，云端已使用本次新口令重新加密并保存到本机', 'info')
          }
        } else {
          this.deps.notify('云端已使用新口令重新加密，但新口令未能保存到本机，请重新输入并保存该口令', 'error')
        }
        if (credentialsSaved) {
          await this.clearPendingRotation()
        }
      }
      cancelRotation(credentialsSaved === false)
      returnValue = credentialsSaved === undefined ? result : { ...result, credentialsSaved }
    } catch (err) {
      this.rotatePersistContext = null
      if (
        pendingWritten &&
        !rotated &&
        !isRetryableSyncError(err) &&
        !(err instanceof TypeError) &&
        !(err instanceof Error && err.name === 'AbortError')
      ) {
        // Confirmed pre-commit failure (e.g. wrong current passphrase): discard marker.
        await this.clearPendingRotation()
      }
      // When rotated (remote may already use the next passphrase) or when the outcome is
      // unknown due to network errors, keep the pending marker for startup recovery.
      cancelRotation(rotated && credentialsSaved === false)
      throw err
    } finally {
      this.rotatePersistContext = null
      this.syncingInFlight = false
      this.setSyncState({ syncing: false })
    }
    const queued = this.pendingResync
    if (rotated && credentialsSaved !== false && queued) {
      this.pendingResync = null
      await this.runSync(queued.silent, false, 0)
    }
    return returnValue
  }

  onLocalProgressMutated(
    next: SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ): void {
    if (this.lastSyncedFingerprint === null || canonicalProgressFingerprint(next) !== this.lastSyncedFingerprint) {
      this.setSyncState({ syncPending: true })
      this.scheduler?.onLocalProgressChanged(opts?.urgentSync ? { urgent: true, reason: opts.reason } : undefined)
    }
  }

  onExternalProgressReset(): void {
    this.progressResetEpoch += 1
    this.pendingResync = null
    this.lastSyncedFingerprint = null
    const hasActiveClear = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(hasActiveClear)
    if (hasActiveClear) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    } else {
      this.scheduler?.resetDirty()
      this.setSyncState({ syncPending: false })
    }
  }

  onSyncConfigChanged(resetRemoteCache: boolean): void {
    const rotateContext = this.rotatePersistContext
    const ownRotatePersist =
      Boolean(rotateContext && resetRemoteCache) &&
      (() => {
        const currentTarget = buildSyncTargetBinding(this.deps.getSettings())
        return Boolean(rotateContext?.target && currentTarget && isSameSyncTarget(rotateContext.target, currentTarget))
      })()
    if (resetRemoteCache) {
      this.syncConfigEpoch += 1
      ;(this.deps.clearRemoteCacheFn ?? clearGitHubSyncCache)()
      if (!ownRotatePersist) {
        this.pendingResync = null
        this.lastSyncedFingerprint = null
        this.lastSilentErrorMsg = null
      }
    }
    const hasActiveClear = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(hasActiveClear)
    if (hasActiveClear) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    }
    this.scheduler?.onConfigChanged()
  }

  onExitPractice(): void {
    this.scheduler?.onExitPractice()
  }

  private async reconcilePendingPassphraseRotationSafely(): Promise<void> {
    try {
      await this.reconcilePendingPassphraseRotation()
    } catch {
      // Recovery failures are surfaced by the next manual sync/rotation attempt.
    }
  }

  onStartup(): void {
    void this.reconcilePendingPassphraseRotationSafely()
    this.scheduler?.onStartup()
  }
}
