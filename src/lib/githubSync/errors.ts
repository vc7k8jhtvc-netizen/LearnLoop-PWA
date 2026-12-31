import type { SyncableProgress } from '../../types'
import {
  type ClearProgressOptions,
  type ClearScopeCutoffs,
  type SanitizeReport,
  countDroppedSanitizeEntries,
} from '../merge'

export interface SyncResult {
  progress: SyncableProgress
  pulled: boolean
  pushed: boolean
  syncedAt: number
  summary: string
  upgradedFromPlaintext?: boolean
}

export interface SyncOptions extends ClearScopeCutoffs {
  allowPlaintextMigration?: boolean
  expectedPlaintextSha?: string
  bypassCache?: boolean
  clearOptions?: ClearProgressOptions
  clearRequestedAt?: number
  clearOperationId?: string
}

export class RemotePlaintextError extends Error {
  readonly code = 'REMOTE_PLAINTEXT_REJECTED'
  readonly sha?: string
  readonly summary?: string
  constructor(details?: { sha?: string; summary?: string }) {
    super('远端同步文件为未加密明文，已拒绝自动合并以防篡改；如确需迁移历史明文进度，请手动确认迁移')
    this.name = 'RemotePlaintextError'
    this.sha = details?.sha
    this.summary = details?.summary
  }
}

export type GitHubSyncErrorCode =
  | 'CONFIG_INVALID'
  | 'NETWORK_TIMEOUT'
  | 'NETWORK_REDIRECT'
  | 'HTTP_AUTH'
  | 'HTTP_PERMISSION'
  | 'HTTP_NOT_FOUND'
  | 'HTTP_TIMEOUT'
  | 'HTTP_CONFLICT'
  | 'HTTP_RATE_LIMIT'
  | 'HTTP_SERVER'
  | 'HTTP_CONFIG'
  | 'HTTP_OTHER'
  | 'REMOTE_RESPONSE_TOO_LARGE'
  | 'REMOTE_TOO_LARGE'
  | 'REMOTE_EMPTY'
  | 'REMOTE_DIRECTORY'
  | 'REMOTE_NOT_FILE'
  | 'REMOTE_INVALID_SHA'
  | 'REMOTE_INVALID_ENCODING'
  | 'REMOTE_INVALID_JSON'
  | 'REMOTE_UNSUPPORTED_ENVELOPE'
  | 'REMOTE_DECRYPT_FAILED'
  | 'REMOTE_INVALID_KDF'
  | 'REMOTE_CORRUPT_ENVELOPE'
  | 'REMOTE_CORRUPT_PAYLOAD'
  | 'REMOTE_DROPPED_RECORDS_BLOCKED'
  | 'REMOTE_PLAINTEXT'
  | 'PASSPHRASE_VERIFY_FAILED'

const SKIPPABLE_PASSPHRASE_VERIFICATION_CODES = new Set<GitHubSyncErrorCode>([
  'CONFIG_INVALID',
  'NETWORK_TIMEOUT',
  'HTTP_AUTH',
  'HTTP_PERMISSION',
  'HTTP_NOT_FOUND',
  'HTTP_TIMEOUT',
  'HTTP_CONFLICT',
  'HTTP_RATE_LIMIT',
  'HTTP_SERVER',
  'HTTP_CONFIG',
])

export class GitHubSyncError extends Error {
  readonly status?: number
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly code?: GitHubSyncErrorCode

  constructor(
    message: string,
    opts: { status?: number; retryable: boolean; retryAfterMs?: number; code?: GitHubSyncErrorCode },
  ) {
    super(message)
    this.name = 'GitHubSyncError'
    this.status = opts.status
    this.retryable = opts.retryable
    this.retryAfterMs = opts.retryAfterMs
    this.code = opts.code
  }
}

function formatDroppedSanitizeSummary(report: Omit<SanitizeReport, 'progress'>): string {
  const parts: string[] = []
  if (report.droppedSettledRuns > 0) parts.push(`已交卷 ${report.droppedSettledRuns} 轮`)
  if (report.droppedActiveRuns > 0) parts.push(`进行中 ${report.droppedActiveRuns} 轮`)
  if (report.droppedNotes > 0) parts.push(`笔记 ${report.droppedNotes} 条`)
  if (report.droppedStarred > 0) parts.push(`收藏 ${report.droppedStarred} 条`)
  if (report.droppedDeletedIds > 0) parts.push(`删除标记 ${report.droppedDeletedIds} 条`)
  if (report.droppedRestoredIds > 0) parts.push(`恢复标记 ${report.droppedRestoredIds} 条`)
  if (report.droppedMeta > 0) parts.push(`元数据 ${report.droppedMeta} 项`)
  return parts.join('、') || '未知异常字段'
}

export class RemoteDroppedRecordsError extends GitHubSyncError {
  readonly sha?: string
  readonly droppedTotal: number
  readonly summary: string
  readonly report: Omit<SanitizeReport, 'progress'>

  constructor(details: { sha?: string; report: SanitizeReport | Omit<SanitizeReport, 'progress'> }) {
    const cleanReport: Omit<SanitizeReport, 'progress'> = {
      droppedActiveRuns: details.report.droppedActiveRuns,
      droppedSettledRuns: details.report.droppedSettledRuns,
      droppedNotes: details.report.droppedNotes,
      droppedDeletedIds: details.report.droppedDeletedIds,
      droppedRestoredIds: details.report.droppedRestoredIds,
      droppedStarred: details.report.droppedStarred,
      droppedMeta: details.report.droppedMeta ?? 0,
    }
    const droppedTotal = countDroppedSanitizeEntries(cleanReport)
    const summary = formatDroppedSanitizeSummary(cleanReport)
    super(
      `远端加密进度包含 ${droppedTotal} 条异常或当前版本无法识别的记录（${summary}），已中止同步以防静默丢弃并覆写远端；请先更新应用，或在 GitHub 仓库检查远端文件后重试`,
      { retryable: false, code: 'REMOTE_DROPPED_RECORDS_BLOCKED' },
    )
    this.name = 'RemoteDroppedRecordsError'
    this.sha = details.sha
    this.droppedTotal = droppedTotal
    this.summary = summary
    this.report = cleanReport
  }
}

/**
 * Classifies whether a sync failure is transient (offline/network/rate-limit/5xx/409)
 * and eligible for automatic backoff retry, versus permanent (auth/passphrase/plaintext/config).
 */
const PERMANENT_CRYPTO_ERROR_PATTERN =
  /口令|密文|加密参数|加密数据|数据格式损坏|安全限制|安全上限|上传上限|不支持 Web Crypto|不支持 Gzip|密钥派生迭代次数/

export function isRetryableSyncError(err: unknown): boolean {
  if (err instanceof RemotePlaintextError) return false
  if (err instanceof GitHubSyncError) return err.retryable
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  if (err instanceof Error && PERMANENT_CRYPTO_ERROR_PATTERN.test(err.message)) {
    return false
  }
  // Treat unknown local/runtime errors as retryable so they never trip permanent cloud circuit breaker
  return true
}

export function getSyncRetryAfterMs(err: unknown): number | undefined {
  if (err instanceof GitHubSyncError && typeof err.retryAfterMs === 'number') {
    return err.retryAfterMs
  }
  return undefined
}

/**
 * Only transport/network and auth/repository-configuration failures may bypass
 * passphrase verification when the remote file cannot be inspected. Any other
 * failure (oversized payload, invalid KDF parameters, empty file, directory,
 * non-file, corrupt envelope, dropped records, decryption error) means the
 * candidate passphrase could not be validated and must block saving.
 */
export function isPassphraseVerificationSkippableError(err: unknown): boolean {
  if (err instanceof RemotePlaintextError) return true
  if (err instanceof RemoteDroppedRecordsError) return false
  if (err instanceof GitHubSyncError) {
    if (err.code) return SKIPPABLE_PASSPHRASE_VERIFICATION_CODES.has(err.code)
    if (typeof err.status === 'number') return isSkippableHttpStatus(err.status)
    return err.retryable
  }
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  return false
}

function isSkippableHttpStatus(status: number): boolean {
  return (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 408 ||
    status === 409 ||
    status === 422 ||
    status === 429 ||
    status >= 500
  )
}

export function isMissingSha422Conflict(errorText?: string): boolean {
  if (!errorText) return false
  return /\bsha\b|wasn't supplied|already exists|does not match/i.test(errorText)
}

export function parseRetryAfterMs(headers?: Headers | null): number | undefined {
  if (!headers || typeof headers.get !== 'function') return undefined
  const retryAfter = headers.get('retry-after')
  if (retryAfter) {
    const secs = Number(retryAfter.trim())
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(300_000, Math.round(secs * 1000))
    }
    const targetMs = Date.parse(retryAfter)
    if (Number.isFinite(targetMs)) {
      return Math.min(300_000, Math.max(0, targetMs - Date.now()))
    }
  }
  const reset = headers.get('x-ratelimit-reset')
  if (reset && headers.get('x-ratelimit-remaining') === '0') {
    const resetSec = Number(reset.trim())
    if (Number.isFinite(resetSec) && resetSec > 0) {
      const delta = resetSec * 1000 - Date.now()
      if (delta > 0) return Math.min(300_000, delta)
    }
  }
  return undefined
}

export function createGitHubHttpError(
  status: number,
  detail?: string,
  rateLimitRemaining?: string | null,
  retryAfterMs?: number,
  explicitRetryAfter = false,
): GitHubSyncError {
  if (status === 401) {
    return new GitHubSyncError('Token 无效或已过期，请检查 GitHub Fine-grained PAT（HTTP 401）', {
      status,
      retryable: false,
      code: 'HTTP_AUTH',
    })
  }
  if (status === 403) {
    const isRateLimit =
      rateLimitRemaining === '0' ||
      explicitRetryAfter ||
      Boolean(detail && /rate\s*limit|abuse\s*detection/i.test(detail))
    if (isRateLimit) {
      return new GitHubSyncError('GitHub API 触发频率限制，稍后将自动重试（HTTP 403）', {
        status,
        retryable: true,
        retryAfterMs,
        code: 'HTTP_RATE_LIMIT',
      })
    }
    return new GitHubSyncError('权限不足：请确认 Token 已授予该仓库 Contents 的 Read and write 权限（HTTP 403）', {
      status,
      retryable: false,
      code: 'HTTP_PERMISSION',
    })
  }
  if (status === 404) {
    return new GitHubSyncError('未找到目标仓库或分支，请确认仓库名、分支名及 Token 授权范围（HTTP 404）', {
      status,
      retryable: false,
      code: 'HTTP_NOT_FOUND',
    })
  }
  if (status === 408) {
    return new GitHubSyncError('GitHub API 请求超时，稍后将自动重试（HTTP 408）', {
      status,
      retryable: true,
      retryAfterMs,
      code: 'HTTP_TIMEOUT',
    })
  }
  if (status === 409) {
    return new GitHubSyncError('远端同步冲突，请重试（HTTP 409）', {
      status,
      retryable: true,
      code: 'HTTP_CONFLICT',
    })
  }
  if (status === 429) {
    return new GitHubSyncError('GitHub API 请求过于频繁，稍后将自动重试（HTTP 429）', {
      status,
      retryable: true,
      retryAfterMs,
      code: 'HTTP_RATE_LIMIT',
    })
  }
  if (status === 502 || status === 503 || status === 504) {
    return new GitHubSyncError(`GitHub 服务暂时不可用，稍后将自动重试（HTTP ${status}）`, {
      status,
      retryable: true,
      retryAfterMs,
      code: 'HTTP_SERVER',
    })
  }
  const code: GitHubSyncErrorCode =
    status >= 500 ? 'HTTP_SERVER' : status === 400 || status === 422 ? 'HTTP_CONFIG' : 'HTTP_OTHER'
  return new GitHubSyncError(`GitHub API 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`, {
    status,
    retryable: status >= 500,
    retryAfterMs,
    code,
  })
}
