import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudSyncRuntime } from '../features/cloudSync/runtime'
import { encryptProgress } from '../lib/crypto'
import { clearGitHubSyncCache } from '../lib/githubSync'
import { createEmptyProgress } from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { LocalSettings, SyncCredentials, SyncableProgress } from '../types'
import { installMiniDom, MiniEvent, type MiniDomHandle } from './helpers/miniDom'

function makeControllerDeps(
  overrides: Partial<ConstructorParameters<typeof CloudSyncRuntime>[0]['controllerDeps']> = {},
) {
  let progress = createEmptyProgress()
  const settings: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS, autoSyncOnSubmit: false }
  const credentials: SyncCredentials = {
    githubToken: 'github_pat_test',
    syncPassphrase: 'Password#2026',
  }
  const syncWithGitHubFn = vi.fn(async (local: SyncableProgress) => ({
    progress: local,
    pulled: false,
    pushed: false,
    syncedAt: 1000,
    summary: 'ok',
  }))
  return {
    get progress() {
      return progress
    },
    set progress(next: SyncableProgress) {
      progress = next
    },
    controllerDeps: {
      getProgress: () => progress,
      setProgress: (next: SyncableProgress) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => credentials,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => null,
      savePendingCloudClearFn: async () => {},
      clearPendingCloudClearFn: async () => {},
      saveProgressFn: async () => undefined,
      syncWithGitHubFn,
      ...overrides,
    },
    syncWithGitHubFn,
  }
}

describe('CloudSyncRuntime', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    clearGitHubSyncCache()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('delegates sync and pending-clear operations through the controller', async () => {
    const fixture = makeControllerDeps()
    const runtime = new CloudSyncRuntime({ controllerDeps: fixture.controllerDeps })

    await runtime.runSync(true)
    expect(fixture.syncWithGitHubFn).toHaveBeenCalledTimes(1)

    const intent = await runtime.registerPendingCloudClear({ includeNotes: true }, 1234)
    expect(intent.includeNotes).toBe(true)
    expect(fixture.progress).toEqual(createEmptyProgress())
    runtime.hydratePendingCloudClear(null)
    runtime.dispose()
  })

  it('starts browser lifecycle listeners and disposes cleanly', () => {
    const fixture = makeControllerDeps()
    const runtime = new CloudSyncRuntime({ controllerDeps: fixture.controllerDeps })
    runtime.start()

    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    dom.document.windowTarget.dispatchEvent(new MiniEvent('pagehide'))
    dom.document.windowTarget.dispatchEvent(new MiniEvent('online'))

    runtime.onStartup()
    runtime.onLocalProgressMutated(fixture.progress)
    runtime.onExitPractice()
    runtime.onSyncConfigChanged(false)
    runtime.onExternalProgressReset()
    runtime.dispose()

    expect(() => {
      dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
      dom.document.windowTarget.dispatchEvent(new MiniEvent('pagehide'))
      dom.document.windowTarget.dispatchEvent(new MiniEvent('online'))
    }).not.toThrow()
  })

  it('rotates passphrase atomically while holding lock, preserving dirty state, and draining pending resync (H2)', async () => {
    let releasePersist!: () => void
    let persistStarted = false
    let syncCallCount = 0
    let latestSyncing = false
    const syncWithGitHubFn = vi.fn(async (local: SyncableProgress) => {
      syncCallCount += 1
      return {
        progress: local,
        pulled: false,
        pushed: true,
        syncedAt: 1000 + syncCallCount,
        summary: 'ok',
      }
    })
    const fixture = makeControllerDeps({
      syncWithGitHubFn,
      onStateChange: (state) => {
        latestSyncing = state.syncing
      },
    })
    const env = await encryptProgress(fixture.progress, 'Password#2026', 10_000)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          return new Response(JSON.stringify({ content: { sha: 'b'.repeat(40) } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            type: 'file',
            sha: 'a'.repeat(40),
            encoding: 'base64',
            content: btoa(JSON.stringify(env)),
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        )
      }),
    )

    const runtime = new CloudSyncRuntime({ controllerDeps: fixture.controllerDeps })
    runtime.onLocalProgressMutated(fixture.progress)

    const persistCredentials = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          persistStarted = true
          releasePersist = () => resolve(true)
        }),
    )

    const rotatePromise = runtime.rotatePassphrase('RotatedPass#2026', persistCredentials)
    await vi.waitFor(() => expect(persistStarted).toBe(true))
    expect(latestSyncing).toBe(true)

    // Queue a sync while rotatePassphrase holds the lock across persistCredentials
    const queuedSyncPromise = runtime.runSync(true)
    expect(syncWithGitHubFn).toHaveBeenCalledTimes(0)

    releasePersist()
    const rotateResult = await rotatePromise
    expect(rotateResult.credentialsSaved).toBe(true)

    await queuedSyncPromise
    expect(syncWithGitHubFn).toHaveBeenCalledTimes(1)
    runtime.dispose()
  })
})
