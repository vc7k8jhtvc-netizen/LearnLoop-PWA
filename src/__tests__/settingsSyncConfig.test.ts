import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  saveSettings: vi.fn<(settings: unknown) => Promise<void>>(),
  saveSyncCredentials: vi.fn<(creds: unknown) => Promise<void>>(),
  saveSettingsWithCredentials: vi.fn<(settings: unknown, creds: unknown) => Promise<void>>(),
}))

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>()
  return {
    ...actual,
    saveSettings: storageMocks.saveSettings,
    saveSyncCredentials: storageMocks.saveSyncCredentials,
    saveSettingsWithCredentials: storageMocks.saveSettingsWithCredentials,
  }
})

import { useSettingsSyncConfig } from '../components/app/useSettingsSyncConfig'
import { DEFAULT_LOCAL_SETTINGS, THEME_LOCAL_KEY } from '../lib/storage'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useSettingsSyncConfig persistence coordination', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    storageMocks.saveSettings.mockReset().mockResolvedValue(undefined)
    storageMocks.saveSyncCredentials.mockReset().mockResolvedValue(undefined)
    storageMocks.saveSettingsWithCredentials.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    dom.teardown()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountConfig() {
    const hydratedRef = { current: true }
    const onSyncConfigChangedRef = { current: vi.fn<(targetChanged: boolean) => void>() }
    const notify = vi.fn<(msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void>()
    const hook = renderHook(() => useSettingsSyncConfig({ hydratedRef, onSyncConfigChangedRef, notify }), {}, dom)
    return { ...hook, hydratedRef, onSyncConfigChangedRef, notify }
  }

  it('serializes overlapping settings commits so an older failure cannot roll back a newer save', async () => {
    const firstSave = deferred<void>()
    const secondSave = deferred<void>()
    storageMocks.saveSettings.mockReturnValueOnce(firstSave.promise).mockReturnValueOnce(secondSave.promise)
    const ctx = mountConfig()

    const first = ctx.result.current.commitSettings((prev) => ({ ...prev, githubRepo: 'Repo-First' }))
    await flushMicrotasks()
    expect(storageMocks.saveSettings).toHaveBeenCalledTimes(1)
    expect(ctx.result.current.settings.githubRepo).toBe('Repo-First')

    const second = ctx.result.current.commitSettings((prev) => ({ ...prev, theme: 'dark' }))
    await flushMicrotasks()
    // The second mutation waits for the first persistence attempt rather than racing it.
    expect(storageMocks.saveSettings).toHaveBeenCalledTimes(1)

    firstSave.reject(new Error('quota exceeded'))
    await expect(first).resolves.toBe(false)
    await flushMicrotasks()

    expect(storageMocks.saveSettings).toHaveBeenCalledTimes(2)
    expect(storageMocks.saveSettings.mock.calls[1][0]).toMatchObject({
      githubRepo: DEFAULT_LOCAL_SETTINGS.githubRepo,
      theme: 'dark',
    })
    expect(ctx.result.current.settings).toMatchObject({
      githubRepo: DEFAULT_LOCAL_SETTINGS.githubRepo,
      theme: 'dark',
    })

    secondSave.resolve()
    await expect(second).resolves.toBe(true)
    expect(ctx.result.current.settings.theme).toBe('dark')
    expect(ctx.result.current.settings.githubRepo).toBe(DEFAULT_LOCAL_SETTINGS.githubRepo)
    expect(ctx.notify).toHaveBeenCalledTimes(1)
  })

  it('queues lastSyncedAt metadata behind a sync bundle and writes it against the new target', async () => {
    const bundleSave = deferred<void>()
    storageMocks.saveSettingsWithCredentials.mockReturnValueOnce(bundleSave.promise)
    const ctx = mountConfig()
    const targetSettings = { ...ctx.result.current.settings, githubRepo: 'Repo-Bundle' }
    const creds = { githubToken: 'github_pat_bundle', syncPassphrase: 'bundle-passphrase' }

    const bundle = ctx.result.current.updateSyncConfigBundle(targetSettings, creds)
    await flushMicrotasks()
    expect(storageMocks.saveSettingsWithCredentials).toHaveBeenCalledTimes(1)
    expect(storageMocks.saveSettings).not.toHaveBeenCalled()

    const metadata = ctx.result.current.persistSettingsOnly((prev) => ({ ...prev, lastSyncedAt: 1234 }))
    await flushMicrotasks()
    expect(storageMocks.saveSettings).not.toHaveBeenCalled()

    bundleSave.resolve()
    await expect(bundle).resolves.toBe(true)
    await flushMicrotasks()
    expect(storageMocks.saveSettings).toHaveBeenCalledTimes(1)
    expect(storageMocks.saveSettings.mock.calls[0][0]).toMatchObject({
      githubRepo: 'Repo-Bundle',
      lastSyncedAt: 1234,
    })
    await expect(metadata).resolves.toBe(true)
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledTimes(1)
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)
  })

  it('rolls both settings and credentials back when the atomic bundle transaction fails', async () => {
    storageMocks.saveSettingsWithCredentials.mockRejectedValueOnce(new Error('transaction aborted'))
    const ctx = mountConfig()

    const ok = await ctx.result.current.updateSyncConfigBundle(
      { ...ctx.result.current.settings, githubRepo: 'Repo-Never-Saved' },
      { githubToken: 'github_pat_failed', syncPassphrase: 'failed-passphrase' },
    )

    expect(ok).toBe(false)
    expect(ctx.result.current.settings.githubRepo).toBe(DEFAULT_LOCAL_SETTINGS.githubRepo)
    expect(ctx.result.current.syncCreds).toEqual({ githubToken: '', syncPassphrase: '' })
    expect(ctx.onSyncConfigChangedRef.current).not.toHaveBeenCalled()
    expect(ctx.notify).toHaveBeenCalledWith(expect.stringContaining('原有配置保持不变'), 'error')
  })

  it('restores the lightweight theme hint and notifies target changes for regular commits', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === THEME_LOCAL_KEY ? 'dark' : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
    const ctx = mountConfig()
    expect(ctx.result.current.settings.theme).toBe('dark')

    await expect(
      ctx.result.current.commitSettings((prev) => ({
        ...prev,
        githubRepo: 'Repo-Changed',
      })),
    ).resolves.toBe(true)
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)
  })

  it('updates credentials through the same queue and restores the prior key after failure', async () => {
    const ctx = mountConfig()
    storageMocks.saveSyncCredentials.mockResolvedValueOnce(undefined)

    await expect(
      ctx.result.current.updateSyncCreds({
        githubToken: '  github_pat_clean  ',
        syncPassphrase: 'clean-passphrase',
      }),
    ).resolves.toBe(true)
    expect(ctx.result.current.syncCreds).toEqual({
      githubToken: 'github_pat_clean',
      syncPassphrase: 'clean-passphrase',
    })
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)

    storageMocks.saveSyncCredentials.mockRejectedValueOnce(new Error('idb blocked'))
    await expect(
      ctx.result.current.updateSyncCreds({
        githubToken: 'github_pat_failed',
        syncPassphrase: 'failed-passphrase',
      }),
    ).resolves.toBe(false)
    expect(ctx.result.current.syncCreds).toEqual({
      githubToken: 'github_pat_clean',
      syncPassphrase: 'clean-passphrase',
    })
    expect(ctx.notify).toHaveBeenCalledWith('idb blocked', 'error')
  })
})
