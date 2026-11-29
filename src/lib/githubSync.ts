import type { LocalSettings, SyncCredentials, SyncableProgress } from '../types'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  decryptProgress,
  encryptProgress,
  isEncryptedEnvelope,
  isValidSyncPassphrase,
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

function normalizeGitHubPath(rawPath: string): string {
  const normalized = rawPath
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map(encodeURIComponent)
    .join('/')
  if (!normalized) {
    throw new Error('同步文件路径无效，请填写相对路径（如 progress.json）')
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
    throw new Error('请先填写同步分支名和文件路径')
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
    throw new Error('远端同步文件编码异常，无法解码 Base64 内容')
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
    throw new Error('请先填写 GitHub 用户名和仓库名')
  }
  if (!settings.githubBranch.trim() || !settings.githubPath.trim()) {
    throw new Error('请先填写同步分支名和文件路径')
  }
  encodeBranchRefPath(settings.githubBranch)
  normalizeGitHubPath(settings.githubPath)
  if (!credentials.githubToken.trim()) {
    throw new Error('请先在设置中填写 GitHub Fine-grained Token')
  }
  if (requirePassphrase && !isValidSyncPassphrase(credentials.syncPassphrase)) {
    throw new Error(
      `请先设置去除空白后至少 ${MIN_SYNC_PASSPHRASE_LENGTH} 位的客户端加密口令，同步数据将以 AES-256-GCM 密文上传`,
    )
  }
}

function explainGitHubError(status: number, detail?: string): string {
  if (status === 401) return 'Token 无效或已过期，请检查 GitHub Fine-grained PAT（HTTP 401）'
  if (status === 403)
    return '权限不足：请确认 Token 已授予该仓库 Contents 的 Read and write 权限（HTTP 403）'
  if (status === 404)
    return '未找到目标仓库或分支，请确认仓库名、分支名及 Token 授权范围（HTTP 404）'
  if (status === 409) return '远端同步冲突，请重试（HTTP 409）'
  return `GitHub API 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`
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
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branchQuery = encodeURIComponent(settings.githubBranch.trim())
  const branchRefPath = encodeBranchRefPath(settings.githubBranch)
  const filePath = normalizeGitHubPath(settings.githubPath)

  const url = `${API_BASE}/repos/${owner}/${repo}/contents/${filePath}?ref=${branchQuery}`
  const res = await fetch(url, {
    method: 'GET',
    headers: authHeaders(credentials.githubToken),
    cache: 'no-store',
  })

  if (res.status === 404) {
    const refRes = await fetch(`${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`, {
      method: 'GET',
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    })
    if (refRes.status === 404) {
      throw new Error(`远端仓库不存在分支 "${settings.githubBranch.trim()}"，请先创建该分支或检查分支名`)
    }
    if (!refRes.ok) {
      throw new Error(explainGitHubError(refRes.status))
    }
    return { progress: createEmptyProgress(), sha: undefined, wasPlaintext: false }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(explainGitHubError(res.status, errText.slice(0, 120)))
  }

  const rawResp: unknown = await res.json()
  if (Array.isArray(rawResp)) {
    throw new Error('远端同步路径指向目录而非文件，请修改同步文件路径（如 progress.json）')
  }
  const data = (rawResp && typeof rawResp === 'object'
    ? rawResp
    : {}) as { sha?: string; content?: string; encoding?: string; type?: string }
  if (data.type && data.type !== 'file') {
    throw new Error(`远端同步路径类型为 "${data.type}" 而非普通文件，请检查同步文件路径`)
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
      throw new Error(explainGitHubError(blobRes.status))
    }
    const blob = (await blobRes.json()) as { content?: string }
    if (typeof blob.content !== 'string') {
      throw new Error('远端同步文件内容缺失，无法读取学习进度')
    }
    rawText = decodeUtf8Base64(blob.content)
  } else {
    return { progress: createEmptyProgress(), sha: data.sha, wasPlaintext: false }
  }

  if (!rawText.trim()) {
    throw new Error('远端同步文件为空，无法解析学习进度')
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch {
    throw new Error('远端同步文件不是有效的 JSON 格式，已中止同步以保护本地进度')
  }

  if (isEncryptedEnvelope(parsedJson)) {
    const decrypted = await decryptProgress(parsedJson, credentials.syncPassphrase)
    return {
      progress: decrypted,
      sha: data.sha,
      rawCanonical: canonicalProgressFingerprint(decrypted),
      wasPlaintext: false,
    }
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
): Promise<{ status: number; errorText?: string }> {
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

  if (res.ok) return { status: res.status }
  const errorText = await res.text().catch(() => '')
  return { status: res.status, errorText }
}

export async function syncWithGitHub(
  local: SyncableProgress,
  settings: LocalSettings,
  credentials: SyncCredentials,
  options?: SyncOptions,
): Promise<SyncResult> {
  validateSyncConfig(settings, credentials, true)

  const maxAttempts = 3
  let lastError = ''

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remoteState = await fetchRemoteProgress(settings, credentials, options)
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

    // Retry on 409 conflict, or 422 when racing another client on initial file creation (missing sha)
    const isRetryableConflict = put.status === 409 || (put.status === 422 && !remoteState.sha)
    if (isRetryableConflict && attempt < maxAttempts - 1) {
      lastError = explainGitHubError(put.status, put.errorText?.slice(0, 120))
      continue
    }

    throw new Error(explainGitHubError(put.status, put.errorText?.slice(0, 120)))
  }

  throw new Error(lastError || '同步重试失败')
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
    throw new Error(explainGitHubError(repoRes.status))
  }
  const repoJson = (await repoRes.json()) as { private?: boolean; permissions?: { push?: boolean } }
  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new Error('Token 只有只读权限，请为该仓库开启 Contents: Read and write')
  }

  const branchRes = await fetch(
    `${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branchRefPath}`,
    {
      headers: authHeaders(credentials.githubToken),
      cache: 'no-store',
    },
  )
  if (!branchRes.ok) {
    throw new Error(
      branchRes.status === 404
        ? `仓库连通正常，但未找到分支 "${settings.githubBranch.trim()}"`
        : explainGitHubError(branchRes.status),
    )
  }

  const visibilityNote =
    repoJson.private === false
      ? '（公开仓库：同步时将强制采用客户端 AES-256-GCM 加密上传）'
      : ''
  return `连接成功：${settings.githubOwner.trim()}/${settings.githubRepo.trim()} (${settings.githubBranch.trim()})${visibilityNote}`
}
