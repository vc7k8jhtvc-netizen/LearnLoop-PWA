import type { BrowserContext } from '@playwright/test'
import { decryptProgress, encryptProgress, type EncryptedProgressEnvelope } from '../src/lib/crypto'
import type { SyncableProgress } from '../src/types'

export interface GitHubSyncMockState {
  remoteContent: string
  remoteSha: string
  remoteEtag: string
  putCount: number
  lastUploadedRaw: string
  putStatuses: number[]
  seenAuthHeaders: Set<string>
  conflictArmed: boolean
  conflictTriggered: boolean
}

interface InstallGitHubSyncMockOptions {
  passphrase?: string
  disableConditionalGet?: boolean
  onConflict?: (current: SyncableProgress) => SyncableProgress | Promise<SyncableProgress>
}

const shaFor = (value: number) => value.toString(16).padStart(40, '0')

/** Shared fake GitHub Contents/Git refs backend for cloud-sync E2E flows. */
export async function installGitHubSyncMock(
  context: BrowserContext,
  options: InstallGitHubSyncMockOptions = {},
): Promise<GitHubSyncMockState> {
  const state: GitHubSyncMockState = {
    remoteContent: '',
    remoteSha: '',
    remoteEtag: '',
    putCount: 0,
    lastUploadedRaw: '',
    putStatuses: [],
    seenAuthHeaders: new Set(),
    conflictArmed: false,
    conflictTriggered: false,
  }

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-GitHub-Api-Version, If-None-Match, Accept',
    'Access-Control-Expose-Headers': 'ETag',
  }
  const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' }

  await context.route('https://api.github.com/**', async (route) => {
    const req = route.request()
    const url = req.url()
    const method = req.method()

    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders })
      return
    }
    const auth = req.headers().authorization
    if (auth) state.seenAuthHeaders.add(auth)

    if (method === 'GET' && url.includes('/git/ref/heads/')) {
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ ref: 'refs/heads/sync' }),
      })
      return
    }

    if (method === 'GET' && url.includes('/contents/')) {
      if (!state.remoteContent) {
        await route.fulfill({
          status: 404,
          headers: jsonHeaders,
          body: JSON.stringify({ message: 'Not Found' }),
        })
        return
      }
      if (!options.disableConditionalGet && state.remoteEtag && req.headers()['if-none-match'] === state.remoteEtag) {
        await route.fulfill({ status: 304, headers: corsHeaders })
        return
      }
      await route.fulfill({
        status: 200,
        headers: state.remoteEtag ? { ...jsonHeaders, ETag: state.remoteEtag } : jsonHeaders,
        body: JSON.stringify({
          type: 'file',
          sha: state.remoteSha,
          encoding: 'base64',
          size: Buffer.byteLength(state.remoteContent, 'utf-8'),
          content: Buffer.from(state.remoteContent, 'utf-8').toString('base64'),
        }),
      })
      return
    }

    if (method === 'PUT' && url.includes('/contents/')) {
      if (state.conflictArmed && options.onConflict) {
        state.conflictArmed = false
        state.conflictTriggered = true
        state.putStatuses.push(409)
        if (!options.passphrase) throw new Error('Conflict mock requires a passphrase')
        const currentEnvelope = JSON.parse(state.remoteContent) as EncryptedProgressEnvelope
        const currentProgress = await decryptProgress(currentEnvelope, options.passphrase)
        const concurrentRemote = await options.onConflict(currentProgress)
        state.remoteContent = `${JSON.stringify(
          await encryptProgress(concurrentRemote, options.passphrase, 10_000),
          null,
          2,
        )}\n`
        state.remoteSha = shaFor(9001)
        state.remoteEtag = '"e2e-conflict-v2"'
        await route.fulfill({
          status: 409,
          headers: jsonHeaders,
          body: JSON.stringify({ message: 'progress.json does not match the current sha' }),
        })
        return
      }

      const body = JSON.parse(req.postData() ?? '{}') as { content?: string }
      state.lastUploadedRaw = Buffer.from(body.content ?? '', 'base64').toString('utf-8')
      state.remoteContent = state.lastUploadedRaw
      state.putCount += 1
      state.putStatuses.push(200)
      state.remoteSha = shaFor((state.conflictTriggered ? 1000 : 0) + state.putCount)
      state.remoteEtag = `"e2e-put-${state.putCount}"`
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ content: { sha: state.remoteSha } }),
      })
      return
    }

    await route.fulfill({ status: 404, headers: jsonHeaders, body: '{}' })
  })

  return state
}
