import type { LocalSettings, SyncCredentials, SyncableProgress } from '../../types'
import {
  ENCRYPTED_PROGRESS_FORMAT,
  MAX_ENCRYPTED_ENVELOPE_B64_CHARS,
  MAX_ENCRYPTED_ENVELOPE_BYTES,
  base64ToBytes,
  bytesToBase64,
  decryptProgressWithReport,
  ProgressCryptoError,
  encryptProgress,
  formatByteSize,
  hashPassphraseForCache,
  isEncryptedEnvelope,
} from '../crypto'
import { validateSyncPassphrase } from '../syncCredentials'
import {
  type SanitizeReport,
  canonicalProgressFingerprint,
  cloneProgress,
  countDroppedSanitizeEntries,
  createEmptyProgress,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
} from '../merge'
import { formatBeijingTimestamp } from '../dateTime'
import { buildSyncTargetBinding, normalizeStrictSyncPath } from '../storageSettings'
import {
  GitHubSyncError,
  type GitHubSyncErrorCode,
  RemoteDroppedRecordsError,
  RemotePlaintextError,
  type SyncOptions,
  createGitHubHttpError,
  parseRetryAfterMs,
} from './errors'
import { sanitizeLegacyPlaintextProgress } from './legacyPlaintext'

export const GITHUB_API_BASE = 'https://api.github.com'
const FETCH_TIMEOUT_MS = 20_000
const MAX_GITHUB_API_RESPONSE_BYTES = Math.ceil(MAX_ENCRYPTED_ENVELOPE_BYTES / 3) * 4 + 1024 * 1024

export interface RemoteSyncCacheEntry {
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

export function setRemoteSyncCache(entry: RemoteSyncCacheEntry | null): void {
  remoteCache = entry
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

export function normalizeGitHubPath(rawPath: string): string {
  const clean = normalizeStrictSyncPath(rawPath)
  if (!clean) {
    throw new GitHubSyncError(
      '同步文件路径无效，请使用合法相对路径（禁止包含 .、..、空段、反斜杠或控制字符，如 progress.json）',
      { retryable: false, code: 'CONFIG_INVALID' },
    )
  }
  return clean.split('/').map(encodeURIComponent).join('/')
}

function assertRemotePayloadSizeWithinLimit(byteSize: number | undefined, label: string): void {
  if (typeof byteSize === 'number' && Number.isFinite(byteSize) && byteSize > MAX_ENCRYPTED_ENVELOPE_BYTES) {
    throw new GitHubSyncError(
      `远端同步${label}体积（${formatByteSize(byteSize)}）超过安全上限（${formatByteSize(MAX_ENCRYPTED_ENVELOPE_BYTES)}），已拒绝解码以保护设备内存`,
      { retryable: false, code: 'REMOTE_TOO_LARGE' },
    )
  }
}

function assertRemoteBase64WithinLimit(encoded: string): void {
  const compactLength = encoded.replace(/\s+/g, '').length
  if (compactLength > MAX_ENCRYPTED_ENVELOPE_B64_CHARS) {
    throw new GitHubSyncError(
      `远端同步文件 Base64 长度超过安全上限（${formatByteSize(MAX_ENCRYPTED_ENVELOPE_BYTES)}），已拒绝解码以保护设备内存`,
      { retryable: false, code: 'REMOTE_TOO_LARGE' },
    )
  }
}

export function encodeBranchRefPath(rawBranch: string): string {
  const encoded = rawBranch
    .trim()
    .split('/')
    .filter((seg) => seg.length > 0)
    .map(encodeURIComponent)
    .join('/')
  if (!encoded) {
    throw new GitHubSyncError('请先填写同步分支名和文件路径', { retryable: false, code: 'CONFIG_INVALID' })
  }
  return encoded
}

async function readResponseTextWithinLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new GitHubSyncError('GitHub API 响应超过安全上限，已拒绝读取以保护设备内存', {
      retryable: false,
      code: 'REMOTE_RESPONSE_TOO_LARGE',
    })
  }

  if (!response.body) return ''

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const textChunks: string[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new GitHubSyncError('GitHub API 响应超过安全上限，已拒绝读取以保护设备内存', {
          retryable: false,
          code: 'REMOTE_RESPONSE_TOO_LARGE',
        })
      }
      textChunks.push(decoder.decode(value, { stream: true }))
    }
    textChunks.push(decoder.decode())
    return textChunks.join('')
  } finally {
    reader.releaseLock()
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS,
  maxResponseBytes = MAX_GITHUB_API_RESPONSE_BYTES,
): Promise<Pick<Response, 'status' | 'ok' | 'headers' | 'text' | 'json'>> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new GitHubSyncError('GitHub 同步请求超时，请检查网络后重试', { retryable: true, code: 'NETWORK_TIMEOUT' }))
      controller?.abort()
    }, timeoutMs)
  })
  try {
    const readResponse = async () => {
      const response = await fetch(url, {
        ...init,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: controller?.signal,
      })
      if (response.redirected) {
        throw new GitHubSyncError('GitHub API 请求被重定向，已中止同步以保护凭据', {
          retryable: false,
          code: 'NETWORK_REDIRECT',
        })
      }
      const body = await readResponseTextWithinLimit(response, maxResponseBytes)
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
    throw new GitHubSyncError('远端同步文件编码异常，无法解码 Base64 内容', {
      retryable: false,
      code: 'REMOTE_INVALID_ENCODING',
    })
  }
}

export function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

export function validateSyncConfig(
  settings: LocalSettings,
  credentials: SyncCredentials,
  requirePassphrase: boolean,
): void {
  const owner = settings.githubOwner.trim()
  const repo = settings.githubRepo.trim()
  const branch = settings.githubBranch.trim()
  if (!owner || !repo) {
    throw new GitHubSyncError('请先填写 GitHub 用户名和仓库名', { retryable: false, code: 'CONFIG_INVALID' })
  }
  if (!/^[A-Za-z0-9-]+$/.test(owner)) {
    throw new GitHubSyncError('GitHub 用户名只能包含字母、数字与连字符', { retryable: false, code: 'CONFIG_INVALID' })
  }
  if (!/^[A-Za-z0-9._-]+$/.test(repo) || repo === '.' || repo === '..') {
    throw new GitHubSyncError('GitHub 仓库名包含非法字符', { retryable: false, code: 'CONFIG_INVALID' })
  }
  if (!branch || !settings.githubPath.trim()) {
    throw new GitHubSyncError('请先填写同步分支名和文件路径', { retryable: false, code: 'CONFIG_INVALID' })
  }
  if (!buildSyncTargetBinding(settings)) {
    if (
      branch.includes('\\') ||
      /[\x00-\x20\x7f~^:?*[\]]/.test(branch) ||
      branch.split('/').some((segment) => !segment || segment === '.' || segment === '..')
    ) {
      throw new GitHubSyncError('GitHub 分支名包含非法路径字符', { retryable: false, code: 'CONFIG_INVALID' })
    }
    throw new GitHubSyncError(
      '同步文件路径无效，请使用合法相对路径（禁止包含 .、..、空段、反斜杠或控制字符，如 progress.json）',
      { retryable: false, code: 'CONFIG_INVALID' },
    )
  }
  encodeBranchRefPath(settings.githubBranch)
  normalizeGitHubPath(settings.githubPath)
  const trimmedToken = credentials.githubToken.trim()
  if (!trimmedToken) {
    throw new GitHubSyncError('请先在设置中填写 GitHub Fine-grained Token', {
      retryable: false,
      code: 'CONFIG_INVALID',
    })
  }
  if (!/^[\x21-\x7e]+$/.test(trimmedToken)) {
    throw new GitHubSyncError('GitHub Token 包含空格、换行或其他非法字符，请重新粘贴', {
      retryable: false,
      code: 'CONFIG_INVALID',
    })
  }
  if (requirePassphrase) {
    const passphraseValidation = validateSyncPassphrase(credentials.syncPassphrase)
    if (!passphraseValidation.ok) {
      throw new GitHubSyncError(
        `${passphraseValidation.issue.message}；请先设置符合要求的客户端加密口令，同步数据将以 AES-256-GCM 密文上传`,
        { retryable: false, code: 'CONFIG_INVALID' },
      )
    }
  }
}

export async function fetchRemoteProgress(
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

  const url = `${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${filePath}?ref=${branchQuery}`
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
    const refRes = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
      method: 'GET',
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    })
    if (refRes.status === 404) {
      throw new GitHubSyncError(`远端仓库不存在分支 "${rawBranch}"，请先创建该分支或检查分支名`, {
        status: 404,
        retryable: false,
        code: 'HTTP_NOT_FOUND',
      })
    }
    if (refRes.status === 409) {
      const refErrText = await refRes.text().catch(() => '')
      throw new GitHubSyncError(
        `远端仓库尚为空仓库或分支 "${rawBranch}" 尚未初始化：请先在 GitHub 初始化仓库（创建首个提交或 README），再创建同步分支 "${rawBranch}" 后重试${refErrText ? `（${refErrText.slice(0, 120)}）` : ''}`,
        { status: 409, retryable: false, code: 'HTTP_CONFLICT' },
      )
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
  let rawResp: unknown
  try {
    rawResp = await res.json()
  } catch {
    throw new GitHubSyncError('远端同步文件不是有效的 JSON 格式，已中止同步以保护本地进度', {
      retryable: false,
      code: 'REMOTE_INVALID_JSON',
    })
  }
  if (Array.isArray(rawResp)) {
    throw new GitHubSyncError('远端同步路径指向目录而非文件，请修改同步文件路径（如 progress.json）', {
      retryable: false,
      code: 'REMOTE_DIRECTORY',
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
      code: 'REMOTE_NOT_FILE',
    })
  }
  if (typeof data.sha !== 'string' || !/^[0-9a-f]{40}$/i.test(data.sha)) {
    throw new GitHubSyncError('远端文件 SHA 格式无效（缺失或非 40 位十六进制），已拒绝继续同步', {
      retryable: false,
      code: 'REMOTE_INVALID_SHA',
    })
  }

  // Fast path: if GitHub reports identical git blob SHA and passphrase matches cache, skip PBKDF2 decrypt
  if (cached && data.sha === cached.sha) {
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
  } else {
    const blobRes = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/${owner}/${repo}/git/blobs/${data.sha}`, {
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
    let blob: { content?: string; size?: number }
    try {
      blob = (await blobRes.json()) as { content?: string; size?: number }
    } catch {
      throw new GitHubSyncError('远端同步文件数据不是有效的 JSON 格式，已中止同步以保护本地进度', {
        retryable: false,
        code: 'REMOTE_INVALID_JSON',
      })
    }
    assertRemotePayloadSizeWithinLimit(blob.size, ' Blob ')
    if (typeof blob.content !== 'string') {
      throw new GitHubSyncError('远端同步文件内容缺失，无法读取学习进度', {
        retryable: false,
        code: 'REMOTE_INVALID_ENCODING',
      })
    }
    assertRemoteBase64WithinLimit(blob.content)
    rawText = decodeUtf8Base64(blob.content)
  }

  assertRemotePayloadSizeWithinLimit(new TextEncoder().encode(rawText).byteLength, '解码内容')

  if (!rawText.trim()) {
    throw new GitHubSyncError('远端同步文件为空，无法解析学习进度', { retryable: false, code: 'REMOTE_EMPTY' })
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch {
    throw new GitHubSyncError('远端同步文件不是有效的 JSON 格式，已中止同步以保护本地进度', {
      retryable: false,
      code: 'REMOTE_INVALID_JSON',
    })
  }

  if (isEncryptedEnvelope(parsedJson)) {
    let report: SanitizeReport
    try {
      report = await decryptProgressWithReport(parsedJson, credentials.syncPassphrase)
    } catch (err) {
      if (getMatchingRemoteCache(cacheKey)) remoteCache = null
      if (err instanceof GitHubSyncError) throw err
      throw new GitHubSyncError(err instanceof Error ? err.message : '远端数据解密失败', {
        retryable: false,
        code: mapDecryptErrorCode(err),
      })
    }
    if (countDroppedSanitizeEntries(report) > 0) {
      if (getMatchingRemoteCache(cacheKey)) remoteCache = null
      throw new RemoteDroppedRecordsError({ sha: data.sha, report })
    }
    const decrypted = report.progress
    const rawCanonical = canonicalProgressFingerprint(decrypted)
    remoteCache = {
      ...cacheKey,
      sha: data.sha,
      etag: responseEtag,
      progress: cloneProgress(decrypted),
      rawCanonical,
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
      code: 'REMOTE_UNSUPPORTED_ENVELOPE',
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
  // Legacy plaintext is unauthenticated: strip tombstones, empty-note/unstar LWW claims,
  // backupRestoreAt markers and future timestamps before they can enter merge.
  const legacyPlain = sanitizeLegacyPlaintextProgress(rawLegacyPlain)
  return {
    progress: legacyPlain,
    sha: data.sha,
    rawCanonical: canonicalProgressFingerprint(legacyPlain),
    wasPlaintext: true,
  }
}

function mapDecryptErrorCode(err: unknown): GitHubSyncErrorCode {
  if (!(err instanceof ProgressCryptoError)) return 'REMOTE_DECRYPT_FAILED'
  switch (err.code) {
    case 'ENVELOPE_ITERATIONS_OUT_OF_RANGE':
      return 'REMOTE_INVALID_KDF'
    case 'ENVELOPE_TOO_LARGE':
      return 'REMOTE_TOO_LARGE'
    case 'PAYLOAD_FORMAT_INVALID':
    case 'PAYLOAD_DECOMPRESS_FAILED':
      return 'REMOTE_CORRUPT_PAYLOAD'
    case 'ENVELOPE_INVALID':
    case 'ENVELOPE_PARAMS_INVALID':
      return 'REMOTE_CORRUPT_ENVELOPE'
    case 'PASSPHRASE_INVALID':
    case 'PASSPHRASE_DECRYPT_FAILED':
      return 'REMOTE_DECRYPT_FAILED'
    case 'WEB_CRYPTO_UNAVAILABLE':
      return 'REMOTE_DECRYPT_FAILED'
    default:
      return 'REMOTE_DECRYPT_FAILED'
  }
}

export async function putRemoteProgress(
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

  const res = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${filePath}`, {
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
