import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_ENCRYPTED_ENVELOPE_BYTES, decryptProgress, encryptProgress, isEncryptedEnvelope } from '../lib/crypto'
import { GITHUB_API_BASE, fetchWithTimeout } from '../lib/githubSync/transport'
import { sanitizeLegacyPlaintextProgress } from '../lib/githubSync/legacyPlaintext'
import {
  GitHubSyncError,
  RemoteDroppedRecordsError,
  RemotePlaintextError,
  clearGitHubSyncCache,
  isRetryableSyncError,
  promotePostClearLocalRecords,
  rotateSyncPassphrase,
  syncWithGitHub,
  testGitHubConnection,
  verifySyncPassphraseForRemote,
} from '../lib/githubSync'
import {
  clearProgressRecords,
  canonicalProgressFingerprint,
  createEmptyProgress,
  mergeProgress,
  mergeProgressWithTombstoneProtection,
} from '../lib/merge'
import { gunzipWithLimit } from '../lib/gunzip'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { DraftItem, SyncCredentials, SyncableProgress } from '../types'

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function decodeUtf8Base64(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder('utf-8').decode(bytes)
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const TEST_CREDS: SyncCredentials = {
  githubToken: 'github_pat_test_token',
  syncPassphrase: 'TestSyncPassword#2026',
}

function fakeSha(seed: number): string {
  return seed.toString(16).padStart(2, '0').repeat(20).slice(0, 40)
}

describe('githubSync integration', { timeout: 15_000 }, () => {
  afterEach(() => {
    clearGitHubSyncCache()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('encrypts progress on push (no plaintext) and skips redundant push when unchanged', async () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1000,
      questionNotes: {
        '903662': { canonicalId: 903662, text: '私人防火分区笔记', updatedAt: 1000 },
      },
    }

    let uploadedRaw = ''
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if ((!init?.method || init.method === 'GET') && url.includes('/contents/')) {
        if (!uploadedRaw) {
          return jsonResponse({ message: 'Not Found' }, 404)
        }
        return jsonResponse({
          sha: fakeSha(1),
          encoding: 'base64',
          content: encodeUtf8Base64(uploadedRaw),
        })
      }
      if ((!init?.method || init.method === 'GET') && url.includes('/git/ref/heads/')) {
        return jsonResponse({ ref: 'refs/heads/sync' }, 200)
      }
      if (init?.method === 'PUT' && url.includes('/contents/')) {
        const payload = JSON.parse(String(init.body)) as { content: string }
        uploadedRaw = decodeUtf8Base64(payload.content)
        return jsonResponse({ content: { sha: fakeSha(1) } }, 200)
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const firstSync = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(firstSync.pushed).toBe(true)
    expect(uploadedRaw).not.toContain('私人防火分区笔记')
    expect(isEncryptedEnvelope(JSON.parse(uploadedRaw))).toBe(true)

    // Second sync with identical snapshot should pull/verify cleanly without pushing
    const secondSync = await syncWithGitHub(firstSync.progress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(secondSync.pushed).toBe(false)
    expect(secondSync.pulled).toBe(false)
    expect(secondSync.progress).toEqual(firstSync.progress)
  })

  it('retries on HTTP 409 conflict, merges latest remote state, and preserves both notes', async () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1500,
      questionNotes: {
        '10': { canonicalId: 10, text: '本地笔记', updatedAt: 1500 },
      },
    }
    const remoteV1: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1200,
      questionNotes: {
        '20': { canonicalId: 20, text: '远端旧笔记', updatedAt: 1200 },
      },
    }
    const remoteV2: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1600,
      questionNotes: {
        '20': { canonicalId: 20, text: '远端并发新笔记', updatedAt: 1600 },
      },
    }

    const envV1 = JSON.stringify(await encryptProgress(remoteV1, TEST_CREDS.syncPassphrase, 10_000))
    const envV2 = JSON.stringify(await encryptProgress(remoteV2, TEST_CREDS.syncPassphrase, 10_000))

    let getCount = 0
    let putCount = 0
    let finalUploadedText = ''

    const fetchMock = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        getCount += 1
        return jsonResponse({
          sha: getCount === 1 ? fakeSha(2) : fakeSha(3),
          encoding: 'base64',
          content: encodeUtf8Base64(getCount === 1 ? envV1 : envV2),
        })
      }
      if (init.method === 'PUT') {
        putCount += 1
        if (putCount === 1) {
          return jsonResponse({ message: 'Conflict' }, 409)
        }
        const body = JSON.parse(String(init.body)) as { content: string }
        finalUploadedText = decodeUtf8Base64(body.content)
        return jsonResponse({ content: { sha: fakeSha(4) } }, 200)
      }
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(putCount).toBe(2)
    expect(result.pushed).toBe(true)
    expect(result.progress.questionNotes['10']?.text).toBe('本地笔记')
    expect(result.progress.questionNotes['20']?.text).toBe('远端并发新笔记')
    expect(isEncryptedEnvelope(JSON.parse(finalUploadedText))).toBe(true)
  })

  it('migrates legacy plaintext remote progress to encrypted envelope and flags upgrade', async () => {
    const legacyRemote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 900,
      questionNotes: {
        '5': { canonicalId: 5, text: '历史明文笔记', updatedAt: 900 },
      },
    }

    let uploadedRaw = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if (!init?.method || init.method === 'GET') {
          return jsonResponse({
            sha: fakeSha(5),
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(legacyRemote)),
          })
        }
        if (init.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { content: string }
          uploadedRaw = decodeUtf8Base64(body.content)
          return jsonResponse({ content: { sha: fakeSha(6) } }, 200)
        }
        throw new Error('Unexpected request')
      }),
    )

    // Default sync must reject remote plaintext to prevent downgrade/tombstone injection
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toBeInstanceOf(
      RemotePlaintextError,
    )
    expect(uploadedRaw).toBe('')

    // Explicit opt-in migrates legacy plaintext and overwrites remote with encrypted envelope
    const result = await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      allowPlaintextMigration: true,
    })
    expect(result.pushed).toBe(true)
    expect(result.pulled).toBe(true)
    expect(result.upgradedFromPlaintext).toBe(true)
    expect(result.progress.questionNotes['5']?.text).toBe('历史明文笔记')
    expect(uploadedRaw).not.toContain('历史明文笔记')
    expect(isEncryptedEnvelope(JSON.parse(uploadedRaw))).toBe(true)
  })

  it('skips redundant push when local and remote differ only by object key insertion order', async () => {
    const remoteProgress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 2000,
      questionNotes: {
        '10': { canonicalId: 10, text: 'A', updatedAt: 1000 },
        '20': { canonicalId: 20, text: 'B', updatedAt: 1000 },
      },
    }
    // Reverse insertion order locally
    const localProgress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1500,
      questionNotes: {
        '20': { canonicalId: 20, text: 'B', updatedAt: 1000 },
        '10': { canonicalId: 10, text: 'A', updatedAt: 1000 },
      },
    }
    const env = JSON.stringify(await encryptProgress(remoteProgress, TEST_CREDS.syncPassphrase, 10_000))
    let putCalled = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          putCalled = true
          return jsonResponse({}, 200)
        }
        return jsonResponse({
          sha: fakeSha(7),
          encoding: 'base64',
          content: encodeUtf8Base64(env),
        })
      }),
    )

    const result = await syncWithGitHub(localProgress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(result.pushed).toBe(false)
    expect(result.pulled).toBe(false)
    expect(putCalled).toBe(false)
  })

  it('rejects wrong passphrase without overwriting remote encrypted state', async () => {
    const remoteProgress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1000,
      questionNotes: { '1': { canonicalId: 1, text: '秘文', updatedAt: 1000 } },
    }
    const env = JSON.stringify(await encryptProgress(remoteProgress, TEST_CREDS.syncPassphrase, 10_000))

    let putCalled = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          putCalled = true
          return jsonResponse({}, 200)
        }
        return jsonResponse({
          sha: fakeSha(8),
          encoding: 'base64',
          content: encodeUtf8Base64(env),
        })
      }),
    )

    await expect(
      syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, {
        githubToken: TEST_CREDS.githubToken,
        syncPassphrase: 'WrongSyncKey#2026!',
      }),
    ).rejects.toThrow(/口令错误/)
    expect(putCalled).toBe(false)
  })

  it('reports public repo encryption warning and permission errors in testGitHubConnection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.endsWith('/git/ref/heads/sync')) {
          return jsonResponse({ ref: 'refs/heads/sync' }, 200)
        }
        return jsonResponse({ private: false, permissions: { push: true } }, 200)
      }),
    )

    const msg = await testGitHubConnection(DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(msg).toContain('连接成功')
    expect(msg).toContain('AES-256-GCM')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ private: true, permissions: { push: false } }, 200)),
    )
    await expect(testGitHubConnection(DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toThrow(/只读权限/)
  })

  it('encodes slash-containing branch refs cleanly and validates githubPath in testGitHubConnection', async () => {
    const requestedUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url.includes('/git/ref/heads/')) {
          return jsonResponse({ ref: 'refs/heads/learnloop/sync' }, 200)
        }
        return jsonResponse({ private: true, permissions: { push: true } }, 200)
      }),
    )

    const slashSettings = { ...DEFAULT_LOCAL_SETTINGS, githubBranch: 'learnloop/sync' }
    const msg = await testGitHubConnection(slashSettings, TEST_CREDS)
    expect(msg).toContain('learnloop/sync')
    expect(requestedUrls.some((u) => u.endsWith('/git/ref/heads/learnloop/sync'))).toBe(true)

    await expect(testGitHubConnection({ ...DEFAULT_LOCAL_SETTINGS, githubPath: ' /../ ' }, TEST_CREDS)).rejects.toThrow(
      /同步文件路径无效/,
    )
  })

  it('rejects directory targets or corrupt base64 and retries 422 on initial file creation race', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse([{ name: 'a.json', type: 'file' }], 200)),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toThrow(/指向目录/)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ sha: fakeSha(9), encoding: 'base64', content: '!!!not-base64!!!' }, 200)),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toThrow(/Base64/)

    const remoteCreated: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1000,
      questionNotes: { '99': { canonicalId: 99, text: '对端抢先创建', updatedAt: 1000 } },
    }
    const envCreated = JSON.stringify(await encryptProgress(remoteCreated, TEST_CREDS.syncPassphrase, 10_000))
    let getAttempt = 0
    let putAttempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        if ((!init?.method || init.method === 'GET') && url.includes('/git/ref/heads/')) {
          return jsonResponse({ ref: 'refs/heads/sync' }, 200)
        }
        if (!init?.method || init.method === 'GET') {
          getAttempt += 1
          if (getAttempt === 1) return jsonResponse({ message: 'Not Found' }, 404)
          return jsonResponse({
            sha: fakeSha(10),
            encoding: 'base64',
            content: encodeUtf8Base64(envCreated),
          })
        }
        if (init.method === 'PUT') {
          putAttempt += 1
          if (putAttempt === 1) return jsonResponse({ message: "sha wasn't supplied" }, 422)
          return jsonResponse({ content: { sha: fakeSha(11) } }, 200)
        }
        throw new Error('Unexpected fetch')
      }),
    )

    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1200,
      questionNotes: { '1': { canonicalId: 1, text: '本地笔记', updatedAt: 1200 } },
    }
    const res = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(putAttempt).toBe(2)
    expect(res.pushed).toBe(true)
    expect(res.progress.questionNotes['99']?.text).toBe('对端抢先创建')
    expect(res.progress.questionNotes['1']?.text).toBe('本地笔记')
  })

  it('uses If-None-Match ETag (304) and SHA fast-path to skip redundant PBKDF2 decrypts, while bypassing cache on 409 retry', async () => {
    const remoteProgress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1000,
      questionNotes: { '7': { canonicalId: 7, text: '缓存笔记', updatedAt: 1000 } },
    }
    const updatedRemote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 2000,
      questionNotes: { '8': { canonicalId: 8, text: '对端抢先更新', updatedAt: 2000 } },
    }
    const envV1 = JSON.stringify(await encryptProgress(remoteProgress, TEST_CREDS.syncPassphrase, 10_000))
    const envV2 = JSON.stringify(await encryptProgress(updatedRemote, TEST_CREDS.syncPassphrase, 10_000))

    const decryptSpy = vi.spyOn(globalThis.crypto.subtle, 'decrypt')
    let mode: 'initial' | '304' | 'same-sha' | '409-race' = 'initial'
    let sawIfNoneMatch = false
    let raceGet = 0
    let racePut = 0

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        if (mode === 'initial') {
          return new Response(
            JSON.stringify({
              sha: fakeSha(12),
              encoding: 'base64',
              content: encodeUtf8Base64(envV1),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"etag-v1"' } },
          )
        }
        if (mode === '304') {
          if (headers.get('If-None-Match') === '"etag-v1"') {
            sawIfNoneMatch = true
            return new Response(null, { status: 304 })
          }
          throw new Error('Expected If-None-Match header')
        }
        if (mode === 'same-sha') {
          return new Response(
            JSON.stringify({
              sha: fakeSha(12),
              encoding: 'base64',
              content: encodeUtf8Base64(envV1),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"etag-v1b"' } },
          )
        }
        // mode === '409-race'
        if (!init?.method || init.method === 'GET') {
          raceGet += 1
          if (raceGet === 1) {
            return new Response(null, { status: 304 })
          }
          return new Response(
            JSON.stringify({
              sha: fakeSha(13),
              encoding: 'base64',
              content: encodeUtf8Base64(envV2),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"etag-v2"' } },
          )
        }
        if (init.method === 'PUT') {
          racePut += 1
          if (racePut === 1) {
            return jsonResponse({ message: 'Conflict' }, 409)
          }
          return jsonResponse({ content: { sha: fakeSha(14) } }, 200)
        }
        throw new Error('Unexpected fetch')
      }),
    )

    // 1. Initial sync decrypts once and populates cache
    const first = await syncWithGitHub(remoteProgress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(first.pushed).toBe(false)
    expect(decryptSpy).toHaveBeenCalledTimes(1)

    // 2. 304 Not Modified skips decrypt completely
    mode = '304'
    const from304 = await syncWithGitHub(first.progress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(sawIfNoneMatch).toBe(true)
    expect(from304.pushed).toBe(false)
    expect(decryptSpy).toHaveBeenCalledTimes(1)

    // 3. Matching SHA on 200 skips decrypt completely
    mode = 'same-sha'
    const fromSha = await syncWithGitHub(first.progress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(fromSha.pushed).toBe(false)
    expect(decryptSpy).toHaveBeenCalledTimes(1)

    // 4. Local edit triggers PUT; 409 conflict bypasses cache on retry to merge envV2
    mode = '409-race'
    const localEdit: SyncableProgress = {
      ...first.progress,
      updatedAt: 2500,
      questionNotes: {
        ...first.progress.questionNotes,
        '9': { canonicalId: 9, text: '本地新笔记', updatedAt: 2500 },
      },
    }
    const mergedAfterRace = await syncWithGitHub(localEdit, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(racePut).toBe(2)
    expect(mergedAfterRace.pushed).toBe(true)
    expect(mergedAfterRace.progress.questionNotes['8']?.text).toBe('对端抢先更新')
    expect(mergedAfterRace.progress.questionNotes['9']?.text).toBe('本地新笔记')
    expect(decryptSpy).toHaveBeenCalledTimes(2)
  }, 15_000)

  it('trims leading and trailing whitespace on githubToken before Bearer header and ASCII check', async () => {
    let seenAuth = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        seenAuth = headers.get('Authorization') ?? ''
        return jsonResponse({
          private: true,
          permissions: { push: true },
        })
      }),
    )

    const status = await testGitHubConnection(DEFAULT_LOCAL_SETTINGS, {
      githubToken: '  \t github_pat_trimmed_123 \n ',
      syncPassphrase: TEST_CREDS.syncPassphrase,
    })
    expect(status).toContain('连接成功')
    expect(seenAuth).toBe('Bearer github_pat_trimmed_123')
  })

  it('rejects a non-JSON HTTP 200 remote response as non-retryable invalid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>portal</html>', { status: 200, headers: { 'content-type': 'text/html' } })),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toMatchObject({
      code: 'REMOTE_INVALID_JSON',
      retryable: false,
    })
  })

  it('rejects a non-JSON HTTP 200 blob response as non-retryable invalid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/contents/')) {
          return jsonResponse({ sha: fakeSha(2), type: 'file', size: 20 }, 200)
        }
        if (url.includes('/git/blobs/')) {
          return new Response('<html>portal</html>', { status: 200, headers: { 'content-type': 'text/html' } })
        }
        throw new Error(`Unexpected fetch: ${url}`)
      }),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toMatchObject({
      code: 'REMOTE_INVALID_JSON',
      retryable: false,
    })
  })

  it('classifies HTTP 408, 502, 503, and 504 gateway/timeout responses as retryable', async () => {
    for (const statusCode of [408, 502, 503, 504]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ message: `HTTP ${statusCode}` }, statusCode)),
      )
      let caught: unknown
      try {
        await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(GitHubSyncError)
      expect((caught as GitHubSyncError).status).toBe(statusCode)
      expect((caught as GitHubSyncError).retryable).toBe(true)
      expect(isRetryableSyncError(caught)).toBe(true)
    }
  })

  it('classifies rate limits, 5xx, and network errors as retryable while auth/plaintext are non-retryable', async () => {
    // 429 Too Many Requests -> retryable
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'Too Many Requests' }, 429)),
    )
    let err429: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      err429 = err
    }
    expect(err429).toBeInstanceOf(GitHubSyncError)
    expect(isRetryableSyncError(err429)).toBe(true)

    // 403 with x-ratelimit-remaining: 0 -> retryable
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '0' },
          }),
      ),
    )
    let err403Rate: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      err403Rate = err
    }
    expect(err403Rate).toBeInstanceOf(GitHubSyncError)
    expect(isRetryableSyncError(err403Rate)).toBe(true)

    // 403 permission error -> non-retryable
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'Resource not accessible by personal access token' }, 403)),
    )
    let err403Perm: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      err403Perm = err
    }
    expect(err403Perm).toBeInstanceOf(GitHubSyncError)
    expect(isRetryableSyncError(err403Perm)).toBe(false)

    // 401 -> non-retryable
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'Bad credentials' }, 401)),
    )
    let err401: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      err401 = err
    }
    expect(err401).toBeInstanceOf(GitHubSyncError)
    expect(isRetryableSyncError(err401)).toBe(false)

    // Network TypeError -> retryable; RemotePlaintextError -> non-retryable
    expect(isRetryableSyncError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isRetryableSyncError(new RemotePlaintextError())).toBe(false)
  })

  it('bypasses cache and atomically clears unseen remote runs, notes, and stars when clearOptions is passed', async () => {
    const remoteOnlyRun: SyncableProgress = {
      schemaVersion: 1,
      updatedAt: 3000,
      activeRuns: {},
      settledRuns: {
        remote_run_1: {
          id: 'remote_run_1',
          subjectCode: 'fire_technical',
          title: '远端历史真题',
          subtitle: '1 题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 1000,
          settledAt: 2000,
          updatedAt: 2000,
        },
      },
      deletedRunIds: {},
      questionNotes: {
        '7': { canonicalId: 7, text: '远端笔记', updatedAt: 3000 },
      },
      starredQuestions: {
        '7': { canonicalId: 7, starred: true, updatedAt: 3000 },
      },
    }

    const remoteEnv = await encryptProgress(remoteOnlyRun, TEST_CREDS.syncPassphrase)
    let currentRemoteContent = encodeUtf8Base64(JSON.stringify(remoteEnv))
    let currentSha = fakeSha(15)
    let putCount = 0

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            type: 'file',
            sha: currentSha,
            encoding: 'base64',
            content: currentRemoteContent,
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          putCount += 1
          const body = JSON.parse(String(init?.body)) as { content: string; sha?: string }
          expect(body.sha).toBe(currentSha)
          currentRemoteContent = body.content
          currentSha = fakeSha(16)
          return jsonResponse({ content: { sha: currentSha } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    // Local was already cleared before knowing about remote_run_1
    const localCleared = clearProgressRecords(
      createEmptyProgress(),
      { includeNotes: true, includeStarred: true },
      4000,
    ).progress

    const res = await syncWithGitHub(localCleared, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      clearOptions: { includeNotes: true, includeStarred: true },
    })

    expect(putCount).toBe(1)
    expect(res.pushed).toBe(true)
    expect(res.summary).toBe('已清除学习记录并加密同步至 GitHub 云端')
    expect(res.progress.settledRuns).toEqual({})
    expect(res.progress.deletedRunIds.remote_run_1).toBeGreaterThan(0)
    expect(res.progress.questionNotes['7']?.text).toBe('')
    expect(res.progress.starredQuestions?.['7']?.starred).toBe(false)

    // Merging with the stale peer snapshot keeps everything cleared
    const afterPeerSync = mergeProgress(remoteOnlyRun, res.progress)
    expect(afterPeerSync.settledRuns).toEqual({})
    expect(afterPeerSync.questionNotes['7']?.text).toBe('')
    expect(afterPeerSync.starredQuestions?.['7']?.starred).toBe(false)

    // Running clear sync again when both local and remote are already clean reports no-op
    const second = await syncWithGitHub(res.progress, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      clearOptions: { includeNotes: true, includeStarred: true },
    })
    expect(second.pushed).toBe(false)
    expect(second.summary).toBe('本地与 GitHub 云端学习记录均已清空')
  })

  it('does not replay a completed clear after another device writes a new note', async () => {
    const remote = createEmptyProgress()
    remote.appliedCloudClears = { 'clear-fixture': true }
    remote.questionNotes['7'] = { canonicalId: 7, text: 'written after clear', updatedAt: 6000 }
    const envelope = await encryptProgress(remote, TEST_CREDS.syncPassphrase, 10_000)
    const mockFetch = vi.fn(async (_input: string, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET')
      return jsonResponse({
        type: 'file',
        sha: fakeSha(20),
        encoding: 'base64',
        content: encodeUtf8Base64(JSON.stringify(envelope)),
      })
    })
    vi.stubGlobal('fetch', mockFetch)
    const result = await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      clearOptions: { includeNotes: true },
      clearRequestedAt: 5000,
      clearOperationId: 'clear-fixture',
    })
    expect(result.pushed).toBe(false)
    expect(result.progress.questionNotes['7']?.text).toBe('written after clear')
    expect(result.progress.appliedCloudClears).toEqual({ 'clear-fixture': true })
  })

  it('clears clock-skewed remote records while preserving post-clear local work when clearRequestedAt is set, and rejects oversized uploads non-retryably', async () => {
    const skewedRemote: SyncableProgress = {
      schemaVersion: 1,
      updatedAt: 99_999_999,
      activeRuns: {},
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {
        '7': { canonicalId: 7, text: '远端时钟超前笔记', updatedAt: 99_999_999 },
      },
      starredQuestions: {
        '7': { canonicalId: 7, starred: true, updatedAt: 99_999_999 },
      },
    }
    const remoteEnv = await encryptProgress(skewedRemote, TEST_CREDS.syncPassphrase, 10_000)
    let uploadedPlaintext: SyncableProgress | null = null

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            type: 'file',
            sha: fakeSha(17),
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(remoteEnv)),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          const body = JSON.parse(String(init?.body)) as { content: string }
          const env = JSON.parse(decodeUtf8Base64(body.content))
          const { decryptProgress } = await import('../lib/crypto')
          uploadedPlaintext = await decryptProgress(env, TEST_CREDS.syncPassphrase)
          return jsonResponse({ content: { sha: fakeSha(18) } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    const localPostClear: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 8000,
      questionNotes: {
        '88': { canonicalId: 88, text: '清除后新建笔记', updatedAt: 8000 },
      },
      starredQuestions: {
        '88': { canonicalId: 88, starred: true, updatedAt: 8000 },
      },
    }

    const res = await syncWithGitHub(localPostClear, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      clearOptions: { includeNotes: true, includeStarred: true },
      // Both records were added between the first clear and a later runs-only clear.
      clearVersions: { 'note:7': 99_999_999, 'star:7': 99_999_999 },
      clearRequestedAt: 9000,
      notesRequestedAt: 5000,
      starredRequestedAt: 5000,
    })

    expect(res.pushed).toBe(true)
    expect(uploadedPlaintext).not.toBeNull()
    expect(res.progress.questionNotes['7']?.text).toBe('')
    expect(res.progress.starredQuestions?.['7']?.starred).toBe(false)
    expect(res.progress.questionNotes['88']?.text).toBe('清除后新建笔记')
    expect(res.progress.starredQuestions?.['88']?.starred).toBe(true)

    // Rejects envelope exceeding MAX_ENCRYPTED_ENVELOPE_BYTES before PUT
    vi.stubGlobal('CompressionStream', undefined)
    const hugeUncompressed = createEmptyProgress()
    // 13 MiB plaintext (< 24 MiB limit) produces ~17.3 MiB base64 v1 envelope (> 16 MiB limit)
    hugeUncompressed.questionNotes['1'] = {
      canonicalId: 1,
      text: 'x'.repeat(13 * 1024 * 1024),
      updatedAt: 1000,
    }

    let putAttempted = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({ message: 'Not Found' }, 404)
        }
        if (url.includes('/git/ref/heads/') && method === 'GET') {
          return jsonResponse({ ref: 'refs/heads/sync' }, 200)
        }
        if (url.includes('/contents/') && method === 'PUT') {
          putAttempted = true
          return jsonResponse({ content: { sha: fakeSha(19) } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    expect(MAX_ENCRYPTED_ENVELOPE_BYTES).toBe(16 * 1024 * 1024)
    let caught: unknown
    try {
      await syncWithGitHub(hugeUncompressed, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      caught = err
    }
    expect(putAttempted).toBe(false)
    expect(caught).toBeInstanceOf(GitHubSyncError)
    expect((caught as GitHubSyncError).retryable).toBe(false)
    expect((caught as Error).message).toMatch(/上传上限|归档/)
  })

  it('treats authenticated 403 with a positive rate-limit remaining as a non-retryable permission error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
            status: 403,
            headers: {
              'Content-Type': 'application/json',
              'x-ratelimit-remaining': '42',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600),
            },
          }),
      ),
    )

    let caught: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(GitHubSyncError)
    expect((caught as GitHubSyncError).retryable).toBe(false)
    expect((caught as Error).message).toMatch(/权限不足/)
  })

  it('rejects control characters in PAT and unsafe owner/repo/branch values before network access', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, {
        ...TEST_CREDS,
        githubToken: 'github_pat_ok\ninjected',
      }),
    ).rejects.toThrow(/Token.*非法字符/)
    await expect(
      syncWithGitHub(createEmptyProgress(), { ...DEFAULT_LOCAL_SETTINGS, githubOwner: '../owner' }, TEST_CREDS),
    ).rejects.toThrow(/用户名/)
    await expect(
      syncWithGitHub(createEmptyProgress(), { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'repo/../other' }, TEST_CREDS),
    ).rejects.toThrow(/仓库名/)
    await expect(
      syncWithGitHub(createEmptyProgress(), { ...DEFAULT_LOCAL_SETTINGS, githubBranch: 'sync//main' }, TEST_CREDS),
    ).rejects.toThrow(/分支名/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed remote data.sha before using it in a blob URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ sha: '../../../etc/passwd', encoding: 'base64', content: '' }, 200)),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toThrow(
      /SHA 格式无效/,
    )
  })

  it('times out a successful GitHub response whose body stalls', async () => {
    vi.useFakeTimers()
    let markEntered: () => void = () => {}
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init?: RequestInit) => {
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{'))
            init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true })
          },
        })
        markEntered()
        return new Response(body, { status: 200 })
      }),
    )
    const result = expect(
      syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS),
    ).rejects.toMatchObject({ name: 'GitHubSyncError', retryable: true, message: expect.stringContaining('超时') })
    await entered
    await vi.advanceTimersByTimeAsync(20_000)
    await result
  })

  it('cancels GitHub response streams as soon as the byte limit is exceeded', async () => {
    let cancelled = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(8))
          },
          cancel() {
            cancelled = true
          },
        })
        return new Response(body, { status: 200 })
      }),
    )

    await expect(fetchWithTimeout('https://api.github.com/test', {}, 1000, 12)).rejects.toThrow(/超过安全上限/)
    expect(cancelled).toBe(true)
  })

  it.each([false, true])('verifies a committed rotation (lost PUT response: %s)', async (loseResponse) => {
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 4200,
      questionNotes: {
        '903662': { canonicalId: 903662, text: '轮换前笔记', updatedAt: 4200 },
      },
    }
    const oldEnvelope = await encryptProgress(progress, TEST_CREDS.syncPassphrase, 10_000)
    let remoteRaw = JSON.stringify(oldEnvelope)
    let currentSha = fakeSha(20)
    let putCount = 0

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            sha: currentSha,
            encoding: 'base64',
            content: encodeUtf8Base64(remoteRaw),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          putCount += 1
          const payload = JSON.parse(String(init?.body)) as { content: string; sha?: string }
          expect(payload.sha).toBe(currentSha)
          remoteRaw = decodeUtf8Base64(payload.content)
          currentSha = fakeSha(21)
          if (loseResponse) throw new TypeError('connection lost after server committed the PUT')
          return jsonResponse({ content: { sha: currentSha } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    const originalCredentials = { ...TEST_CREDS }
    const newPassphrase = 'Fire!Safe#2026-Rotated'
    const result = await rotateSyncPassphrase(DEFAULT_LOCAL_SETTINGS, TEST_CREDS, newPassphrase, 5000)
    expect(result.sha).toBe(fakeSha(21))
    expect(putCount).toBe(1)
    expect(TEST_CREDS).toEqual(originalCredentials)

    const rotatedEnvelope = JSON.parse(remoteRaw)
    expect(isEncryptedEnvelope(rotatedEnvelope)).toBe(true)
    await expect(decryptProgress(rotatedEnvelope, newPassphrase)).resolves.toEqual(progress)
    await expect(decryptProgress(rotatedEnvelope, TEST_CREDS.syncPassphrase)).rejects.toThrow(/口令错误|损坏/)
  })

  it('rejects passphrase rotation when the current remote passphrase is wrong and performs no upload', async () => {
    const progress = { ...createEmptyProgress(), updatedAt: 1000 }
    const remoteEnvelope = await encryptProgress(progress, 'DifferentOldPassword#2026', 10_000)
    const remoteRaw = JSON.stringify(remoteEnvelope)
    let putCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            sha: fakeSha(20),
            encoding: 'base64',
            content: encodeUtf8Base64(remoteRaw),
          })
        }
        if (method === 'PUT') putCount += 1
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await expect(rotateSyncPassphrase(DEFAULT_LOCAL_SETTINGS, TEST_CREDS, 'NewSyncKey#2026!')).rejects.toThrow(
      /口令错误|损坏/,
    )
    expect(putCount).toBe(0)
    await expect(decryptProgress(remoteEnvelope, 'DifferentOldPassword#2026')).resolves.toEqual(progress)
  })

  it('keeps the old ciphertext usable when passphrase rotation upload fails', async () => {
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 7000,
      questionNotes: {
        '7': { canonicalId: 7, text: '保留旧密文', updatedAt: 7000 },
      },
    }
    const oldEnvelope = await encryptProgress(progress, TEST_CREDS.syncPassphrase, 10_000)
    const remoteRaw = JSON.stringify(oldEnvelope)
    let putCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            sha: fakeSha(20),
            encoding: 'base64',
            content: encodeUtf8Base64(remoteRaw),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          putCount += 1
          return jsonResponse({ message: 'Conflict' }, 409)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await expect(rotateSyncPassphrase(DEFAULT_LOCAL_SETTINGS, TEST_CREDS, 'NewSyncKey#2026!')).rejects.toBeInstanceOf(
      GitHubSyncError,
    )
    expect(putCount).toBe(2)
    await expect(decryptProgress(oldEnvelope, TEST_CREDS.syncPassphrase)).resolves.toEqual(progress)
  })

  it('promotes post-clear local starredTables under clock skew and clears pre-clear remote starredTables', async () => {
    const promoted = promotePostClearLocalRecords(
      {
        ...createEmptyProgress(),
        updatedAt: 6000,
        starredTables: {
          'fire_technical:new:t0': { tableId: 'fire_technical:new:t0', starred: true, updatedAt: 6000 },
          'fire_technical:old:t0': { tableId: 'fire_technical:old:t0', starred: true, updatedAt: 4000 },
        },
      },
      {
        ...createEmptyProgress(),
        updatedAt: 9500,
        starredTables: {
          'fire_technical:new:t0': { tableId: 'fire_technical:new:t0', starred: false, updatedAt: 9500 },
          'fire_technical:old:t0': { tableId: 'fire_technical:old:t0', starred: true, updatedAt: 9500 },
        },
      },
      5000,
      { includeStarred: true, starredRequestedAt: 5000 },
    )
    expect(promoted.starredTables?.['fire_technical:new:t0']?.updatedAt).toBe(9501)
    expect(promoted.starredTables?.['fire_technical:old:t0']?.updatedAt).toBe(4000)

    const remoteClockSkewed: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 12_000,
      starredTables: {
        'fire_technical:old_remote:t0': { tableId: 'fire_technical:old_remote:t0', starred: true, updatedAt: 4000 },
        'fire_technical:new_local:t0': { tableId: 'fire_technical:new_local:t0', starred: false, updatedAt: 12_000 },
      },
    }
    const remoteEnv = await encryptProgress(remoteClockSkewed, TEST_CREDS.syncPassphrase)
    let uploadedPlaintext: SyncableProgress | null = null

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            type: 'file',
            sha: fakeSha(21),
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(remoteEnv)),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          const body = JSON.parse(String(init?.body)) as { content: string }
          const env = JSON.parse(decodeUtf8Base64(body.content))
          uploadedPlaintext = await decryptProgress(env, TEST_CREDS.syncPassphrase)
          return jsonResponse({ content: { sha: fakeSha(22) } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    const localPostClear: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 8000,
      starredTables: {
        'fire_technical:new_local:t0': { tableId: 'fire_technical:new_local:t0', starred: true, updatedAt: 8000 },
      },
    }

    const res = await syncWithGitHub(localPostClear, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      clearOptions: { includeNotes: false, includeStarred: true },
      clearRequestedAt: 9000,
      starredRequestedAt: 5000,
    })

    expect(res.pushed).toBe(true)
    expect(uploadedPlaintext).not.toBeNull()
    expect(res.progress.starredTables?.['fire_technical:old_remote:t0']?.starred).toBe(false)
    expect(res.progress.starredTables?.['fire_technical:new_local:t0']?.starred).toBe(true)
  })

  it('aborts syncWithGitHub with RemoteDroppedRecordsError when remote encrypted snapshot drops records, issues zero PUTs, and avoids cache poisoning', async () => {
    const rawRemoteWithFutureScope = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 10_000,
      activeRuns: {
        future_run: {
          id: 'future_run',
          subjectCode: 'fire_technical',
          title: '未来模式',
          subtitle: '1题',
          scopeKind: 'future_new_scope',
          mode: 'study',
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 9000,
          updatedAt: 10_000,
        },
      },
      settledRuns: {
        bad_settled: {
          id: 'bad_settled',
          subjectCode: 'fire_technical',
          items: [],
        },
      },
      questionNotes: {
        '7': { canonicalId: 7, text: '正常笔记', updatedAt: 9500 },
      },
    } as unknown as SyncableProgress
    const brokenEnv = await encryptProgress(rawRemoteWithFutureScope, TEST_CREDS.syncPassphrase, 10_000)
    const validRemote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 12_000,
      questionNotes: {
        '7': { canonicalId: 7, text: '正常笔记', updatedAt: 9500 },
      },
    }
    const validEnv = await encryptProgress(validRemote, TEST_CREDS.syncPassphrase, 10_000)

    let remoteFixed = false
    let putCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          const payload = remoteFixed ? validEnv : brokenEnv
          return jsonResponse({
            type: 'file',
            sha: fakeSha(remoteFixed ? 32 : 31),
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(payload)),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          putCount += 1
          return jsonResponse({ content: { sha: fakeSha(33) } }, 200)
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    const localWithChanges: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 11_000,
      questionNotes: {
        '99': { canonicalId: 99, text: '本地新笔记', updatedAt: 11_000 },
      },
    }

    let caught: unknown
    try {
      await syncWithGitHub(localWithChanges, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(RemoteDroppedRecordsError)
    expect(caught).toBeInstanceOf(GitHubSyncError)
    expect(isRetryableSyncError(caught)).toBe(false)
    const droppedErr = caught as RemoteDroppedRecordsError
    expect(droppedErr.sha).toBe(fakeSha(31))
    expect(droppedErr.droppedTotal).toBe(2)
    expect(droppedErr.report.droppedActiveRuns).toBe(1)
    expect(droppedErr.report.droppedSettledRuns).toBe(1)
    expect(droppedErr.summary).toContain('已交卷 1 轮')
    expect(droppedErr.summary).toContain('进行中 1 轮')
    expect(putCount).toBe(0)

    // Cache must remain unpoisoned and next sync succeeds cleanly once remote is repaired
    remoteFixed = true
    const repaired = await syncWithGitHub(localWithChanges, DEFAULT_LOCAL_SETTINGS, TEST_CREDS)
    expect(repaired.pushed).toBe(true)
    expect(repaired.progress.questionNotes['7']?.text).toBe('正常笔记')
    expect(repaired.progress.questionNotes['99']?.text).toBe('本地新笔记')
    expect(putCount).toBe(1)
  })

  it('aborts rotateSyncPassphrase with RemoteDroppedRecordsError in a single GET and zero PUTs when remote has dropped records', async () => {
    const malformedRemote = {
      ...createEmptyProgress(),
      updatedAt: 5000,
      questionNotes: {
        'bad-key': { canonicalId: 1, text: 'broken key', updatedAt: 5000 },
      },
    } as unknown as SyncableProgress
    const brokenEnv = await encryptProgress(malformedRemote, TEST_CREDS.syncPassphrase, 10_000)

    let getCount = 0
    let putCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          getCount += 1
          return jsonResponse({
            type: 'file',
            sha: fakeSha(40),
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(brokenEnv)),
          })
        }
        if (method === 'PUT') {
          putCount += 1
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    let caught: unknown
    try {
      await rotateSyncPassphrase(DEFAULT_LOCAL_SETTINGS, TEST_CREDS, 'Fire!Safe#2026-Rotated')
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(RemoteDroppedRecordsError)
    expect((caught as RemoteDroppedRecordsError).report.droppedNotes).toBe(1)
    expect(getCount).toBe(1)
    expect(putCount).toBe(0)
  })

  it('rejects redirected responses and missing 40-hex SHAs, and strips restoredRunIds on plaintext migration (M1)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const res = jsonResponse({ type: 'file', sha: fakeSha(40), encoding: 'base64', content: '' }, 200)
        Object.defineProperty(res, 'redirected', { value: true })
        return res
      }),
    )
    await expect(fetchWithTimeout(`${GITHUB_API_BASE}/repos/u/r/contents/progress.json`, {})).rejects.toThrow(/重定向/)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ type: 'file', encoding: 'base64', content: '' }, 200)),
    )
    await expect(syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS)).rejects.toThrow(
      /SHA 格式无效/,
    )

    const plainWithRestored = {
      ...createEmptyProgress(),
      updatedAt: 5000,
      restoredRunIds: { forged_run: 99999 },
      questionNotes: { '1': { canonicalId: 1, text: '旧明文笔记', updatedAt: 4000 } },
    }
    const sha = fakeSha(40)
    let seenPutBody = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          seenPutBody = String(init?.body ?? '')
          return jsonResponse({ content: { sha: fakeSha(40) } }, 200)
        }
        return jsonResponse({
          type: 'file',
          sha,
          encoding: 'base64',
          content: encodeUtf8Base64(JSON.stringify(plainWithRestored)),
        })
      }),
    )
    const synced = await syncWithGitHub(createEmptyProgress(), DEFAULT_LOCAL_SETTINGS, TEST_CREDS, {
      allowPlaintextMigration: true,
    })
    expect(synced.progress.restoredRunIds?.forged_run).toBeUndefined()
    expect(synced.progress.questionNotes['1']?.text).toBe('旧明文笔记')
    expect(seenPutBody.length).toBeGreaterThan(0)
  })

  it('converges to the same newer run when merging a local tombstone against remote newer work in either direction', async () => {
    const settled: SyncableProgress['settledRuns'][string] = {
      id: 'shared_run',
      subjectCode: 'fire_technical',
      title: '2025年真题',
      subtitle: '1 题',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [1],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1,
      maxScore: 1,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 500,
    }
    const draft: SyncableProgress['activeRuns'][string] = {
      id: 'shared_draft',
      subjectCode: 'fire_technical',
      title: '进行中',
      subtitle: '',
      scopeKind: 'annual',
      mode: 'study',
      questionIds: [1],
      currentIndex: 0,
      drafts: { 1: { selected: ['A'], excluded: [], note: '较新草稿', noteUpdatedAt: 500, updatedAt: 500 } },
      createdAt: 100,
      updatedAt: 500,
    }
    const tombstoneSide: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 300,
      deletedRunIds: { shared_run: 300, shared_draft: 300 },
    }
    const newerSide: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      settledRuns: { shared_run: settled },
      activeRuns: { shared_draft: draft },
    }

    const runAgainstRemote = async (local: SyncableProgress, remote: SyncableProgress) => {
      let remoteContent = encodeUtf8Base64(
        JSON.stringify(await encryptProgress(remote, TEST_CREDS.syncPassphrase, 10_000)),
      )
      const remoteSha = fakeSha(51)
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string | URL, init?: RequestInit) => {
          if ((init?.method ?? 'GET') === 'PUT') {
            const body = JSON.parse(String(init?.body)) as { content?: string }
            if (body.content) remoteContent = body.content
            return jsonResponse({ content: { sha: fakeSha(52) } }, 200)
          }
          return jsonResponse({ type: 'file', sha: remoteSha, encoding: 'base64', content: remoteContent })
        }),
      )
      return syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, { bypassCache: true })
    }

    const localTombstone = await runAgainstRemote(tombstoneSide, newerSide)
    const localNewer = await runAgainstRemote(newerSide, tombstoneSide)
    const normalize = (progress: SyncableProgress): SyncableProgress => ({ ...progress, updatedAt: 0 })
    expect(canonicalProgressFingerprint(normalize(localTombstone.progress))).toBe(
      canonicalProgressFingerprint(normalize(localNewer.progress)),
    )
    expect(localTombstone.progress.settledRuns.shared_run).toEqual(settled)
    expect(localNewer.progress.settledRuns.shared_run).toEqual(settled)
    expect(Object.values(localTombstone.progress.activeRuns)).toHaveLength(1)
    expect(Object.values(localTombstone.progress.activeRuns)[0]?.id).not.toBe('shared_draft')
    expect(Object.values(localNewer.progress.activeRuns)[0]?.drafts[1]?.note).toBe('较新草稿')
  })

  it('rejects incomplete dynamic Huffman code tables while accepting valid single-code tables', () => {
    const gzipHeader = [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]
    const malformedDeflate = () => {
      const bytes: number[] = []
      let cur = 0
      let count = 0
      const bit = (value: number) => {
        cur |= (value & 1) << count
        count += 1
        if (count === 8) {
          bytes.push(cur)
          cur = 0
          count = 0
        }
      }
      const bits = (value: number, n: number) => {
        for (let i = 0; i < n; i++) bit((value >> i) & 1)
      }
      bits(1, 1) // BFINAL
      bits(2, 2) // BTYPE=dynamic
      bits(0, 5) // HLIT=257 codes
      bits(0, 5) // HDIST=1 code
      bits(12, 4) // HCLEN=16 code-length entries
      const clOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2]
      for (let i = 0; i < 16; i++) {
        // Only code-length symbols 0 and 2 are used, each with length 1.
        bits(clOrder[i] === 0 || clOrder[i] === 2 ? 1 : 0, 3)
      }
      // Literal/length lengths: only symbols 0 and 256 have length 2 -> incomplete tree.
      bits(1, 1)
      for (let i = 1; i < 256; i++) bits(0, 1)
      bits(1, 1)
      bits(0, 1)
      if (count > 0) bytes.push(cur)
      return bytes
    }
    const malformed = new Uint8Array([...gzipHeader, ...malformedDeflate(), ...new Array(8).fill(0)])
    expect(() => gunzipWithLimit(malformed, 1024)).toThrow(/损坏/)
  })
  it('strips legacy plaintext tombstones, backupRestoreAt markers and future timestamps while preserving local records (P2-1)', async () => {
    const fixedNow = Date.parse('2026-12-31T00:00:00Z')
    vi.useFakeTimers()
    vi.setSystemTime(fixedNow)
    const future = fixedNow + 86_400_000
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1000,
      questionNotes: { '1': { canonicalId: 1, text: '本机笔记', updatedAt: 1000 } },
      starredQuestions: { '1': { canonicalId: 1, starred: true, updatedAt: 1000 } },
      starredTables: { tbl1: { tableId: 'tbl1', starred: true, updatedAt: 1000 } },
      activeRuns: {
        draft1: {
          id: 'draft1',
          subjectCode: 'fire_technical',
          title: '本机草稿',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'study',
          questionIds: [1],
          currentIndex: 0,
          drafts: {
            1: { selected: ['A'], excluded: [], note: '本机草稿笔记', noteUpdatedAt: 1000, updatedAt: 1000 },
          },
          createdAt: 500,
          updatedAt: 1000,
        },
      },
    }
    const legacyRemote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: future,
      deletedRunIds: {},
      promptTemplate: { text: '未来模板', updatedAt: future },
      questionNotes: {
        '1': { canonicalId: 1, text: '   ', updatedAt: future },
        '2': { canonicalId: 2, text: '未来伪造笔记', updatedAt: future },
        '3': { canonicalId: 3, text: '历史明文笔记', updatedAt: fixedNow - 1000 },
      },
      starredQuestions: {
        '1': { canonicalId: 1, starred: false, updatedAt: future },
        '3': { canonicalId: 3, starred: true, updatedAt: fixedNow - 1000 },
      },
      starredTables: {
        tbl1: { tableId: 'tbl1', starred: false, updatedAt: future },
        tbl3: { tableId: 'tbl3', starred: true, updatedAt: fixedNow - 1000 },
      },
      activeRuns: {
        draft1: {
          id: 'draft1',
          backupRestoreAt: future,
          subjectCode: 'fire_technical',
          title: '旧草稿',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'study',
          questionIds: [1],
          currentIndex: 0,
          drafts: {
            1: { selected: ['A'], excluded: [], note: '', noteUpdatedAt: future, updatedAt: future },
          },
          createdAt: future,
          updatedAt: future,
        },
      },
    }
    let uploadedRaw = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          const body = JSON.parse(String(init?.body)) as { content: string }
          uploadedRaw = decodeUtf8Base64(body.content)
          return jsonResponse({ content: { sha: fakeSha(31) } }, 200)
        }
        return jsonResponse({
          type: 'file',
          sha: fakeSha(30),
          encoding: 'base64',
          content: encodeUtf8Base64(JSON.stringify(legacyRemote)),
        })
      }),
    )
    const result = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, { allowPlaintextMigration: true })
    expect(result.pushed).toBe(true)
    expect(result.progress.updatedAt).toBe(fixedNow)
    expect(result.progress.questionNotes['1']?.text).toBe('本机笔记')
    expect(result.progress.questionNotes['2']).toEqual({ canonicalId: 2, text: '未来伪造笔记', updatedAt: 0 })
    expect(result.progress.questionNotes['3']?.text).toBe('历史明文笔记')
    expect(result.progress.starredQuestions?.['1']?.starred).toBe(true)
    expect(result.progress.starredQuestions?.['3']?.starred).toBe(true)
    expect(result.progress.starredTables?.tbl1?.starred).toBe(true)
    expect(result.progress.starredTables?.tbl3?.starred).toBe(true)
    expect(result.progress.promptTemplate).toEqual({ text: '未来模板', updatedAt: 0 })
    expect(result.progress.activeRuns.draft1?.backupRestoreAt).toBeUndefined()
    expect(result.progress.activeRuns.draft1?.createdAt).toBe(500)
    expect(result.progress.activeRuns.draft1?.updatedAt).toBe(1000)
    expect(result.progress.activeRuns.draft1?.drafts[1]?.note).toBe('本机草稿笔记')
    const renamedDraft = Object.entries(result.progress.activeRuns).find(([runId]) => runId !== 'draft1')
    expect(renamedDraft).toBeTruthy()
    expect(renamedDraft![1].id).toBe(renamedDraft![0])
    expect(renamedDraft![1].backupRestoreAt).toBeUndefined()
    expect(renamedDraft![1].updatedAt).toBe(0)
    expect(renamedDraft![1].createdAt).toBe(fixedNow)
    expect(renamedDraft![1].drafts[1]?.noteUpdatedAt).toBe(0)
    expect(uploadedRaw).not.toContain('历史明文笔记')
    expect(isEncryptedEnvelope(JSON.parse(uploadedRaw))).toBe(true)
  })

  it('strips future legacy draft selection/flag versions and settled updatedAt claims before merge', () => {
    const now = Date.parse('2026-12-31T00:00:00Z')
    const future = now + 86_400_000
    const makeDraftRun = (draft: DraftItem) => ({
      id: 'draft',
      subjectCode: 'fire_technical',
      title: '草稿',
      subtitle: '',
      scopeKind: 'annual' as const,
      mode: 'study' as const,
      questionIds: [1],
      currentIndex: 0,
      drafts: { 1: draft },
      createdAt: 100,
      updatedAt: 500,
    })
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      activeRuns: {
        draft: makeDraftRun({
          selected: ['A'],
          excluded: [],
          selectionUpdatedAt: 500,
          flagged: true,
          flaggedUpdatedAt: 500,
          note: '本机草稿',
          noteUpdatedAt: 500,
          updatedAt: 500,
        }),
      },
      deletedRunIds: { run: 500 },
    }
    const legacy: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: future,
      activeRuns: {
        draft: makeDraftRun({
          selected: ['B'],
          excluded: [],
          selectionUpdatedAt: future,
          flagged: false,
          flaggedUpdatedAt: future,
          note: '旧明文草稿',
          noteUpdatedAt: 500,
          updatedAt: 500,
        }),
      },
      settledRuns: {
        run: {
          id: 'run',
          subjectCode: 'fire_technical',
          title: '已交卷',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              questionType: 'single_choice',
              selected: ['B'],
              correctOptionIds: ['A'],
              outcome: 'wrong',
              earnedScore: 0,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 0,
          maxScore: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 1,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: future,
        },
      },
    }

    const sanitized = sanitizeLegacyPlaintextProgress(legacy, now)
    expect(sanitized.activeRuns.draft?.drafts[1].selectionUpdatedAt).toBe(0)
    expect(sanitized.activeRuns.draft?.drafts[1].flaggedUpdatedAt).toBe(0)
    expect(sanitized.settledRuns.run?.updatedAt).toBe(0)

    const merged = mergeProgressWithTombstoneProtection(local, sanitized)
    expect(merged.activeRuns.draft?.drafts[1]).toMatchObject({ selected: ['A'], flagged: true })
    expect(merged.settledRuns.run).toBeUndefined()
  })

  it('renames legacy plaintext settled runs that collide on ID with different immutable identity instead of overwriting local settled history (P2-1)', async () => {
    const makeSettled = (
      id: string,
      note: string,
      selected: string[],
      settledAt: number,
    ): SyncableProgress['settledRuns'][string] => {
      const correct = selected.length === 1 && selected[0] === 'A'
      return {
        id,
        subjectCode: 'fire_technical',
        title: '2025年真题',
        subtitle: '1 题',
        scopeKind: 'annual',
        mode: 'exam',
        questionIds: [1],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected,
            correctOptionIds: ['A'],
            outcome: correct ? 'correct' : 'wrong',
            earnedScore: correct ? 1 : 0,
            maxScore: 1,
            note,
            noteUpdatedAt: 500,
          },
        ],
        totalScore: correct ? 1 : 0,
        maxScore: 1,
        correctCount: correct ? 1 : 0,
        omissionCount: 0,
        wrongCount: correct ? 0 : 1,
        skippedCount: 0,
        startedAt: 100,
        settledAt,
        updatedAt: settledAt,
      }
    }
    const localRun = makeSettled('shared_run', '本机已交卷笔记', ['A'], 200)
    const remoteRun = makeSettled('shared_run', '远端伪造已交卷', ['B'], 5000)
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      settledRuns: { shared_run: localRun },
      questionNotes: { '1': { canonicalId: 1, text: '本机笔记', updatedAt: 200 } },
      starredQuestions: { '1': { canonicalId: 1, starred: true, updatedAt: 200 } },
    }
    const legacyRemote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 5000,
      settledRuns: { shared_run: remoteRun },
      questionNotes: { '1': { canonicalId: 1, text: '', updatedAt: 5000 } },
      starredQuestions: { '1': { canonicalId: 1, starred: false, updatedAt: 5000 } },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          return jsonResponse({ content: { sha: fakeSha(42) } }, 200)
        }
        return jsonResponse({
          type: 'file',
          sha: fakeSha(41),
          encoding: 'base64',
          content: encodeUtf8Base64(JSON.stringify(legacyRemote)),
        })
      }),
    )
    const result = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, TEST_CREDS, { allowPlaintextMigration: true })
    expect(result.progress.settledRuns.shared_run).toEqual(localRun)
    const renamedEntry = Object.entries(result.progress.settledRuns).find(([runId]) => runId !== 'shared_run')
    expect(renamedEntry).toBeTruthy()
    const [renamedId, renamedRun] = renamedEntry!
    expect(renamedRun.id).toBe(renamedId)
    expect(renamedRun.items[0]?.selected).toEqual(['B'])
    expect(renamedRun.items[0]?.note).toBe('远端伪造已交卷')
    expect(result.progress.questionNotes['1']?.text).toBe('本机笔记')
    expect(result.progress.starredQuestions?.['1']?.starred).toBe(true)
  })

  it('verifySyncPassphraseForRemote blocks saving on oversized, invalid-KDF, empty, directory, non-file, corrupt JSON, or decrypt failures (P3)', async () => {
    const candidate = { githubToken: TEST_CREDS.githubToken, syncPassphrase: 'CandidateSync#2026!' }
    const expectBlocked = async (fetchImpl: () => Promise<Response>, messagePattern: RegExp) => {
      vi.stubGlobal('fetch', vi.fn(fetchImpl))
      let caught: unknown
      try {
        await verifySyncPassphraseForRemote(DEFAULT_LOCAL_SETTINGS, candidate)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(GitHubSyncError)
      const syncErr = caught as GitHubSyncError
      expect(syncErr.code).toBe('PASSPHRASE_VERIFY_FAILED')
      expect(syncErr.retryable).toBe(false)
      expect(syncErr.message).toMatch(messagePattern)
    }

    await expectBlocked(
      async () =>
        jsonResponse({
          type: 'file',
          sha: fakeSha(1),
          size: MAX_ENCRYPTED_ENVELOPE_BYTES + 1,
          encoding: 'base64',
          content: encodeUtf8Base64('{}'),
        }),
      /无法验证新口令.*超过安全上限/,
    )

    const envelope = await encryptProgress(createEmptyProgress(), TEST_CREDS.syncPassphrase, 10_000)
    await expectBlocked(
      async () =>
        jsonResponse({
          type: 'file',
          sha: fakeSha(2),
          encoding: 'base64',
          content: encodeUtf8Base64(JSON.stringify({ ...envelope, iterations: 1 })),
        }),
      /无法验证新口令.*安全范围/,
    )

    await expectBlocked(
      async () =>
        jsonResponse({
          type: 'file',
          sha: fakeSha(3),
          encoding: 'base64',
          content: encodeUtf8Base64('   \n'),
        }),
      /无法验证新口令.*为空/,
    )

    await expectBlocked(async () => jsonResponse([]), /无法验证新口令.*目录/)

    await expectBlocked(
      async () => jsonResponse({ type: 'dir', sha: fakeSha(4), content: '' }),
      /无法验证新口令.*而非普通文件/,
    )

    await expectBlocked(
      async () =>
        jsonResponse({
          type: 'file',
          sha: fakeSha(5),
          encoding: 'base64',
          content: encodeUtf8Base64('not valid json'),
        }),
      /无法验证新口令.*JSON/,
    )

    await expectBlocked(
      async () =>
        jsonResponse({
          type: 'file',
          sha: fakeSha(6),
          encoding: 'base64',
          content: encodeUtf8Base64(JSON.stringify(envelope)),
        }),
      /无法解密远端已有同步文件/,
    )
  })

  it('verifySyncPassphraseForRemote still allows saving when verification cannot run due to network, auth, or repository configuration errors', async () => {
    const candidate = { githubToken: TEST_CREDS.githubToken, syncPassphrase: 'CandidateSync#2026!' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await expect(verifySyncPassphraseForRemote(DEFAULT_LOCAL_SETTINGS, candidate)).resolves.toBeUndefined()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'Bad credentials' }, 401)),
    )
    await expect(verifySyncPassphraseForRemote(DEFAULT_LOCAL_SETTINGS, candidate)).resolves.toBeUndefined()

    const fetch404 = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/git/ref/heads/')) return jsonResponse({ message: 'Not Found' }, 404)
      return jsonResponse({ message: 'Not Found' }, 404)
    })
    vi.stubGlobal('fetch', fetch404)
    await expect(verifySyncPassphraseForRemote(DEFAULT_LOCAL_SETTINGS, candidate)).resolves.toBeUndefined()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'Server error' }, 502)),
    )
    await expect(verifySyncPassphraseForRemote(DEFAULT_LOCAL_SETTINGS, candidate)).resolves.toBeUndefined()
  })
})
