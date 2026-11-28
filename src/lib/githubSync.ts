import type { LocalSettings, SyncableProgress } from '../types'
import { createEmptyProgress, mergeProgress, sanitizeImportedProgress } from './merge'

export interface SyncResult {
  progress: SyncableProgress
  pulled: boolean
  pushed: boolean
  syncedAt: number
  summary: string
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
  const cleaned = b64.replace(/\s+/g, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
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

function validateSyncConfig(settings: LocalSettings): void {
  if (!settings.githubOwner.trim() || !settings.githubRepo.trim()) {
    throw new Error('请先填写 GitHub 用户名和仓库名')
  }
  if (!settings.githubBranch.trim() || !settings.githubPath.trim()) {
    throw new Error('请先填写同步分支名和文件路径')
  }
  if (!settings.githubToken.trim()) {
    throw new Error('请先在设置中填写 GitHub Fine-grained Token')
  }
}

function explainGitHubError(status: number, detail?: string): string {
  if (status === 401) return 'Token 无效或已过期，请检查 GitHub Fine-grained PAT（HTTP 401）'
  if (status === 403) return '权限不足：请确认 Token 已授予该仓库 Contents 的 Read and write 权限（HTTP 403）'
  if (status === 404) return '未找到目标仓库或分支，请确认仓库名、分支名及 Token 授权范围（HTTP 404）'
  if (status === 409) return '远端同步冲突，请重试（HTTP 409）'
  return `GitHub API 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`
}

async function fetchRemoteProgress(
  settings: LocalSettings,
): Promise<{ progress: SyncableProgress; sha?: string; rawCanonical?: string }> {
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branch = encodeURIComponent(settings.githubBranch.trim())
  const filePath = settings.githubPath
    .trim()
    .split('/')
    .map(encodeURIComponent)
    .join('/')

  const url = `${API_BASE}/repos/${owner}/${repo}/contents/${filePath}?ref=${branch}`
  const res = await fetch(url, {
    method: 'GET',
    headers: authHeaders(settings.githubToken),
    cache: 'no-store',
  })

  if (res.status === 404) {
    // Verify whether the branch exists so we give a clear actionable error if not
    const refRes = await fetch(
      `${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branch}`,
      {
        method: 'GET',
        headers: authHeaders(settings.githubToken),
        cache: 'no-store',
      },
    )
    if (refRes.status === 404) {
      throw new Error(`远端仓库不存在分支 "${settings.githubBranch.trim()}"，请先创建该分支或检查分支名`)
    }
    if (!refRes.ok) {
      throw new Error(explainGitHubError(refRes.status))
    }
    return { progress: createEmptyProgress(), sha: undefined }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(explainGitHubError(res.status, errText.slice(0, 120)))
  }

  const data = (await res.json()) as { sha?: string; content?: string; encoding?: string }
  let rawText = ''
  if (data.content && data.encoding === 'base64') {
    rawText = decodeUtf8Base64(data.content)
  } else if (data.sha) {
    // Large files (>1MB) omit content in Contents API; read via Git Blob API
    const blobRes = await fetch(`${API_BASE}/repos/${owner}/${repo}/git/blobs/${data.sha}`, {
      method: 'GET',
      headers: authHeaders(settings.githubToken),
      cache: 'no-store',
    })
    if (!blobRes.ok) {
      throw new Error(explainGitHubError(blobRes.status))
    }
    const blob = (await blobRes.json()) as { content: string }
    rawText = decodeUtf8Base64(blob.content)
  } else {
    return { progress: createEmptyProgress(), sha: data.sha }
  }

  const parsed = sanitizeImportedProgress(JSON.parse(rawText))
  return {
    progress: parsed,
    sha: data.sha,
    rawCanonical: JSON.stringify(parsed),
  }
}

async function putRemoteProgress(
  settings: LocalSettings,
  progress: SyncableProgress,
  sha: string | undefined,
  now: number,
): Promise<{ status: number; errorText?: string }> {
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const filePath = settings.githubPath
    .trim()
    .split('/')
    .map(encodeURIComponent)
    .join('/')

  const serialized = JSON.stringify(progress, null, 2) + '\n'
  const body: Record<string, unknown> = {
    message: `sync: progress ${formatBeijingTimestamp(now)}`,
    content: encodeUtf8Base64(serialized),
    branch: settings.githubBranch.trim(),
  }
  if (sha) body.sha = sha

  const res = await fetch(`${API_BASE}/repos/${owner}/${repo}/contents/${filePath}`, {
    method: 'PUT',
    headers: {
      ...authHeaders(settings.githubToken),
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
): Promise<SyncResult> {
  validateSyncConfig(settings)

  const maxAttempts = 3
  let lastError = ''

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remoteState = await fetchRemoteProgress(settings)
    const merged = mergeProgress(local, remoteState.progress)
    const now = Date.now()

    const localCanonical = JSON.stringify(local)
    const mergedCanonical = JSON.stringify(merged)
    const pulled = mergedCanonical !== localCanonical
    const needsPush = !remoteState.sha || mergedCanonical !== remoteState.rawCanonical

    if (!needsPush) {
      return {
        progress: merged,
        pulled,
        pushed: false,
        syncedAt: now,
        summary: pulled ? '已从 GitHub 拉取最新进度' : '已是最新，无需上传',
      }
    }

    const toPush: SyncableProgress = {
      ...merged,
      updatedAt: Math.max(merged.updatedAt || 0, now),
    }

    const put = await putRemoteProgress(settings, toPush, remoteState.sha, now)
    if (put.status >= 200 && put.status < 300) {
      return {
        progress: toPush,
        pulled,
        pushed: true,
        syncedAt: now,
        summary: pulled ? '已合并远端并上传同步' : '已上传同步至 GitHub',
      }
    }

    if (put.status === 409 && attempt < maxAttempts - 1) {
      lastError = explainGitHubError(409)
      continue
    }

    throw new Error(explainGitHubError(put.status, put.errorText?.slice(0, 120)))
  }

  throw new Error(lastError || '同步重试失败')
}

export async function testGitHubConnection(settings: LocalSettings): Promise<string> {
  validateSyncConfig(settings)
  const owner = encodeURIComponent(settings.githubOwner.trim())
  const repo = encodeURIComponent(settings.githubRepo.trim())
  const branch = encodeURIComponent(settings.githubBranch.trim())

  const repoRes = await fetch(`${API_BASE}/repos/${owner}/${repo}`, {
    headers: authHeaders(settings.githubToken),
    cache: 'no-store',
  })
  if (!repoRes.ok) {
    throw new Error(explainGitHubError(repoRes.status))
  }
  const repoJson = (await repoRes.json()) as { permissions?: { push?: boolean } }
  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new Error('Token 只有只读权限，请为该仓库开启 Contents: Read and write')
  }

  const branchRes = await fetch(`${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${branch}`, {
    headers: authHeaders(settings.githubToken),
    cache: 'no-store',
  })
  if (!branchRes.ok) {
    throw new Error(
      branchRes.status === 404
        ? `仓库连通正常，但未找到分支 "${settings.githubBranch.trim()}"`
        : explainGitHubError(branchRes.status),
    )
  }

  return `连接成功：${settings.githubOwner.trim()}/${settings.githubRepo.trim()} (${settings.githubBranch.trim()})`
}
