import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  saveSettings: vi.fn<(settings: unknown) => Promise<void>>(),
  saveSyncCredentials: vi.fn<(creds: unknown) => Promise<void>>(),
  saveSettingsWithCredentials: vi.fn<(settings: unknown, creds: unknown) => Promise<void>>(),
  loadSettings: vi.fn<() => Promise<unknown>>(),
  loadSyncCredentials: vi.fn<() => Promise<unknown>>(),
}))
const broadcastMocks = vi.hoisted(() => ({
  subscribeStorageUpdates: vi.fn(),
}))
const syncMocks = vi.hoisted(() => ({
  verifySyncPassphraseForRemote: vi.fn<(settings: unknown, creds: unknown) => Promise<void>>(),
}))

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>()
  return {
    ...actual,
    saveSettings: storageMocks.saveSettings,
    saveSyncCredentials: storageMocks.saveSyncCredentials,
    saveSettingsWithCredentials: storageMocks.saveSettingsWithCredentials,
    loadSettings: storageMocks.loadSettings,
    loadSyncCredentials: storageMocks.loadSyncCredentials,
  }
})

vi.mock('../lib/storageBroadcast', () => ({
  subscribeStorageUpdates: broadcastMocks.subscribeStorageUpdates,
}))

vi.mock('../lib/githubSync', () => ({
  verifySyncPassphraseForRemote: syncMocks.verifySyncPassphraseForRemote,
}))

import { useSettingsSyncConfig } from '../components/app/useSettingsSyncConfig'
import { CloudSyncSettingsCard } from '../components/settings/CloudSyncSettingsCard'
import { decryptProgress, ENCRYPTED_PROGRESS_FORMAT } from '../lib/crypto'
import { createEmptyProgress } from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS, THEME_LOCAL_KEY } from '../lib/storage'
import { hasLegacyCompatibleSyncCredentials, isLegacyCompatibleSyncPassphrase } from '../lib/syncCredentials'
import type { SyncableProgress } from '../types'
import {
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function decodeUtf8Base64(value: string): string {
  const binary = atob(value.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function createRawKeyV1Envelope(progress: SyncableProgress, passphrase: string) {
  const salt = new Uint8Array(16)
  const iv = new Uint8Array(12)
  crypto.getRandomValues(salt)
  crypto.getRandomValues(iv)
  const bytes = new TextEncoder()
  const material = await crypto.subtle.importKey('raw', bytes.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 10_000, salt },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bytes.encode(`${ENCRYPTED_PROGRESS_FORMAT}:v1`) },
    key,
    bytes.encode(JSON.stringify(progress)),
  )
  return {
    format: ENCRYPTED_PROGRESS_FORMAT,
    version: 1 as const,
    kdf: 'PBKDF2-SHA256' as const,
    iterations: 10_000,
    cipher: 'AES-256-GCM' as const,
    salt: btoa(String.fromCharCode(...salt)),
    iv: btoa(String.fromCharCode(...iv)),
    ciphertext: Buffer.from(ciphertext).toString('base64'),
    updatedAt: progress.updatedAt || 1000,
  }
}

describe('useSettingsSyncConfig persistence coordination', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    storageMocks.saveSettings.mockReset().mockResolvedValue(undefined)
    storageMocks.saveSyncCredentials.mockReset().mockResolvedValue(undefined)
    storageMocks.saveSettingsWithCredentials.mockReset().mockResolvedValue(undefined)
    storageMocks.loadSettings.mockReset().mockResolvedValue(DEFAULT_LOCAL_SETTINGS)
    storageMocks.loadSyncCredentials.mockReset().mockResolvedValue({ githubToken: '', syncPassphrase: '' })
    broadcastMocks.subscribeStorageUpdates.mockReset().mockReturnValue(() => {})
    syncMocks.verifySyncPassphraseForRemote.mockReset().mockResolvedValue(undefined)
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
    const creds = { githubToken: 'github_pat_bundle', syncPassphrase: 'BundleSync#2026!' }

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
      { githubToken: 'github_pat_failed', syncPassphrase: 'FailedSync#2026!' },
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

  it('refreshes settings and credentials when a sibling tab broadcasts a storage update', async () => {
    let handler: ((key: string) => void) | undefined
    broadcastMocks.subscribeStorageUpdates.mockImplementation((_keys: string[], callback: (key: string) => void) => {
      handler = callback
      return () => {}
    })
    const ctx = mountConfig()
    storageMocks.loadSettings.mockResolvedValue({ ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'Repo-Sibling' })
    storageMocks.loadSyncCredentials.mockResolvedValue({
      githubToken: 'github_pat_sibling',
      syncPassphrase: 'SiblingSync#2026!',
    })
    expect(handler).toBeDefined()
    handler?.('sync-creds-v1')
    await flushMicrotasks()
    expect(ctx.result.current.settings.githubRepo).toBe('Repo-Sibling')
    expect(ctx.result.current.syncCreds.githubToken).toBe('github_pat_sibling')
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)
  })

  it('refreshes state without resetting remote cache when only lastSyncedAt, theme or AI config changes', async () => {
    let handler: ((key: string) => void) | undefined
    broadcastMocks.subscribeStorageUpdates.mockImplementation((_keys: string[], callback: (key: string) => void) => {
      handler = callback
      return () => {}
    })
    const ctx = mountConfig()
    const onChanged = ctx.onSyncConfigChangedRef.current

    storageMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSyncedAt: 123456,
      theme: 'dark',
    })
    handler?.('settings-v1')
    await flushMicrotasks()
    expect(ctx.result.current.settings.lastSyncedAt).toBe(123456)
    expect(ctx.result.current.settings.theme).toBe('dark')
    expect(onChanged).not.toHaveBeenCalled()

    // An AI config broadcast only triggers a storage refresh, never a sync-target reset.
    handler?.('ai-config-v1')
    await flushMicrotasks()
    expect(onChanged).not.toHaveBeenCalled()

    // Cross-tab auto-sync preference changes notify without invalidating the remote cache.
    storageMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSyncedAt: 123456,
      theme: 'dark',
      autoSyncOnSubmit: false,
    })
    handler?.('settings-v1')
    await flushMicrotasks()
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledWith(false)

    // Sync target changes still reset the remote cache/epoch.
    storageMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSyncedAt: 123456,
      theme: 'dark',
      autoSyncOnSubmit: false,
      githubPath: 'other/progress.json',
    })
    handler?.('settings-v1')
    await flushMicrotasks()
    expect(onChanged).toHaveBeenLastCalledWith(true)
  })

  it('waits for hydration before handling sibling storage broadcasts', async () => {
    let handler: ((key: string) => void) | undefined
    broadcastMocks.subscribeStorageUpdates.mockImplementation((_keys: string[], callback: (key: string) => void) => {
      handler = callback
      return () => {}
    })
    const ctx = mountConfig()
    ctx.hydratedRef.current = false
    handler?.('settings-v1')
    await flushMicrotasks()
    expect(storageMocks.loadSettings).not.toHaveBeenCalled()
    ctx.hydratedRef.current = true
    storageMocks.loadSettings.mockResolvedValue({ ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'Repo-After-Hydrate' })
    handler?.('settings-v1')
    await flushMicrotasks()
    expect(ctx.result.current.settings.githubRepo).toBe('Repo-After-Hydrate')
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)
  })

  it('refuses a changed passphrase when the remote cannot be decrypted and accepts a verified one', async () => {
    const ctx = mountConfig()
    await ctx.result.current.updateSyncCreds({
      githubToken: 'github_pat_verify',
      syncPassphrase: 'OldSync#2026!',
    })
    const target = {
      ...ctx.result.current.settings,
      githubOwner: 'owner',
      githubRepo: 'repo',
      githubBranch: 'sync',
      githubPath: 'progress.json',
    }
    syncMocks.verifySyncPassphraseForRemote.mockRejectedValueOnce(new Error('同步加密口令错误或远端密文已损坏'))
    await expect(
      ctx.result.current.updateSyncConfigBundle(target, {
        githubToken: 'github_pat_verify',
        syncPassphrase: 'WrongSync#2026!',
      }),
    ).resolves.toBe(false)
    expect(storageMocks.saveSettingsWithCredentials).not.toHaveBeenCalled()
    expect(ctx.notify).toHaveBeenCalledWith(expect.stringContaining('远端'), 'error')

    syncMocks.verifySyncPassphraseForRemote.mockResolvedValueOnce(undefined)
    await expect(
      ctx.result.current.updateSyncConfigBundle(target, {
        githubToken: 'github_pat_verify',
        syncPassphrase: 'NewSync#2026!',
      }),
    ).resolves.toBe(true)
    expect(storageMocks.saveSettingsWithCredentials).toHaveBeenCalledTimes(1)
  })

  it('updates credentials through the same queue and restores the prior key after failure', async () => {
    const ctx = mountConfig()
    storageMocks.saveSyncCredentials.mockResolvedValueOnce(undefined)

    await expect(
      ctx.result.current.updateSyncCreds({
        githubToken: '  github_pat_clean  ',
        syncPassphrase: 'CleanSync#2026!',
      }),
    ).resolves.toBe(true)
    expect(ctx.result.current.syncCreds).toEqual({
      githubToken: 'github_pat_clean',
      syncPassphrase: 'CleanSync#2026!',
    })
    expect(ctx.onSyncConfigChangedRef.current).toHaveBeenCalledWith(true)

    storageMocks.saveSyncCredentials.mockRejectedValueOnce(new Error('idb blocked'))
    await expect(
      ctx.result.current.updateSyncCreds({
        githubToken: 'github_pat_failed',
        syncPassphrase: 'FailedSync#2026!',
      }),
    ).resolves.toBe(false)
    expect(ctx.result.current.syncCreds).toEqual({
      githubToken: 'github_pat_clean',
      syncPassphrase: 'CleanSync#2026!',
    })
    expect(ctx.notify).toHaveBeenCalledWith('idb blocked', 'error')
  })
})

describe('CloudSyncSettingsCard target validation and unsaved drafts', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    dom.teardown()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountCard(overrides: Partial<Parameters<typeof CloudSyncSettingsCard>[0]> = {}) {
    const onUpdateSyncConfig = vi.fn(async () => true)
    const onUpdateCredentials = vi.fn(async () => true)
    const onNotify = vi.fn()
    renderComponent(
      h(CloudSyncSettingsCard, {
        settings: DEFAULT_LOCAL_SETTINGS,
        syncCredentials: { githubToken: '', syncPassphrase: '' },
        syncing: false,
        onUpdateCredentials,
        onUpdateSyncConfig,
        onSyncNow: vi.fn(),
        onNotify,
        ...overrides,
      }),
      dom.container,
    )
    return { onUpdateSyncConfig, onUpdateCredentials, onNotify }
  }

  it('blocks saving an invalid sync target and shows an explicit error', async () => {
    const ctx = mountCard({
      settings: { ...DEFAULT_LOCAL_SETTINGS, githubOwner: 'invalid owner!' },
    })
    const saveBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('保存配置'),
    )
    expect(saveBtn).toBeTruthy()
    saveBtn!.click()
    await flushMicrotasks()
    expect(ctx.onUpdateSyncConfig).not.toHaveBeenCalled()
    expect(ctx.onNotify).toHaveBeenCalledWith(expect.stringContaining('同步目标配置无效'), 'error')
    expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('同步目标配置无效')
  })

  it('restores non-sensitive draft fields from sessionStorage without persisting secrets', async () => {
    const values = new Map<string, string>()
    const sessionStorage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
    }
    ;(dom.window as unknown as { sessionStorage: unknown }).sessionStorage = sessionStorage
    values.set(
      'learnloop:cloud-sync-draft-v1',
      JSON.stringify({
        githubOwner: 'draft-owner',
        githubRepo: 'draft-repo',
        githubBranch: 'draft-branch',
        githubPath: 'draft/progress.json',
        autoSyncOnSubmit: false,
      }),
    )
    const ctx = mountCard({
      syncCredentials: { githubToken: '', syncPassphrase: '' },
    })
    expect(dom.container.textContent).toContain('有未保存更改')
    expect(values.get('learnloop:cloud-sync-draft-v1')).toContain('draft-owner')

    const tokenInput = dom.container.querySelector('#gh-token') as unknown as {
      value: string
      dispatchEvent: (e: unknown) => void
    }
    tokenInput.value = 'github_pat_draft_secret'
    tokenInput.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    await flushMicrotasks()
    const persisted = JSON.stringify(Array.from(values.entries()))
    expect(persisted).not.toContain('github_pat_draft_secret')
    expect(persisted).toContain('draft-owner')

    const saveBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('保存配置'),
    )
    saveBtn!.click()
    await flushMicrotasks()
    expect(ctx.onUpdateSyncConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        githubOwner: 'draft-owner',
        githubRepo: 'draft-repo',
        githubBranch: 'draft-branch',
        githubPath: 'draft/progress.json',
      }),
      { githubToken: 'github_pat_draft_secret', syncPassphrase: '' },
    )
    expect(values.has('learnloop:cloud-sync-draft-v1')).toBe(false)
  })
  it('clears the unsaved indicator when edited credentials are reverted to saved values', async () => {
    mountCard({ syncCredentials: { githubToken: 'github_pat_saved', syncPassphrase: 'Saved#Passphrase1' } })
    const tokenInput = dom.container.querySelector('#gh-token') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    tokenInput.value = 'github_pat_changed'
    tokenInput.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('有未保存更改')
    tokenInput.value = 'github_pat_saved'
    tokenInput.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    await flushMicrotasks()
    expect(dom.container.textContent).not.toContain('有未保存更改')
  })

  it('rejects short, weak, and invisible passphrases before saving with explicit feedback', async () => {
    const ctx = mountCard()
    const input = dom.container.querySelector('#sync-passphrase') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    const saveBtn = () =>
      Array.from(dom.container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('保存配置'))!
    const setPassphrase = async (value: string) => {
      input.value = value
      input.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
    }

    await setPassphrase('short')
    saveBtn().click()
    await flushMicrotasks()
    expect(ctx.onNotify).toHaveBeenLastCalledWith(expect.stringContaining('至少需要 12 个字符'), 'error')
    expect(ctx.onUpdateSyncConfig).not.toHaveBeenCalled()

    await setPassphrase('Password#2026')
    saveBtn().click()
    await flushMicrotasks()
    expect(ctx.onNotify).toHaveBeenLastCalledWith(expect.stringContaining('弱口令'), 'error')
    expect(ctx.onUpdateSyncConfig).not.toHaveBeenCalled()

    await setPassphrase('StrongSync#2026\u200b!')
    saveBtn().click()
    await flushMicrotasks()
    expect(ctx.onNotify).toHaveBeenLastCalledWith(expect.stringContaining('不可见'), 'error')
    expect(ctx.onUpdateSyncConfig).not.toHaveBeenCalled()

    await setPassphrase('StrongSync#2026!')
    saveBtn().click()
    await flushMicrotasks()
    expect(ctx.onUpdateSyncConfig).toHaveBeenCalledWith(expect.objectContaining({ githubRepo: 'LearnLoop-PWA' }), {
      githubToken: '',
      syncPassphrase: 'StrongSync#2026!',
    })
  })

  it('keeps the rotation confirm disabled for weak/invisible passphrases and accepts a strong matching pair', async () => {
    const onRotatePassphrase = vi.fn(async () => ({
      rotatedAt: 1000,
      sha: 'a'.repeat(40),
      credentialsSaved: true,
    }))
    const ctx = mountCard({
      syncCredentials: { githubToken: 'github_pat_rotation', syncPassphrase: 'StrongSync#2026!' },
      onRotatePassphrase,
    })
    const rotateBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('轮换加密口令'),
    )!
    expect(rotateBtn.disabled).toBe(false)
    rotateBtn.click()
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('至少 12 位')

    const nextInput = dom.container.querySelector('#rotation-passphrase') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    const confirmInput = dom.container.querySelector('#rotation-confirm') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    const setInput = async (input: typeof nextInput, value: string) => {
      input.value = value
      input.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
    }
    const confirmBtn = () =>
      Array.from(dom.container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('确认轮换口令'))!

    await setInput(nextInput, 'Password#2026')
    await setInput(confirmInput, 'Password#2026')
    expect(confirmBtn().disabled).toBe(true)
    expect(dom.container.textContent).toContain('弱口令')

    await setInput(nextInput, 'StrongSync#2026\u200b!')
    await setInput(confirmInput, 'StrongSync#2026\u200b!')
    expect(confirmBtn().disabled).toBe(true)
    expect(dom.container.textContent).toContain('不可见')

    await setInput(nextInput, 'RotatedSync#2026!')
    await setInput(confirmInput, 'RotatedSync#2026!')
    expect(confirmBtn().disabled).toBe(false)
    confirmBtn().click()
    await flushMicrotasks()
    await flushMicrotasks()
    expect(onRotatePassphrase).toHaveBeenCalledWith('RotatedSync#2026!', expect.any(Function))
    expect(ctx.onNotify).toHaveBeenCalledWith(expect.stringContaining('新口令'), 'success')
  })

  it('keeps passphrase rotation available for a raw-padded legacy passphrase', async () => {
    const onRotatePassphrase = vi.fn(async () => ({
      rotatedAt: 1000,
      sha: 'c'.repeat(40),
      credentialsSaved: true,
    }))
    mountCard({
      syncCredentials: { githubToken: 'github_pat_rotation', syncPassphrase: ' abcdef ' },
      onRotatePassphrase,
    })
    const rotateBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('轮换加密口令'),
    )!
    expect(rotateBtn.disabled).toBe(false)
    rotateBtn.click()
    await flushMicrotasks()

    const nextInput = dom.container.querySelector('#rotation-passphrase') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    const confirmInput = dom.container.querySelector('#rotation-confirm') as unknown as {
      value: string
      dispatchEvent: (event: unknown) => void
    }
    for (const input of [nextInput, confirmInput]) {
      input.value = 'RotatedSync#2026!'
      input.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
    }
    const confirmBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('确认轮换口令'),
    )!
    expect(confirmBtn.disabled).toBe(false)
    confirmBtn.click()
    await flushMicrotasks()
    await flushMicrotasks()
    expect(onRotatePassphrase).toHaveBeenCalledWith('RotatedSync#2026!', expect.any(Function))
  })
})

describe('legacy sync passphrase compatibility', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('recognizes a raw-padded legacy passphrase and completes rotateSyncPassphrase', async () => {
    const legacyPassphrase = ' abcdef '
    const currentCredentials = { githubToken: 'github_pat_legacy', syncPassphrase: legacyPassphrase }
    const nextPassphrase = 'RotatedSync#2026!'

    expect(isLegacyCompatibleSyncPassphrase(legacyPassphrase)).toBe(true)
    expect(isLegacyCompatibleSyncPassphrase('        ')).toBe(false)
    expect(hasLegacyCompatibleSyncCredentials(currentCredentials)).toBe(true)
    expect(hasLegacyCompatibleSyncCredentials({ ...currentCredentials, syncPassphrase: '        ' })).toBe(false)

    const { rotateSyncPassphrase, clearGitHubSyncCache } =
      await vi.importActual<typeof import('../lib/githubSync')>('../lib/githubSync')
    clearGitHubSyncCache()
    const progress: SyncableProgress = { ...createEmptyProgress(), updatedAt: 4200 }
    const legacyEnvelope = await createRawKeyV1Envelope(progress, legacyPassphrase)
    const oldSha = 'a'.repeat(40)
    const newSha = 'b'.repeat(40)
    let uploadedRaw = ''

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/contents/') && method === 'GET') {
          return jsonResponse({
            sha: oldSha,
            encoding: 'base64',
            content: encodeUtf8Base64(JSON.stringify(legacyEnvelope)),
          })
        }
        if (url.includes('/contents/') && method === 'PUT') {
          const payload = JSON.parse(String(init?.body)) as { content: string; sha?: string }
          expect(payload.sha).toBe(oldSha)
          uploadedRaw = decodeUtf8Base64(payload.content)
          return jsonResponse({ content: { sha: newSha } })
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    try {
      const result = await rotateSyncPassphrase(DEFAULT_LOCAL_SETTINGS, currentCredentials, nextPassphrase, 5000)
      expect(result).toEqual({ rotatedAt: 5000, sha: newSha })
      const rotatedEnvelope = JSON.parse(uploadedRaw)
      await expect(decryptProgress(rotatedEnvelope, nextPassphrase)).resolves.toEqual(progress)
      await expect(decryptProgress(rotatedEnvelope, legacyPassphrase)).rejects.toThrow(/口令错误|损坏/)
    } finally {
      clearGitHubSyncCache()
    }
  })
})
