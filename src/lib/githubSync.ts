import type { LocalSettings, SyncCredentials, SyncableProgress } from '../types'
import {
  ENCRYPTED_PROGRESS_FORMAT,
  MAX_ENCRYPTED_ENVELOPE_B64_CHARS,
  MAX_ENCRYPTED_ENVELOPE_BYTES,
  MIN_SYNC_PASSPHRASE_LENGTH,
  base64ToBytes,
  bytesToBase64,
  decryptProgressWithReport,
  encryptProgress,
  formatByteSize,
  hashPassphraseForCache,
  isEncryptedEnvelope,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from './crypto'
import {
  type ClearProgressOptions,
  type ClearScopeCutoffs,
  type SanitizeReport,
  canonicalProgressFingerprint,
  clearProgressRecords,
  clearProgressRecordsUpTo,
  cloneProgress,
  countDroppedSanitizeEntries,
  createEmptyProgress,
  mergeProgress,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
} from './merge'
import { normalizeStrictSyncPath } from './storage'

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

export class GitHubSyncError extends Error {
  readonly status?: number
  readonly retryable: boolean
  readonly retryAfterMs?: number

  constructor(message: string, opts: { status?: number; retryable: boolean; retryAfterMs?: number }) {
    super(message)
    this.name = 'GitHubSyncError'
    this.status = opts.status
    this.retryable = opts.retryable
    this.retryAfterMs = opts.retryAfterMs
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
  return parts.join('、') || '未知异常字段'
}

export class RemoteDroppedRecordsError extends GitHubSyncError {
  readonly code = 'REMOTE_DROPPED_RECORDS_BLOCKED'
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
    }
    const droppedTotal = countDroppedSanitizeEntries(cleanReport)
    const summary = formatDroppedSanitizeSummary(cleanReport)
    super(
      `远端加密进度包含 ${droppedTotal} 条异常或当前版本无法识别的记录（${summary}），已中止同步以防静默丢弃并覆写远端；请先更新应用，或在 GitHub 仓库检查远端文件后重试`,
      { retryable: false },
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

interface RemoteSyncCacheEntry {
  owner: string
  repo: string
  branch: string
  path: string
  passphraseHash: string
  sha: string
  etag?: string
  progress: SyncableProgress
  rawCanonical: string
}

let remoteCache: RemoteSyncCacheEntry | null = null

/** Clears the in-memory decrypted remote progress & ETag cache. */
export function clearGitHubSyncCache(): void {
  remoteCache = null
}

function getMatchingRemoteCache(target: {
  owner: string
  repo: string
  branch: string
  path: string
  passphraseHash: string
}): RemoteSyncCacheEntry | null {
  if (!remoteCache) return null
  if (
    remoteCache.owner === target.owner &&
    remoteCache.repo === target.repo &&
    remoteCache.branch === target.branch &&
    remoteCache.path === target.path &&
    remoteCache.passphraseHash === target.passphraseHash
  ) {
    return remoteCache
  }
  return null
}

function normalizeGitHubPath(rawPath: string): string {
  const clean = normalizeStrictSyncPath(rawPath)
  if (!clean) {
    throw new GitHubSyncError(
      '同步文件路径无效，请使用合法相对路径（禁止包含 .、..、空段、反斜杠或控制字符，如 progress.json）',
      { retryable: false },
    )
  }
  return clean.split('/').map(encodeURIComponent).join('/')
}

export function isMissingSha422Conflict(errorText?: string): boolean {
  if (!errorText) return false
  return /\bsha\b|wasn't supplied|already exists|does not match/i.test(errorText)
}

function assertRemotePayloadSizeWithinLimit(byteSize: number | undefined, label: string): void {
  if (typeof byteSize === 'number' && Number.isFinite(byteSize) && byteSize > MAX_ENCRYPTED_ENVELOPE_BYTES) {
    throw new GitHubSyncError(
      `远端同步${label}体积（${formatByteSize(byteSize)}）超过安全上限（${formatByteSize(MAX_ENCRYPTED_ENVELOPE_BYTES)}），已拒绝解码以保护设备内存`,
      { retryable: false },
    )
  }
}

function assertRemoteBase64WithinLimit(encoded: string): void {
  const compactLength = encoded.replace(/\s+/g, '').length
  if (compactLength > MAX_ENCRYPTED_ENVELOPE_B64_CHARS) {
    throw new GitHubSyncError(
      `远端同步文件 Base64 长度超过安全上限（${formatByteSize(MAX_ENCRYPTED_ENVELOPE_BYTES)}），已拒绝解码以保护设备内存`,
      { retryable: false },
    )
  }
}

function encodeBranchRefPath(rawBranch: string): string {
  const encoded = rawBranch
    .trim()
    .split('/')
    .filter((seg) => seg.length > 0)
    .map(encodeURIComponent)
    .join('/')
  if (!encoded) {
    throw new GitHubSyncError('请先填写同步分支名和文件路径', { retryable: false })
  }
  return encoded
}

/**
 * Protects local note/star mutations made after a cloud-clear request from a
 * clock-skewed remote tombstone that was created with a later timestamp.
 */
export function promotePostClearLocalRecords(
  local: SyncableProgress,
  remote: SyncableProgress,
  clearRequestedAt: number,
  scope: ClearProgressOptions & ClearScopeCutoffs,
  beforeRequest?: SyncableProgress,
): SyncableProgress {
  let changed = false
  const questionNotes = { ...local.questionNotes }
  for (const [key, note] of Object.entries(local.questionNotes)) {
    const previous = beforeRequest?.questionNotes[key]
    if (
      !scope.includeNotes ||
      note.updatedAt <= (scope.notesRequestedAt ?? clearRequestedAt) ||
      (previous?.updatedAt === note.updatedAt && previous.text === note.text)
    )
      continue
    const remoteNote = Object.prototype.hasOwnProperty.call(remote.questionNotes, key)
      ? remote.questionNotes[key]
      : undefined
    const remoteUpdatedAt = remoteNote?.updatedAt
    if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
    const promotedAt = Math.max(note.updatedAt, remoteUpdatedAt + 1)
    if (promotedAt !== note.updatedAt) {
      questionNotes[key] = { ...note, updatedAt: promotedAt }
      changed = true
    }
  }

  const starredSource = local.starredQuestions
  const starredQuestions = starredSource ? { ...starredSource } : undefined
  if (scope.includeStarred && starredSource && remote.starredQuestions) {
    for (const [key, star] of Object.entries(starredSource)) {
      const previous = beforeRequest?.starredQuestions?.[key]
      if (
        star.updatedAt <= (scope.starredRequestedAt ?? clearRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredQuestions, key)
        ? remote.starredQuestions[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
      if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
      const promotedAt = Math.max(star.updatedAt, remoteUpdatedAt + 1)
      if (promotedAt !== star.updatedAt) {
        starredQuestions![key] = { ...star, updatedAt: promotedAt }
        changed = true
      }
    }
  }

  const starredTablesSource = local.starredTables
  const starredTables = starredTablesSource ? { ...starredTablesSource } : undefined
  if (scope.includeStarred && starredTablesSource && remote.starredTables) {
    for (const [key, star] of Object.entries(starredTablesSource)) {
      const previous = beforeRequest?.starredTables?.[key]
      if (
        star.updatedAt <= (scope.starredRequestedAt ?? clearRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredTables, key)
        ? remote.starredTables[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
      if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
      const promotedAt = Math.max(star.updatedAt, remoteUpdatedAt + 1)
      if (promotedAt !== star.updatedAt) {
        starredTables![key] = { ...star, updatedAt: promotedAt }
        changed = true
      }
    }
  }

  if (!changed) return local
  return {
    ...local,
    questionNotes,
    ...(starredQuestions ? { starredQuestions } : {}),
    ...(starredTables ? { starredTables } : {}),
  }
}

const API_BASE = 'https://api.github.com'
const FETCH_TIMEOUT_MS = 20_000

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Pick<Response, 'status' | 'ok' | 'headers' | 'text' | 'json'>> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new GitHubSyncError('GitHub 同步请求超时，请检查网络后重试', { retryable: true }))
      controller?.abort()
    }, timeoutMs)
  })
  try {
    const readResponse = async () => {
      const response = await fetch(url, { ...init, signal: controller?.signal })
      const body = await response.text()
      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        text: async () => body,
        json: async () => JSON.parse(body) as unknown,
      }
    }
    return await Promise.race([readResponse(), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function encodeUtf8Base64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text))
}

function decodeUtf8Base64(b64: string): string {
  try {
    const bytes = base64ToBytes(b64)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new GitHubSyncError('远端同步文件编码异常，无法解码 Base64 内容', { retryable: false })
  }
}

function formatBeijingTimestamp(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC+8`
}

function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

function validateSyncConfig(settings: LocalSettings, credentials: SyncCredentials, requirePassphrase: boolean): void {
  const owner = settings.githubOwner.trim()
  const repo = settings.githubRepo.trim()
  const branch = settings.githubBranch.trim()
  if (!owner || !repo) {
    throw new GitHubSyncError('请先填写 GitHub 用户名和仓库名', { retryable: false })
  }
  if (!/^[A-Za-z0-9-]+$/.test(owner)) {
    throw new GitHubSyncError('GitHub 用户名只能包含字母、数字与连字符', { retryable: false })
  }
  if (!/^[A-Za-z0-9._-]+$/.test(repo) || repo === '.' || repo === '..') {
    throw new GitHubSyncError('GitHub 仓库名包含非法字符', { retryable: false })
  }
  if (!branch || !settings.githubPath.trim()) {
    throw new GitHubSyncError('请先填写同步分支名和文件路径', { retryable: false })
  }
  if (
    branch.includes('\\') ||
    /[\x00-\x20\x7f~^:?*[\]]/.test(branch) ||
    branch.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new GitHubSyncError('GitHub 分支名包含非法路径字符', { retryable: false })
  }
  encodeBranchRefPath(settings.githubBranch)
  normalizeGitHubPath(settings.githubPath)
  if (!credentials.githubToken.trim()) {
    throw new GitHubSyncError('请先在设置中填写 GitHub Fine-grained Token', { retryable: false })
  }
  if (!/^[\x21-\x7e]+$/.test(credentials.githubToken)) {
    throw new GitHubSyncError('GitHub Token 包含空格、换行或其他非法字符，请重新粘贴', {
      retryable: false,
    })
  }
  if (requirePassphrase && !isValidSyncPassphrase(credentials.syncPassphrase)) {
    throw new GitHubSyncError(
      `请先设置去除空白后至少 ${MIN_SYNC_PASSPHRASE_LENGTH} 位的客户端加密口令，同步数据将以 AES-256-GCM 密文上传`,
      { retryable: false },
    )
  }
}

function parseRetryAfterMs(headers?: Headers | null): number | undefined {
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

function createGitHubHttpError(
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
      })
    }
    return new GitHubSyncError('权限不足：请确认 Token 已授予该仓库 Contents 的 Read and write 权限（HTTP 403）', {
      status,
      retryable: false,
    })
  }
  if (status === 404) {
    return new GitHubSyncError('未找到目标仓库或分支，请确认仓库名、分支名及 Token 授权范围（HTTP 404）', {
      status,
      retryable: false,
    })
  }
  if (status === 409) {
    return new GitHubSyncError('远端同步冲突，请重试（HTTP 409）', {
      status,
      retryable: true,
    })
  }
  if (status === 429) {
    return new GitHubSyncError('GitHub API 请求过于频繁，稍后将自动重试（HTTP 429）', {
      status,
      retryable: true,
      retryAfterMs,
    })
  }
  return new GitHubSyncError(`GitHub API 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`, {
    status,
    retryable: status >= 500,
    retryAfterMs,
  })
}

async function fetchRemoteProgress(
  settings: LocalSettings,
  credentials: SyncCredentials,
  options?: SyncOptions,
): Promise<{
  progress: SyncableProgress
  sha?: string
  rawCanonical?: string
  wasPlaintext: boolean
}> {
  const rawOwner = settings.githubOwner.trim()
  const rawRepo = settings.githubRepo.trim()
  const rawBranch = settings.githubBranch.trim()
  const owner = encodeURIComponent(rawOwner)
  const repo = encodeURIComponent(rawRepo)
  const branchQuery = encodeURIComponent(rawBranch)
  const branchRefPath = encodeBranchRefPath(settings.githubBranch)
  const filePath = normalizeGitHubPath(settings.githubPath)
  const passphraseHash = await hashPassphraseForCache(credentials.syncPassphrase)
  const cacheKey = {
    owner: rawOwner,
    repo: rawRepo,
    branch: rawBranch,
    path: filePath,
    passphraseHash,
  }

  const cached = !options?.bypassCache ? getMatchingRemoteCache(cacheKey) : null
  const headers = authHeaders(credentials.githubToken)
  if (cached?.etag) {
    headers['If-None-Match'] = cached.etag
  }

  const url = `${API_BASE}/repos/${owner}/${repo}/contents/${filePath}?ref=${branchQuery}`
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers,
    cache: 'no-store',
  })

  if (res.status === 304 && cached) {
    return {
      progress: cloneProgress(cached.progress),
      sha: cached.sha,
      rawCanonical: cached.rawCanonical,
      wasPlaintext: false,
    }
  }

  if (res.status === 404) {
    if (getMatchingRemoteCache(cacheKey)) {
      remoteCache = null
    }
    const refRes = await fetchWithTimeout(`${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
      method: 'GET',
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    })
    if (refRes.status === 404) {
      throw new GitHubSyncError(`远端仓库不存在分支 "${rawBranch}"，请先创建该分支或检查分支名`, {
        status: 404,
        retryable: false,
      })
    }
    if (!refRes.ok) {
      const refErrText = await refRes.text().catch(() => '')
      throw createGitHubHttpError(
        refRes.status,
        refErrText.slice(0, 200),
        refRes.headers?.get?.('x-ratelimit-remaining'),
        parseRetryAfterMs(refRes.headers),
        Boolean(refRes.headers?.get?.('retry-after')),
      )
    }
    return { progress: createEmptyProgress(), sha: undefined, wasPlaintext: false }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw createGitHubHttpError(
      res.status,
      errText.slice(0, 200),
      res.headers?.get?.('x-ratelimit-remaining'),
      parseRetryAfterMs(res.headers),
      Boolean(res.headers?.get?.('retry-after')),
    )
  }

  const responseEtag = res.headers?.get?.('etag') ?? undefined
  const rawResp: unknown = await res.json()
  if (Array.isArray(rawResp)) {
    throw new GitHubSyncError('远端同步路径指向目录而非文件，请修改同步文件路径（如 progress.json）', {
      retryable: false,
    })
  }
  const data = (rawResp && typeof rawResp === 'object' ? rawResp : {}) as {
    sha?: string
    content?: string
    encoding?: string
    type?: string
    size?: number
  }
  if (data.type && data.type !== 'file') {
    throw new GitHubSyncError(`远端同步路径类型为 "${data.type}" 而非普通文件，请检查同步文件路径`, {
      retryable: false,
    })
  }
  if (data.sha !== undefined && (typeof data.sha !== 'string' || !/^[0-9a-f]{40}$/i.test(data.sha))) {
    throw new GitHubSyncError('远端文件 SHA 格式无效，已拒绝继续同步', { retryable: false })
  }

  // Fast path: if GitHub reports identical git blob SHA and passphrase matches cache, skip PBKDF2 decrypt
  if (cached && typeof data.sha === 'string' && data.sha === cached.sha) {
    remoteCache = {
      ...cached,
      etag: responseEtag ?? cached.etag,
    }
    return {
      progress: cloneProgress(cached.progress),
      sha: cached.sha,
      rawCanonical: cached.rawCanonical,
      wasPlaintext: false,
    }
  }

  assertRemotePayloadSizeWithinLimit(data.size, '文件')

  let rawText: string
  if (typeof data.content === 'string' && data.encoding === 'base64') {
    assertRemoteBase64WithinLimit(data.content)
    rawText = decodeUtf8Base64(data.content)
  } else if (data.sha) {
    const blobRes = await fetchWithTimeout(`${API_BASE}/repos/${owner}/${repo}/git/blobs/${data.sha}`, {
      method: 'GET',
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    })
    if (!blobRes.ok) {
      const blobErrText = await blobRes.text().catch(() => '')
      throw createGitHubHttpError(
        blobRes.status,
        blobErrText.slice(0, 200),
        blobRes.headers?.get?.('x-ratelimit-remaining'),
        parseRetryAfterMs(blobRes.headers),
        Boolean(blobRes.headers?.get?.('retry-after')),
      )
    }
    const blob = (await blobRes.json()) as { content?: string; size?: number }
    assertRemotePayloadSizeWithinLimit(blob.size, ' Blob ')
    if (typeof blob.content !== 'string') {
      throw new GitHubSyncError('远端同步文件内容缺失，无法读取学习进度', { retryable: false })
    }
    assertRemoteBase64WithinLimit(blob.content)
    rawText = decodeUtf8Base64(blob.content)
  } else {
    throw new GitHubSyncError('远端同步响应缺少文件内容与版本摘要，已中止同步以保护本地进度', {
      retryable: false,
    })
  }

  assertRemotePayloadSizeWithinLimit(new TextEncoder().encode(rawText).byteLength, '解码内容')

  if (!rawText.trim()) {
    throw new GitHubSyncError('远端同步文件为空，无法解析学习进度', { retryable: false })
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch {
    throw new GitHubSyncError('远端同步文件不是有效的 JSON 格式，已中止同步以保护本地进度', {
      retryable: false,
    })
  }

  if (isEncryptedEnvelope(parsedJson)) {
    let report: SanitizeReport
    try {
      report = await decryptProgressWithReport(parsedJson, credentials.syncPassphrase)
    } catch (err) {
      if (getMatchingRemoteCache(cacheKey)) remoteCache = null
      throw err instanceof GitHubSyncError
        ? err
        : new GitHubSyncError(err instanceof Error ? err.message : '远端数据解密失败', {
            retryable: false,
          })
    }
    if (countDroppedSanitizeEntries(report) > 0) {
      if (getMatchingRemoteCache(cacheKey)) remoteCache = null
      throw new RemoteDroppedRecordsError({ sha: data.sha, report })
    }
    const decrypted = report.progress
    const rawCanonical = canonicalProgressFingerprint(decrypted)
    if (typeof data.sha === 'string' && data.sha) {
      remoteCache = {
        ...cacheKey,
        sha: data.sha,
        etag: responseEtag,
        progress: cloneProgress(decrypted),
        rawCanonical,
      }
    }
    return {
      progress: decrypted,
      sha: data.sha,
      rawCanonical,
      wasPlaintext: false,
    }
  }

  if (getMatchingRemoteCache(cacheKey)) {
    remoteCache = null
  }

  // Distinguish unsupported future/malformed encrypted envelopes from legacy plaintext
  if (
    parsedJson !== null &&
    typeof parsedJson === 'object' &&
    !Array.isArray(parsedJson) &&
    (parsedJson as Record<string, unknown>).format === ENCRYPTED_PROGRESS_FORMAT
  ) {
    throw new GitHubSyncError('远端加密同步文件版本不受支持或加密参数已损坏，请更新应用后再试', {
      retryable: false,
    })
  }

  const buildPlaintextSummary = (raw: unknown): string => {
    try {
      const report = sanitizeProgressWithReport(raw)
      const preview = report.progress
      const dropped = countDroppedSanitizeEntries(report)
      const base = `已交卷 ${Object.keys(preview.settledRuns).length} 轮 / 进行中 ${Object.keys(preview.activeRuns).length} 轮 / 笔记 ${Object.keys(preview.questionNotes).length} 条`
      return dropped > 0 ? `${base}（另有 ${dropped} 条异常记录）` : base
    } catch {
      return '未加密明文 JSON'
    }
  }

  // Security: refuse silent plaintext downgrade unless user explicitly confirms legacy migration
  if (
    !options?.allowPlaintextMigration ||
    (options.expectedPlaintextSha && data.sha !== options.expectedPlaintextSha)
  ) {
    throw new RemotePlaintextError({ sha: data.sha, summary: buildPlaintextSummary(parsedJson) })
  }

  const rawLegacyPlain = sanitizeImportedProgress(parsedJson)
  // Strip deletion tombstones & cloud clear markers from untrusted legacy plaintext
  const legacyPlain: SyncableProgress = {
    ...rawLegacyPlain,
    deletedRunIds: {},
    ...(rawLegacyPlain.appliedCloudClears ? { appliedCloudClears: undefined } : {}),
  }
  delete legacyPlain.appliedCloudClears
  return {
    progress: legacyPlain,
    sha: data.sha,
    rawCanonical: canonicalProgressFingerprint(legacyPlain),
    wasPlaintext: true,
  }
}

async function putRemoteProgress(
  settings: LocalSettings,
  credentials: SyncCredentials,
  progress: SyncableProgress,
  sha: string | undefined,
  now: number,
): Promise<{
  status: number
  sha?: string
  errorText?: string
  rateLimitRemaining?: string | null
  retryAfterMs?: number
  explicitRetryAfter?: boolean
}> {
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const filePath = normalizeGitHubPath(settings.githubPath)

  // Always encrypt progress on the client before uploading to GitHub
  let encryptedEnvelope: Awaited<ReturnType<typeof encryptProgress>>
  try {
    encryptedEnvelope = await encryptProgress(progress, credentials.syncPassphrase)
  } catch (err) {
    throw err instanceof GitHubSyncError
      ? err
      : new GitHubSyncError(err instanceof Error ? err.message : '进度加密失败', {
          retryable: false,
        })
  }
  const serialized = JSON.stringify(encryptedEnvelope, null, 2) + '\n'
  const serializedBytes = new TextEncoder().encode(serialized).byteLength
  if (serializedBytes > MAX_ENCRYPTED_ENVELOPE_BYTES) {
    throw new GitHubSyncError(
      `加密后的同步载荷体积（${formatByteSize(serializedBytes)}）超出单文件上传上限（16 MB），请先在「设置 → 历史轮次归档与保留」导出归档并精简早期记录后再同步`,
      { retryable: false },
    )
  }
  const body: Record<string, unknown> = {
    message: `sync: encrypted progress ${formatBeijingTimestamp(now)}`,
    content: encodeUtf8Base64(serialized),
    branch: settings.githubBranch.trim(),
  }
  if (sha) body.sha = sha

  const res = await fetchWithTimeout(`${API_BASE}/repos/${owner}/${repo}/contents/${filePath}`, {
    method: 'PUT',
    headers: {
      ...authHeaders(credentials.githubToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (res.ok) {
    const putJson = (await res.json().catch(() => null)) as { content?: { sha?: string } } | null
    const nextSha = typeof putJson?.content?.sha === 'string' ? putJson.content.sha : undefined
    return { status: res.status, sha: nextSha }
  }
  const errorText = await res.text().catch(() => '')
  const rateLimitRemaining = res.headers?.get?.('x-ratelimit-remaining') ?? null
  const retryAfterMs = parseRetryAfterMs(res.headers)
  const explicitRetryAfter = Boolean(res.headers?.get?.('retry-after'))
  return { status: res.status, errorText, rateLimitRemaining, retryAfterMs, explicitRetryAfter }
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
    const now = Date.now()
    let merged: SyncableProgress
    const alreadyApplied = operationId && remoteState.progress.appliedCloudClears?.[operationId] === true
    if (options?.clearOptions && !alreadyApplied) {
      if (
        typeof options.clearRequestedAt === 'number' &&
        Number.isFinite(options.clearRequestedAt) &&
        options.clearRequestedAt > 0
      ) {
        // Clear all remote records unconditionally (handling remote clock skew) while
        // preserving post-clear offline edits made locally after clearRequestedAt.
        const clearedRemote = clearProgressRecords(
          remoteState.progress,
          options.clearOptions,
          options.clearRequestedAt,
        ).progress
        const clearedLocal = clearProgressRecordsUpTo(
          local,
          options.clearOptions,
          options.clearRequestedAt,
          options,
        ).progress
        const promotedLocal = promotePostClearLocalRecords(clearedLocal, clearedRemote, options.clearRequestedAt, {
          ...options.clearOptions,
          notesRequestedAt: options.notesRequestedAt,
          starredRequestedAt: options.starredRequestedAt,
        })
        merged = mergeProgress(promotedLocal, clearedRemote)
      } else {
        merged = clearProgressRecords(mergeProgress(local, remoteState.progress), options.clearOptions, now).progress
      }
    } else {
      merged = mergeProgress(local, remoteState.progress)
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
            ? '本地与 GitHub 云端学习记录均已清空'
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
        remoteCache = {
          owner: settings.githubOwner.trim(),
          repo: settings.githubRepo.trim(),
          branch: settings.githubBranch.trim(),
          path: normalizeGitHubPath(settings.githubPath),
          passphraseHash,
          sha: put.sha,
          etag: undefined,
          progress: cloneProgress(toPush),
          rawCanonical: canonicalProgressFingerprint(toPush),
        }
      } else {
        remoteCache = null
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
              ? '已清除学习记录并加密同步至 GitHub 云端'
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
  validateSyncConfig(settings, currentCredentials, true)
  const normalizedNext = normalizeSyncPassphrase(nextPassphrase)
  if (!isValidSyncPassphrase(normalizedNext)) {
    throw new GitHubSyncError(`新同步口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`, {
      retryable: false,
    })
  }
  if (normalizedNext === normalizeSyncPassphrase(currentCredentials.syncPassphrase)) {
    throw new GitHubSyncError('新口令不能与当前口令相同', { retryable: false })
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

export async function testGitHubConnection(settings: LocalSettings, credentials: SyncCredentials): Promise<string> {
  validateSyncConfig(settings, credentials, false)
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branchRefPath = encodeBranchRefPath(settings.githubBranch)

  const repoRes = await fetchWithTimeout(`${API_BASE}/repos/${owner}/${repo}`, {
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

  const branchRes = await fetchWithTimeout(`${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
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
