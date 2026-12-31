import type { LocalSettings, SyncCredentials, SyncableProgress } from '../types'
import { hashPassphraseForCache } from './crypto'
import {
  LEGACY_MIN_SYNC_PASSPHRASE_LENGTH,
  isLegacyCompatibleSyncPassphrase,
  normalizeSyncPassphrase,
  validateSyncPassphrase,
} from './syncCredentials'
import {
  canonicalProgressFingerprint,
  clearProgressRecords,
  clearProgressRecordsUpTo,
  cloneProgress,
  mergeProgress,
  mergeProgressWithTombstoneProtection,
} from './merge'
import {
  GitHubSyncError,
  RemoteDroppedRecordsError,
  RemotePlaintextError,
  type SyncOptions,
  type SyncResult,
  createGitHubHttpError,
  getSyncRetryAfterMs,
  isMissingSha422Conflict,
  isPassphraseVerificationSkippableError,
  isRetryableSyncError,
  parseRetryAfterMs,
} from './githubSync/errors'
import { resolveLegacyPlaintextRunIdConflicts } from './githubSync/legacyPlaintext'
export {
  type PendingPassphraseRotation,
  clearPendingPassphraseRotation,
  loadPendingPassphraseRotation,
  savePendingPassphraseRotation,
} from './githubSync/pendingRotation'
import { preserveNewerLocalRunsAgainstTombstones, promotePostClearLocalRecords } from './githubSync/postClearPromote'
import {
  GITHUB_API_BASE,
  authHeaders,
  clearGitHubSyncCache,
  encodeBranchRefPath,
  fetchRemoteProgress,
  fetchWithTimeout,
  normalizeGitHubPath,
  putRemoteProgress,
  setRemoteSyncCache,
  validateSyncConfig,
} from './githubSync/transport'

export {
  GitHubSyncError,
  RemoteDroppedRecordsError,
  RemotePlaintextError,
  type SyncOptions,
  type SyncResult,
  clearGitHubSyncCache,
  getSyncRetryAfterMs,
  isMissingSha422Conflict,
  isPassphraseVerificationSkippableError,
  isRetryableSyncError,
  mergeProgressWithTombstoneProtection,
  preserveNewerLocalRunsAgainstTombstones,
  promotePostClearLocalRecords,
}

export async function syncWithGitHub(
  local: SyncableProgress,
  settings: LocalSettings,
  credentials: SyncCredentials,
  options?: SyncOptions,
): Promise<SyncResult> {
  validateSyncConfig(settings, credentials, true)

  const operationId = options?.clearOperationId
  const maxAttempts = 3
  let lastError: GitHubSyncError | null = null

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remoteState = await fetchRemoteProgress(settings, credentials, {
      ...options,
      bypassCache: Boolean(options?.bypassCache || options?.clearOptions) || attempt > 0,
    })
    const remoteProgress = remoteState.wasPlaintext
      ? resolveLegacyPlaintextRunIdConflicts(local, remoteState.progress)
      : remoteState.progress
    const now = Date.now()
    let merged: SyncableProgress
    const alreadyApplied = operationId && remoteProgress.appliedCloudClears?.[operationId] === true
    if (options?.clearOptions && !alreadyApplied) {
      if (
        typeof options.clearRequestedAt === 'number' &&
        Number.isFinite(options.clearRequestedAt) &&
        options.clearRequestedAt > 0
      ) {
        // Reapply the original confirmation scope on every SHA conflict retry.
        const clearedRemote = clearProgressRecordsUpTo(
          remoteProgress,
          options.clearOptions,
          options.clearRequestedAt,
          options,
        ).progress
        const clearedLocal = clearProgressRecordsUpTo(
          local,
          options.clearOptions,
          options.clearRequestedAt,
          options,
        ).progress
        const scope = {
          ...options.clearOptions,
          clearVersions: options.clearVersions,
          notesRequestedAt: options.notesRequestedAt,
          starredRequestedAt: options.starredRequestedAt,
        }
        const promotedLocal = promotePostClearLocalRecords(clearedLocal, clearedRemote, options.clearRequestedAt, scope)
        const promotedRemote = promotePostClearLocalRecords(
          clearedRemote,
          clearedLocal,
          options.clearRequestedAt,
          scope,
        )
        // Apply bidirectional tombstone/abandonment protection for tombstones not
        // created by this clear so newer runs on the other device are not lost.
        merged = mergeProgressWithTombstoneProtection(promotedLocal, promotedRemote)
      } else {
        merged = clearProgressRecords(mergeProgress(local, remoteProgress), options.clearOptions, now).progress
      }
    } else {
      merged = mergeProgressWithTombstoneProtection(local, remoteProgress)
    }

    if (options?.clearOptions && operationId && !alreadyApplied) {
      merged.appliedCloudClears = { ...merged.appliedCloudClears, [operationId]: true }
    }

    const localCanonical = canonicalProgressFingerprint(local)
    const mergedCanonical = canonicalProgressFingerprint(merged)
    const pulled = mergedCanonical !== localCanonical
    const needsPush = !remoteState.sha || remoteState.wasPlaintext || mergedCanonical !== remoteState.rawCanonical

    if (!needsPush) {
      return {
        progress: merged,
        pulled,
        pushed: false,
        syncedAt: now,
        summary: alreadyApplied
          ? '该云端清除请求已完成，已同步之后的学习记录'
          : options?.clearOptions
            ? options.clearRequestedAt
              ? '已同步清除确认范围内的学习记录'
              : '本地与 GitHub 云端学习记录均已清空'
            : pulled
              ? '已从 GitHub 解密拉取最新进度'
              : '已是最新加密状态，无需上传',
      }
    }

    const toPush: SyncableProgress = {
      ...merged,
      updatedAt: Math.max(merged.updatedAt || 0, now),
    }

    const put = await putRemoteProgress(settings, credentials, toPush, remoteState.sha, now)
    if (put.status >= 200 && put.status < 300) {
      if (put.sha) {
        const passphraseHash = await hashPassphraseForCache(credentials.syncPassphrase)
        setRemoteSyncCache({
          owner: settings.githubOwner.trim(),
          repo: settings.githubRepo.trim(),
          branch: settings.githubBranch.trim(),
          path: normalizeGitHubPath(settings.githubPath),
          passphraseHash,
          sha: put.sha,
          etag: undefined,
          progress: cloneProgress(toPush),
          rawCanonical: canonicalProgressFingerprint(toPush),
        })
      } else {
        setRemoteSyncCache(null)
      }

      const upgraded = remoteState.wasPlaintext
      return {
        progress: toPush,
        pulled,
        pushed: true,
        syncedAt: now,
        upgradedFromPlaintext: upgraded,
        summary: upgraded
          ? '已加密覆写远端旧明文进度；公开仓库 Git 历史仍含旧提交，建议清理 sync 分支并轮换 PAT'
          : alreadyApplied
            ? '该云端清除请求已完成，已同步之后的学习记录'
            : options?.clearOptions
              ? options.clearRequestedAt
                ? '已清除确认范围内的记录，其他变更已合并'
                : '已清除学习记录并加密同步至 GitHub 云端'
              : pulled
                ? '已解密合并并加密上传至 GitHub'
                : '已使用 AES-256-GCM 加密并上传至 GitHub',
      }
    }

    const isRetryableConflict =
      put.status === 409 || (put.status === 422 && !remoteState.sha && isMissingSha422Conflict(put.errorText))
    const basePutError = createGitHubHttpError(
      put.status,
      put.errorText?.slice(0, 200),
      put.rateLimitRemaining,
      put.retryAfterMs,
      put.explicitRetryAfter,
    )
    const putError =
      isRetryableConflict && !basePutError.retryable
        ? new GitHubSyncError(basePutError.message, {
            status: basePutError.status,
            retryable: true,
            retryAfterMs: basePutError.retryAfterMs,
          })
        : basePutError
    if (isRetryableConflict && attempt < maxAttempts - 1) {
      lastError = putError
      continue
    }

    throw putError
  }

  throw lastError ?? new GitHubSyncError('同步重试失败', { retryable: true })
}

export interface RotateSyncPassphraseResult {
  rotatedAt: number
  sha?: string
}

/**
 * Decrypts the current remote envelope with the existing passphrase, re-encrypts the
 * exact snapshot with the new passphrase, and atomically replaces the GitHub file via
 * its current blob SHA. Local credentials are intentionally not touched here.
 */
export async function rotateSyncPassphrase(
  settings: LocalSettings,
  currentCredentials: SyncCredentials,
  nextPassphrase: string,
  now = Date.now(),
): Promise<RotateSyncPassphraseResult> {
  // Current credentials may predate the 12-character policy; allow decrypting them
  // so users can rotate directly to a compliant passphrase.
  validateSyncConfig(settings, currentCredentials, false)
  if (!isLegacyCompatibleSyncPassphrase(currentCredentials.syncPassphrase)) {
    throw new GitHubSyncError(`当前同步口令去除首尾空白后至少需要 ${LEGACY_MIN_SYNC_PASSPHRASE_LENGTH} 个字符`, {
      retryable: false,
      code: 'CONFIG_INVALID',
    })
  }
  const nextValidation = validateSyncPassphrase(nextPassphrase)
  if (!nextValidation.ok) {
    throw new GitHubSyncError(nextValidation.issue.message, { retryable: false, code: 'CONFIG_INVALID' })
  }
  const normalizedNext = nextValidation.normalized
  if (normalizedNext === normalizeSyncPassphrase(currentCredentials.syncPassphrase)) {
    throw new GitHubSyncError('新口令不能与当前口令相同', { retryable: false, code: 'CONFIG_INVALID' })
  }

  const nextCredentials: SyncCredentials = {
    githubToken: currentCredentials.githubToken,
    syncPassphrase: normalizedNext,
  }
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  let lastError: GitHubSyncError | null = null
  const verifyNextPassphrase = async (): Promise<RotateSyncPassphraseResult | null> => {
    try {
      const verified = await fetchRemoteProgress(settings, nextCredentials, { bypassCache: true })
      if (!verified.sha || verified.wasPlaintext) return null
      clearGitHubSyncCache()
      return { rotatedAt: effectiveNow, sha: verified.sha }
    } catch {
      return null
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const remoteState = await fetchRemoteProgress(settings, currentCredentials, { bypassCache: true }).catch(
      async (error: unknown) => {
        if (
          error instanceof GitHubSyncError &&
          !(error instanceof RemoteDroppedRecordsError) &&
          error.status === undefined &&
          !error.retryable
        ) {
          const verified = await verifyNextPassphrase()
          if (verified) return verified
        }
        throw error
      },
    )
    if ('rotatedAt' in remoteState) return remoteState
    let put: Awaited<ReturnType<typeof putRemoteProgress>>
    try {
      put = await putRemoteProgress(settings, nextCredentials, remoteState.progress, remoteState.sha, effectiveNow)
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError'
      if (!isAbort && !(error instanceof TypeError) && !(error instanceof GitHubSyncError && error.retryable)) {
        throw error
      }
      const verified = await verifyNextPassphrase()
      if (verified) return verified
      throw new GitHubSyncError('口令轮换结果待确认，请恢复联网后使用相同的新口令重试', { retryable: true })
    }
    if (put.status >= 200 && put.status < 300) {
      clearGitHubSyncCache()
      return { rotatedAt: effectiveNow, sha: put.sha }
    }

    const conflict =
      put.status === 409 || (put.status === 422 && !remoteState.sha && isMissingSha422Conflict(put.errorText))
    const error = createGitHubHttpError(
      put.status,
      put.errorText?.slice(0, 200),
      put.rateLimitRemaining,
      put.retryAfterMs,
      put.explicitRetryAfter,
    )
    lastError = conflict
      ? new GitHubSyncError(error.message, {
          status: error.status,
          retryable: true,
          retryAfterMs: error.retryAfterMs,
        })
      : error
    if (!conflict) break
  }

  throw lastError ?? new GitHubSyncError('同步口令轮换失败', { retryable: true })
}

/**
 * Verifies a candidate passphrase against an existing encrypted remote file before
 * allowing the ordinary settings form to overwrite the locally stored passphrase.
 * Network/config failures are allowed to proceed offline; a decryption failure is not.
 */
export async function verifySyncPassphraseForRemote(
  settings: LocalSettings,
  credentials: SyncCredentials,
): Promise<void> {
  try {
    await fetchRemoteProgress(settings, credentials, { bypassCache: true })
  } catch (err) {
    if (err instanceof RemotePlaintextError) return
    if (isPassphraseVerificationSkippableError(err)) return
    if (err instanceof GitHubSyncError && err.code === 'REMOTE_DECRYPT_FAILED') {
      throw new GitHubSyncError(
        '新口令无法解密远端已有同步文件，请核对口令；如需修改云端加密口令，请使用“轮换加密口令”。',
        { retryable: false, code: 'PASSPHRASE_VERIFY_FAILED' },
      )
    }
    const detail = err instanceof Error && err.message ? `：${err.message}` : ''
    throw new GitHubSyncError(
      `远端同步文件状态异常，无法验证新口令${detail}；已阻止保存，请先修复远端同步文件或稍后重试。`,
      { retryable: false, code: 'PASSPHRASE_VERIFY_FAILED' },
    )
  }
}

export async function testGitHubConnection(settings: LocalSettings, credentials: SyncCredentials): Promise<string> {
  validateSyncConfig(settings, credentials, false)
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branchRefPath = encodeBranchRefPath(settings.githubBranch)

  const repoRes = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/${owner}/${repo}`, {
    headers: authHeaders(credentials.githubToken),
    cache: 'no-store',
  })
  if (!repoRes.ok) {
    const errText = await repoRes.text().catch(() => '')
    throw createGitHubHttpError(
      repoRes.status,
      errText.slice(0, 200),
      repoRes.headers?.get?.('x-ratelimit-remaining'),
      parseRetryAfterMs(repoRes.headers),
      Boolean(repoRes.headers?.get?.('retry-after')),
    )
  }
  const repoJson = (await repoRes.json()) as { private?: boolean; permissions?: { push?: boolean } }
  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new GitHubSyncError('Token 只有只读权限，请为该仓库开启 Contents: Read and write', {
      status: 403,
      retryable: false,
    })
  }

  const branchRes = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
    headers: authHeaders(credentials.githubToken),
    cache: 'no-store',
  })
  if (!branchRes.ok) {
    if (branchRes.status === 404) {
      throw new GitHubSyncError(`仓库连通正常，但未找到分支 "${settings.githubBranch.trim()}"`, {
        status: 404,
        retryable: false,
      })
    }
    if (branchRes.status === 409) {
      const branchErrText = await branchRes.text().catch(() => '')
      throw new GitHubSyncError(
        `仓库连通正常，但仓库尚为空仓库或分支 "${settings.githubBranch.trim()}" 尚未初始化：请先在 GitHub 初始化仓库（创建首个提交或 README），再创建同步分支 "${settings.githubBranch.trim()}" 后重试${branchErrText ? `（${branchErrText.slice(0, 120)}）` : ''}`,
        { status: 409, retryable: false },
      )
    }
    const errText = await branchRes.text().catch(() => '')
    throw createGitHubHttpError(
      branchRes.status,
      errText.slice(0, 200),
      branchRes.headers?.get?.('x-ratelimit-remaining'),
      parseRetryAfterMs(branchRes.headers),
      Boolean(branchRes.headers?.get?.('retry-after')),
    )
  }

  const visibilityNote = repoJson.private === false ? '（公开仓库：同步时将强制采用客户端 AES-256-GCM 加密上传）' : ''
  return `连接成功：${settings.githubOwner.trim()}/${settings.githubRepo.trim()} (${settings.githubBranch.trim()})${visibilityNote}`
}
