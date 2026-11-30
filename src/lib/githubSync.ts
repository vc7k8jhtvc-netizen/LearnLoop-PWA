import type { LocalSettings, SyncCredentials, SyncableProgress } from '../types'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  decryptProgress,
  encryptProgress,
  isEncryptedEnvelope,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from './crypto'
import {
  canonicalProgressFingerprint,
  createEmptyProgress,
  mergeProgress,
  sanitizeImportedProgress,
} from './merge'

export interface SyncResult {
  progress: SyncableProgress
  pulled: boolean
  pushed: boolean
  syncedAt: number
  summary: string
  upgradedFromPlaintext?: boolean
}

export interface SyncOptions {
  allowPlaintextMigration?: boolean
  bypassCache?: boolean
}

export class RemotePlaintextError extends Error {
  readonly code = 'REMOTE_PLAINTEXT_REJECTED'
  constructor() {
    super(
      '远端同步文件为未加密明文，已拒绝自动合并以防篡改；如确需迁移历史明文进度，请手动确认迁移',
    )
    this.name = 'RemotePlaintextError'
  }
}

export class GitHubSyncError extends Error {
  readonly status?: number
  readonly retryable: boolean

  constructor(message: string, opts: { status?: number; retryable: boolean }) {
    super(message)
    this.name = 'GitHubSyncError'
    this.status = opts.status
    this.retryable = opts.retryable
  }
}

/**
 * Classifies whether a sync failure is transient (offline/network/rate-limit/5xx/409)
 * and eligible for automatic backoff retry, versus permanent (auth/passphrase/plaintext/config).
 */
export function isRetryableSyncError(err: unknown): boolean {
  if (err instanceof RemotePlaintextError) return false
  if (err instanceof GitHubSyncError) return err.retryable
  if (err instanceof TypeError) return true
  return false
}

interface RemoteSyncCacheEntry {
  owner: string
  repo: string
  branch: string
  path: string
  passphrase: string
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
  passphrase: string
}): RemoteSyncCacheEntry | null {
  if (!remoteCache) return null
  if (
    remoteCache.owner === target.owner &&
    remoteCache.repo === target.repo &&
    remoteCache.branch === target.branch &&
    remoteCache.path === target.path &&
    remoteCache.passphrase === target.passphrase
  ) {
    return remoteCache
  }
  return null
}

function normalizeGitHubPath(rawPath: string): string {
  const normalized = rawPath
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map(encodeURIComponent)
    .join('/')
  if (!normalized) {
    throw new GitHubSyncError('同步文件路径无效，请填写相对路径（如 progress.json）', {
      retryable: false,
    })
  }
  return normalized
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

const API_BASE = 'https://api.github.com'

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function decodeUtf8Base64(b64: string): string {
  try {
    const cleaned = b64.replace(/\s+/g, '')
    const binary = atob(cleaned)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return new TextDecoder('utf-8').decode(bytes)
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

function validateSyncConfig(
  settings: LocalSettings,
  credentials: SyncCredentials,
  requirePassphrase: boolean,
): void {
  if (!settings.githubOwner.trim() || !settings.githubRepo.trim()) {
    throw new GitHubSyncError('请先填写 GitHub 用户名和仓库名', { retryable: false })
  }
  if (!settings.githubBranch.trim() || !settings.githubPath.trim()) {
    throw new GitHubSyncError('请先填写同步分支名和文件路径', { retryable: false })
  }
  encodeBranchRefPath(settings.githubBranch)
  normalizeGitHubPath(settings.githubPath)
  if (!credentials.githubToken.trim()) {
    throw new GitHubSyncError('请先在设置中填写 GitHub Fine-grained Token', { retryable: false })
  }
  if (requirePassphrase && !isValidSyncPassphrase(credentials.syncPassphrase)) {
    throw new GitHubSyncError(
      `请先设置去除空白后至少 ${MIN_SYNC_PASSPHRASE_LENGTH} 位的客户端加密口令，同步数据将以 AES-256-GCM 密文上传`,
      { retryable: false },
    )
  }
}

function createGitHubHttpError(
  status: number,
  detail?: string,
  rateLimitRemaining?: string | null,
): GitHubSyncError {
  if (status === 401) {
    return new GitHubSyncError('Token 无效或已过期，请检查 GitHub Fine-grained PAT（HTTP 401）', {
      status,
      retryable: false,
    })
  }
  if (status === 403) {
    const isRateLimit =
      rateLimitRemaining === '0' || Boolean(detail && /rate\s*limit/i.test(detail))
    if (isRateLimit) {
      return new GitHubSyncError('GitHub API 触发频率限制，稍后将自动重试（HTTP 403）', {
        status,
        retryable: true,
      })
    }
    return new GitHubSyncError(
      '权限不足：请确认 Token 已授予该仓库 Contents 的 Read and write 权限（HTTP 403）',
      { status, retryable: false },
    )
  }
  if (status === 404) {
    return new GitHubSyncError(
      '未找到目标仓库或分支，请确认仓库名、分支名及 Token 授权范围（HTTP 404）',
      { status, retryable: false },
    )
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
    })
  }
  return new GitHubSyncError(
    `GitHub API 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`,
    {
      status,
      retryable: status >= 500,
    },
  )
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
  const passphrase = normalizeSyncPassphrase(credentials.syncPassphrase)
  const cacheKey = { owner: rawOwner, repo: rawRepo, branch: rawBranch, path: filePath, passphrase }

  const cached = !options?.bypassCache ? getMatchingRemoteCache(cacheKey) : null
  const headers = authHeaders(credentials.githubToken)
  if (cached?.etag) {
    headers['If-None-Match'] = cached.etag
  }

  const url = `${API_BASE}/repos/${owner}/${repo}/contents/${filePath}?ref=${branchQuery}`
  const res = await fetch(url, {
    method: 'GET',
    headers,
    cache: 'no-store',
  })

  if (res.status === 304 && cached) {
    return {
      progress: cached.progress,
      sha: cached.sha,
      rawCanonical: cached.rawCanonical,
      wasPlaintext: false,
    }
  }

  if (res.status === 404) {
    if (getMatchingRemoteCache(cacheKey)) {
      remoteCache = null
    }
    const refRes = await fetch(`${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
      method: 'GET',
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    })
    if (refRes.status === 404) {
      throw new GitHubSyncError(
        `远端仓库不存在分支 "${rawBranch}"，请先创建该分支或检查分支名`,
        { status: 404, retryable: false },
      )
    }
    if (!refRes.ok) {
      const refErrText = await refRes.text().catch(() => '')
      throw createGitHubHttpError(
        refRes.status,
        refErrText.slice(0, 200),
        refRes.headers?.get?.('x-ratelimit-remaining'),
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
    )
  }

  const responseEtag = res.headers?.get?.('etag') ?? undefined
  const rawResp: unknown = await res.json()
  if (Array.isArray(rawResp)) {
    throw new GitHubSyncError('远端同步路径指向目录而非文件，请修改同步文件路径（如 progress.json）', {
      retryable: false,
    })
  }
  const data = (rawResp && typeof rawResp === 'object'
    ? rawResp
    : {}) as { sha?: string; content?: string; encoding?: string; type?: string }
  if (data.type && data.type !== 'file') {
    throw new GitHubSyncError(
      `远端同步路径类型为 "${data.type}" 而非普通文件，请检查同步文件路径`,
      { retryable: false },
    )
  }

  // Fast path: if GitHub reports identical git blob SHA and passphrase matches cache, skip PBKDF2 decrypt
  if (cached && typeof data.sha === 'string' && data.sha === cached.sha) {
    remoteCache = {
      ...cached,
      etag: responseEtag ?? cached.etag,
    }
    return {
      progress: cached.progress,
      sha: cached.sha,
      rawCanonical: cached.rawCanonical,
      wasPlaintext: false,
    }
  }

  let rawText = ''
  if (typeof data.content === 'string' && data.encoding === 'base64') {
    rawText = decodeUtf8Base64(data.content)
  } else if (data.sha) {
    const blobRes = await fetch(`${API_BASE}/repos/${owner}/${repo}/git/blobs/${data.sha}`, {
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
      )
    }
    const blob = (await blobRes.json()) as { content?: string }
    if (typeof blob.content !== 'string') {
      throw new GitHubSyncError('远端同步文件内容缺失，无法读取学习进度', { retryable: false })
    }
    rawText = decodeUtf8Base64(blob.content)
  } else {
    return { progress: createEmptyProgress(), sha: data.sha, wasPlaintext: false }
  }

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
    let decrypted: SyncableProgress
    try {
      decrypted = await decryptProgress(parsedJson, credentials.syncPassphrase)
    } catch (err) {
      if (getMatchingRemoteCache(cacheKey)) remoteCache = null
      throw err
    }
    const rawCanonical = canonicalProgressFingerprint(decrypted)
    if (typeof data.sha === 'string' && data.sha) {
      remoteCache = {
        ...cacheKey,
        sha: data.sha,
        etag: responseEtag,
        progress: decrypted,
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

  // Security: refuse silent plaintext downgrade unless user explicitly confirms legacy migration
  if (!options?.allowPlaintextMigration) {
    throw new RemotePlaintextError()
  }

  const legacyPlain = sanitizeImportedProgress(parsedJson)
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
}> {
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const filePath = normalizeGitHubPath(settings.githubPath)

  // Always encrypt progress on the client before uploading to GitHub
  const encryptedEnvelope = await encryptProgress(progress, credentials.syncPassphrase)
  const serialized = JSON.stringify(encryptedEnvelope, null, 2) + '\n'
  const body: Record<string, unknown> = {
    message: `sync: encrypted progress ${formatBeijingTimestamp(now)}`,
    content: encodeUtf8Base64(serialized),
    branch: settings.githubBranch.trim(),
  }
  if (sha) body.sha = sha

  const res = await fetch(`${API_BASE}/repos/${owner}/${repo}/contents/${filePath}`, {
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
  return { status: res.status, errorText, rateLimitRemaining }
}

export async function syncWithGitHub(
  local: SyncableProgress,
  settings: LocalSettings,
  credentials: SyncCredentials,
  options?: SyncOptions,
): Promise<SyncResult> {
  validateSyncConfig(settings, credentials, true)

  const maxAttempts = 3
  let lastError: GitHubSyncError | null = null

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remoteState = await fetchRemoteProgress(settings, credentials, {
      ...options,
      bypassCache: Boolean(options?.bypassCache) || attempt > 0,
    })
    const merged = mergeProgress(local, remoteState.progress)
    const now = Date.now()

    const localCanonical = canonicalProgressFingerprint(local)
    const mergedCanonical = canonicalProgressFingerprint(merged)
    const pulled = mergedCanonical !== localCanonical
    const needsPush =
      !remoteState.sha || remoteState.wasPlaintext || mergedCanonical !== remoteState.rawCanonical

    if (!needsPush) {
      return {
        progress: merged,
        pulled,
        pushed: false,
        syncedAt: now,
        summary: pulled ? '已从 GitHub 解密拉取最新进度' : '已是最新加密状态，无需上传',
      }
    }

    const toPush: SyncableProgress = {
      ...merged,
      updatedAt: Math.max(merged.updatedAt || 0, now),
    }

    const put = await putRemoteProgress(settings, credentials, toPush, remoteState.sha, now)
    if (put.status >= 200 && put.status < 300) {
      if (put.sha) {
        remoteCache = {
          owner: settings.githubOwner.trim(),
          repo: settings.githubRepo.trim(),
          branch: settings.githubBranch.trim(),
          path: normalizeGitHubPath(settings.githubPath),
          passphrase: normalizeSyncPassphrase(credentials.syncPassphrase),
          sha: put.sha,
          etag: undefined,
          progress: toPush,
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
          : pulled
            ? '已解密合并并加密上传至 GitHub'
            : '已使用 AES-256-GCM 加密并上传至 GitHub',
      }
    }

    const putError = createGitHubHttpError(
      put.status,
      put.errorText?.slice(0, 200),
      put.rateLimitRemaining,
    )
    // Retry on 409 conflict, or 422 when racing another client on initial file creation (missing sha)
    const isRetryableConflict = put.status === 409 || (put.status === 422 && !remoteState.sha)
    if (isRetryableConflict && attempt < maxAttempts - 1) {
      lastError = putError
      continue
    }

    throw putError
  }

  throw lastError ?? new GitHubSyncError('同步重试失败', { retryable: true })
}

export async function testGitHubConnection(
  settings: LocalSettings,
  credentials: SyncCredentials,
): Promise<string> {
  validateSyncConfig(settings, credentials, false)
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branchRefPath = encodeBranchRefPath(settings.githubBranch)

  const repoRes = await fetch(`${API_BASE}/repos/${owner}/${repo}`, {
    headers: authHeaders(credentials.githubToken),
    cache: 'no-store',
  })
  if (!repoRes.ok) {
    const errText = await repoRes.text().catch(() => '')
    throw createGitHubHttpError(
      repoRes.status,
      errText.slice(0, 200),
      repoRes.headers?.get?.('x-ratelimit-remaining'),
    )
  }
  const repoJson = (await repoRes.json()) as { private?: boolean; permissions?: { push?: boolean } }
  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new GitHubSyncError('Token 只有只读权限，请为该仓库开启 Contents: Read and write', {
      status: 403,
      retryable: false,
    })
  }

  const branchRes = await fetch(
    `${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`,
    {
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    },
  )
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
    )
  }

  const visibilityNote =
    repoJson.private === false
      ? '（公开仓库：同步时将强制采用客户端 AES-256-GCM 加密上传）'
      : ''
  return `连接成功：${settings.githubOwner.trim()}/${settings.githubRepo.trim()} (${settings.githubBranch.trim()})${visibilityNote}`
}
