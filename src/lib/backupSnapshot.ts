import type { LocalSettings } from '../types'
import { HISTORY_ARCHIVE_FORMAT } from './historyArchiveFormat'
import { getResetGeneration, isEnvelope, unwrapEnvelope } from './idbClient'
import { canonicalProgressFingerprint } from './merge/fingerprint'
import { mergeProgressWithTombstoneProtection } from './merge/tombstoneProtection'
import { type SanitizeReport, sanitizeProgressWithReport } from './progressSanitize'

function createSafeJsonReplacer(): (this: unknown, key: string, value: unknown) => unknown {
  const ancestors: object[] = []
  return function (this: unknown, _key: string, value: unknown) {
    if (typeof value === 'bigint') {
      return value.toString()
    }
    if (typeof value !== 'object' || value === null) {
      return value
    }
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
      ancestors.pop()
    }
    if (ancestors.includes(value)) {
      return '[Circular]'
    }
    ancestors.push(value)
    return value
  }
}

export function formatRecoverySnapshotJson(params: {
  idbProgress: unknown
  localProgress: unknown
  idbSettings: LocalSettings | null
}): string {
  return (
    JSON.stringify(
      {
        format: 'learnloop-recovery-snapshot',
        exportedAt: new Date().toISOString(),
        idbProgress: params.idbProgress,
        localProgress: params.localProgress,
        idbSettings: params.idbSettings,
      },
      createSafeJsonReplacer(),
      2,
    ) + '\n'
  )
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw)
}

/**
 * Parses either a standard SyncableProgress backup, a StorageEnvelope wrapper,
 * a history archive export, or an ErrorBoundary recovery snapshot container into a sanitized report.
 */
export function parseImportedBackupWithReport(raw: unknown): SanitizeReport {
  if (!isPlainRecord(raw)) {
    return sanitizeProgressWithReport(raw)
  }
  if (raw.format === HISTORY_ARCHIVE_FORMAT) {
    return sanitizeProgressWithReport(raw.progress)
  }
  if ('schemaVersion' in raw) {
    return sanitizeProgressWithReport(raw)
  }
  if (raw.format === 'learnloop-recovery-snapshot' || 'idbProgress' in raw || 'localProgress' in raw) {
    const candidates: Array<{
      report: SanitizeReport
      revision: number
      savedAt: number
      generation?: string
    }> = []
    let hasNonEmptySlot = false
    let firstError: unknown = null

    for (const slot of [raw.idbProgress, raw.localProgress]) {
      if (slot === null || slot === undefined) continue
      hasNonEmptySlot = true
      const unwrapped = unwrapEnvelope<unknown>(slot)
      if (!unwrapped) {
        if (!firstError) {
          firstError = new Error('恢复备份中的进度数据格式无效，无法导入')
        }
        continue
      }
      try {
        const report = sanitizeProgressWithReport(unwrapped.data)
        candidates.push({
          report,
          revision: unwrapped.revision,
          savedAt: unwrapped.savedAt,
          generation: getResetGeneration(unwrapped.resetGeneration),
        })
      } catch (err) {
        if (!firstError) firstError = err
      }
    }

    if (candidates.length === 0) {
      if (!hasNonEmptySlot) {
        throw new Error('恢复备份中不包含可导入的学习进度数据')
      }
      throw firstError instanceof Error ? firstError : new Error('恢复备份中的进度数据格式无效，无法导入')
    }
    if (candidates.length === 1) {
      return candidates[0].report
    }
    candidates.sort((a, b) => {
      if (a.generation !== b.generation) return (a.generation ?? '') > (b.generation ?? '') ? -1 : 1
      if (a.revision !== b.revision) return b.revision - a.revision
      if (a.report.progress.updatedAt !== b.report.progress.updatedAt) {
        return b.report.progress.updatedAt - a.report.progress.updatedAt
      }
      return b.savedAt - a.savedAt
    })
    const [winner, other] = candidates
    if (
      winner.generation === other.generation &&
      canonicalProgressFingerprint(winner.report.progress) !== canonicalProgressFingerprint(other.report.progress)
    ) {
      return {
        ...winner.report,
        progress: mergeProgressWithTombstoneProtection(other.report.progress, winner.report.progress),
      }
    }
    return winner.report
  }
  if (isEnvelope(raw)) {
    return sanitizeProgressWithReport(raw.data)
  }
  return sanitizeProgressWithReport(raw)
}
