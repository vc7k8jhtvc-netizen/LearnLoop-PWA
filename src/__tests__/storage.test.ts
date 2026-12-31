import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  LEGACY_SETTINGS_LOCAL_KEY,
  PROGRESS_RESET_SIGNAL_KEY,
  SETTINGS_PREFS_LOCAL_KEY,
  THEME_LOCAL_KEY,
  acknowledgeCloudClearOperation,
  buildSyncTargetBinding,
  flushProgressMirrorSync,
  isSameSyncTarget,
  loadCloudClearOperations,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  normalizeThemeMode,
  resetProgressStorage,
  resetStorageStateForTests,
  sanitizeSettingsForStorage,
  saveCloudClearOperation,
  saveProgress,
  saveSettings,
  saveSettingsWithCredentials,
  saveSyncCredentials,
  subscribeProgressChanges,
} from '../lib/storage'
import {
  PENDING_CLOUD_CLEAR_KEY,
  PENDING_CLOUD_CLEAR_LOCAL_KEY,
  mergePendingCloudClear,
  sanitizePendingCloudClear,
} from '../lib/storageCloudClear'
import { exportRawStorageSnapshot, parseImportedBackupWithReport } from '../lib/storageRecovery'
import { loadSettingsWithHandlers } from '../lib/storageSettings'
import type { SyncableProgress } from '../types'

function createMockLocalStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
    _dump: () => Object.fromEntries(store.entries()),
  }
}

function createMockIndexedDb() {
  const store = new Map<string, unknown>()
  const storeNames = new Set<string>()

  const mockDb = {
    objectStoreNames: {
      contains: (name: string) => storeNames.has(name),
    },
    createObjectStore: (name: string) => {
      storeNames.add(name)
    },
    close: () => {},
    onclose: null as (() => void) | null,
    onversionchange: null as (() => void) | null,
    transaction: () => {
      const tx: {
        oncomplete: (() => void) | null
        onerror: (() => void) | null
        onabort: (() => void) | null
        error: null
        objectStore: () => {
          get: (key: string) => {
            result: unknown
            error: null
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          }
          put: (
            val: unknown,
            key: string,
          ) => {
            error: null
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          }
          delete: (key: string) => {
            error: null
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          }
        }
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: () => {
          let pendingOps = 0
          const finishOp = (cb: (() => void) | null) => {
            cb?.()
            pendingOps -= 1
            if (pendingOps === 0) {
              tx.oncomplete?.()
            }
          }
          return {
            get: (key: string) => {
              pendingOps += 1
              const req = {
                result: store.get(key),
                error: null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              }
              queueMicrotask(() => finishOp(req.onsuccess))
              return req
            },
            put: (val: unknown, key: string) => {
              pendingOps += 1
              store.set(key, val)
              const req = {
                error: null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              }
              queueMicrotask(() => finishOp(req.onsuccess))
              return req
            },
            delete: (key: string) => {
              pendingOps += 1
              store.delete(key)
              const req = {
                error: null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              }
              queueMicrotask(() => finishOp(req.onsuccess))
              return req
            },
          }
        },
      }
      return tx
    },
  }

  const idbFactory = {
    open: () => {
      const req = {
        result: mockDb,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      }
      queueMicrotask(() => {
        if (!storeNames.has('kv')) {
          req.onupgradeneeded?.()
        }
        req.onsuccess?.()
      })
      return req
    },
    _rawStore: store,
  }

  return idbFactory
}

describe('storage security and durability', () => {
  let mockLs: ReturnType<typeof createMockLocalStorage>

  beforeEach(() => {
    resetStorageStateForTests()
    mockLs = createMockLocalStorage()
    vi.stubGlobal('localStorage', mockLs)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetStorageStateForTests()
  })

  it('purges legacy learnloop:settings-v1 (and any leaked githubToken) while preserving theme', async () => {
    mockLs.setItem(
      LEGACY_SETTINGS_LOCAL_KEY,
      JSON.stringify({
        githubOwner: 'vc7k8jhtvc-netizen',
        githubRepo: 'LearnLoop-PWA',
        githubToken: 'github_pat_SHOULD_BE_DELETED',
        theme: 'dark',
      }),
    )

    const loaded = await loadSettings()

    expect(mockLs.getItem(LEGACY_SETTINGS_LOCAL_KEY)).toBeNull()
    expect(mockLs.getItem(THEME_LOCAL_KEY)).toBe('dark')
    expect(loaded.theme).toBe('dark')
    expect(JSON.stringify(loaded)).not.toContain('github_pat_')
  })

  it('never persists githubToken or syncPassphrase in sanitizeSettingsForStorage or localStorage', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const polluted = {
      ...DEFAULT_LOCAL_SETTINGS,
      theme: 'dark' as const,
      githubToken: 'github_pat_secret',
      syncPassphrase: 'my-secret-passphrase',
    }

    const clean = sanitizeSettingsForStorage(polluted)
    expect('githubToken' in clean).toBe(false)
    expect('syncPassphrase' in clean).toBe(false)

    await saveSettings(polluted)
    await saveSyncCredentials({
      githubToken: 'github_pat_secret',
      syncPassphrase: 'my-secret-passphrase',
    })

    const dump = JSON.stringify(mockLs._dump())
    expect(dump).not.toContain('github_pat_secret')
    expect(dump).not.toContain('my-secret-passphrase')
    expect(mockLs.getItem(LEGACY_SETTINGS_LOCAL_KEY)).toBeNull()
    expect(mockLs.getItem(THEME_LOCAL_KEY)).toBe('dark')

    // Simulate reload: reset in-memory DB handle and verify IDB retains credentials
    resetStorageStateForTests()
    const reloadedCreds = await loadSyncCredentials()
    expect(reloadedCreds).toEqual({
      githubToken: 'github_pat_secret',
      syncPassphrase: 'my-secret-passphrase',
    })

    await saveSyncCredentials({ githubToken: '', syncPassphrase: '' })
    const afterClear = await loadSyncCredentials()
    expect(afterClear).toEqual({ githubToken: '', syncPassphrase: '' })
  })

  it('migrates legacy githubToken from IndexedDB settings-v1 into sync-creds-v1 and scrubs settings-v1', async () => {
    const mockIdb = createMockIndexedDb()
    mockIdb._rawStore.set('settings-v1', {
      githubOwner: 'vc7k8jhtvc-netizen',
      githubRepo: 'LearnLoop-PWA',
      githubBranch: 'sync',
      githubPath: 'progress.json',
      githubToken: 'github_pat_legacy_idb',
      autoSyncOnSubmit: true,
      defaultMode: 'study',
      theme: 'dark',
    })
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const loadedSettings = await loadSettings()
    expect(loadedSettings.defaultMode).toBe('study')
    expect(loadedSettings.theme).toBe('dark')
    expect(JSON.stringify(mockIdb._rawStore.get('settings-v1'))).not.toContain('github_pat_legacy_idb')

    const migratedCreds = await loadSyncCredentials()
    expect(migratedCreds.githubToken).toBe('github_pat_legacy_idb')
  })

  it('never re-imports a legacy githubToken after migration even when scrubbing settings failed and credentials were cleared', async () => {
    const mockIdb = createMockIndexedDb()
    mockIdb._rawStore.set('settings-v1', {
      githubOwner: 'vc7k8jhtvc-netizen',
      githubRepo: 'LearnLoop-PWA',
      githubBranch: 'sync',
      githubPath: 'progress.json',
      githubToken: 'github_pat_legacy_retry',
      autoSyncOnSubmit: true,
      defaultMode: 'study',
      theme: 'dark',
    })
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    const observeRevision = vi.fn()
    const saveSyncCredentialsMock = vi.fn(async () => {})
    const failingScrub = vi.fn(async () => {
      throw new Error('settings scrub failed')
    })

    await loadSettingsWithHandlers({
      observeRevision,
      saveSyncCredentials: saveSyncCredentialsMock,
      enqueueSettingsScrub: failingScrub,
    })
    expect(saveSyncCredentialsMock).toHaveBeenCalledTimes(1)
    expect(saveSyncCredentialsMock).toHaveBeenCalledWith(
      expect.objectContaining({ githubToken: 'github_pat_legacy_retry' }),
    )
    expect(failingScrub).toHaveBeenCalledTimes(1)
    // Scrubbing failed, so the raw legacy document still carries the old token.
    expect(JSON.stringify(mockIdb._rawStore.get('settings-v1'))).toContain('github_pat_legacy_retry')

    // Simulate the user clearing the migrated credentials before a later launch retries the scrub.
    mockIdb._rawStore.delete('sync-creds-v1')
    const retrySaveSync = vi.fn(async () => {})
    const retryScrub = vi.fn(async () => {})
    await loadSettingsWithHandlers({
      observeRevision,
      saveSyncCredentials: retrySaveSync,
      enqueueSettingsScrub: retryScrub,
    })
    expect(retrySaveSync).not.toHaveBeenCalled()
    expect(retryScrub).toHaveBeenCalledTimes(1)
    expect(await loadSyncCredentials()).toEqual({ githubToken: '', syncPassphrase: '' })
  })

  it('persists a sync settings and credentials bundle through one IndexedDB transaction', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    await saveSettingsWithCredentials(
      {
        ...DEFAULT_LOCAL_SETTINGS,
        githubRepo: 'LearnLoop-Next',
        theme: 'dark',
      },
      {
        githubToken: 'github_pat_bundle',
        syncPassphrase: 'bundle-passphrase',
      },
    )

    expect(await loadSettings()).toMatchObject({
      githubRepo: 'LearnLoop-Next',
      theme: 'dark',
    })
    expect(await loadSyncCredentials()).toEqual({
      githubToken: 'github_pat_bundle',
      syncPassphrase: 'bundle-passphrase',
    })
    expect(mockLs.getItem(THEME_LOCAL_KEY)).toBe('dark')
    expect(JSON.stringify(mockLs._dump())).not.toContain('github_pat_bundle')
    expect(JSON.stringify(mockLs._dump())).not.toContain('bundle-passphrase')
  })

  it('broadcasts both settings and credentials keys after atomic bundle saves for sibling tabs', async () => {
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const received: Array<{ key: string; revision: number }> = []
    const sibling = new MockBroadcastChannel('learnloop-progress-sync')
    sibling.onmessage = (event) => {
      const msg = event.data as { type?: string; key?: string; revision?: number }
      if (msg.type === 'storage-updated' && msg.key && typeof msg.revision === 'number') {
        received.push({ key: msg.key, revision: msg.revision })
      }
    }
    try {
      await saveSettingsWithCredentials(
        { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'Repo-Broadcast' },
        { githubToken: 'github_pat_broadcast', syncPassphrase: 'broadcast-passphrase' },
      )
      expect(received.map((item) => item.key)).toEqual(['settings-v1', 'sync-creds-v1'])
      expect(received[0].revision).toBeGreaterThan(0)
      expect(received[1].revision).toBeGreaterThan(0)
    } finally {
      sibling.close()
    }
  })

  it('observes and broadcasts settings revisions when the bundle save falls back to localStorage', async () => {
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)
    const securityErr = Object.assign(new Error('Access denied'), { name: 'SecurityError' })
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = {
          result: null,
          error: securityErr,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        }
        queueMicrotask(() => req.onerror?.())
        return req
      },
    } as unknown as IDBFactory)
    mockLs.setItem(
      SETTINGS_PREFS_LOCAL_KEY,
      JSON.stringify({
        __v: 1,
        revision: 5,
        savedAt: 1000,
        data: { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'Repo-Mirror' },
      }),
    )
    await loadSettings()
    const received: Array<{ key: string; revision: number }> = []
    const sibling = new MockBroadcastChannel('learnloop-progress-sync')
    sibling.onmessage = (event) => {
      const msg = event.data as { type?: string; key?: string; revision?: number }
      if (msg.type === 'storage-updated' && msg.key && typeof msg.revision === 'number') {
        received.push({ key: msg.key, revision: msg.revision })
      }
    }
    try {
      await saveSettingsWithCredentials(
        { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'Repo-Fallback' },
        { githubToken: '', syncPassphrase: '' },
      )
      const written = JSON.parse(mockLs.getItem(SETTINGS_PREFS_LOCAL_KEY) ?? '{}') as {
        revision?: number
        data?: { githubRepo?: string }
      }
      expect(written.data?.githubRepo).toBe('Repo-Fallback')
      expect(written.revision).toBeGreaterThan(5)
      expect(received).toEqual([{ key: 'settings-v1', revision: written.revision }])
    } finally {
      sibling.close()
    }
  })

  it('serializes coalesced progress writes with monotonic revisions and reloads latest snapshot', async () => {
    const p1 = { ...createEmptyProgress(), updatedAt: 100 }
    const p2 = {
      ...createEmptyProgress(),
      updatedAt: 200,
      questionNotes: {
        '903662': { canonicalId: 903662, text: '最终版本笔记', updatedAt: 200 },
      },
    }

    const [r1, r2] = await Promise.all([saveProgress(p1), saveProgress(p2)])
    expect(r2.revision).toBeGreaterThanOrEqual(r1.revision)

    const reloaded = await loadProgress()
    expect(reloaded.updatedAt).toBe(200)
    expect(reloaded.questionNotes['903662']?.text).toBe('最终版本笔记')
  })

  it('throws when all storage backends fail instead of silently swallowing errors', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    })

    await expect(saveProgress(createEmptyProgress())).rejects.toThrow(/无法将学习数据保存/)
  })

  it('merges higher-revision note edits across localStorage and IndexedDB and excludes creds from recovery snapshot', async () => {
    const mockIdb = createMockIndexedDb()
    mockIdb._rawStore.set('progress-v1', {
      __v: 1,
      revision: 3,
      savedAt: 1000,
      data: {
        ...createEmptyProgress(),
        updatedAt: 1000,
        questionNotes: { '1': { canonicalId: 1, text: '旧标签页笔记', updatedAt: 1000 } },
      },
    })
    mockIdb._rawStore.set('sync-creds-v1', {
      __v: 1,
      revision: 4,
      savedAt: 1200,
      data: { githubToken: 'github_pat_NEVER_EXPORT', syncPassphrase: 'secret-passphrase' },
    })
    mockLs.setItem(
      'learnloop:progress-v1',
      JSON.stringify({
        __v: 1,
        revision: 8,
        savedAt: 2000,
        data: {
          ...createEmptyProgress(),
          updatedAt: 2000,
          questionNotes: { '1': { canonicalId: 1, text: '并发标签页最新笔记', updatedAt: 2000 } },
        },
      }),
    )
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const loaded = await loadProgress()
    expect(loaded.questionNotes['1']?.text).toBe('并发标签页最新笔记')

    const snapshot = await exportRawStorageSnapshot()
    expect(snapshot).toContain('并发标签页最新笔记')
    expect(snapshot).not.toContain('github_pat_NEVER_EXPORT')
    expect(snapshot).not.toContain('secret-passphrase')

    await resetProgressStorage()
    const afterReset = await loadProgress()
    expect(Object.keys(afterReset.questionNotes)).toHaveLength(0)
    // Credentials in sync-creds-v1 must remain untouched by progress reset
    const creds = await loadSyncCredentials()
    expect(creds.githubToken).toBe('github_pat_NEVER_EXPORT')
  })

  it('retains independently saved notes at the same revision through reload and the next IndexedDB write', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb)

    const indexed = createEmptyProgress()
    indexed.questionNotes['100'] = { canonicalId: 100, text: '另一标签页已持久化', updatedAt: 1000 }
    mockIdb._rawStore.set('progress-v1', { __v: 1, revision: 1, savedAt: 1000, data: indexed })

    const onExit = createEmptyProgress()
    onExit.updatedAt = 2000
    onExit.questionNotes['200'] = { canonicalId: 200, text: '退出时保留的笔记', updatedAt: 2000 }
    expect(flushProgressMirrorSync(onExit)).toBe(true)
    const mirror = JSON.parse(mockLs.getItem('learnloop:progress-v1')!)
    expect(mirror.revision).toBe(1)

    resetStorageStateForTests()
    const loaded = await loadProgress()
    expect(Object.keys(loaded.questionNotes)).toEqual(['100', '200'])

    const saved = await saveProgress({
      ...loaded,
      questionNotes: {
        ...loaded.questionNotes,
        '300': { canonicalId: 300, text: '重新打开后的笔记', updatedAt: 3000 },
      },
    })
    expect(saved.idbSaved).toBe(true)
    mockLs.removeItem('learnloop:progress-v1')
    expect(Object.keys((await loadProgress()).questionNotes)).toEqual(['100', '200', '300'])
  })

  it('rejects non-empty saveSyncCredentials without IndexedDB while allowing credential clear', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expect(
      saveSyncCredentials({
        githubToken: 'github_pat_no_idb',
        syncPassphrase: 'Password#2026',
      }),
    ).rejects.toThrow(/IndexedDB/)

    // Saving empty credentials must not fail when IndexedDB is unavailable
    await expect(saveSyncCredentials({ githubToken: '', syncPassphrase: '' })).resolves.toBeUndefined()
  })

  it('ignores self-originated BroadcastChannel messages while notifying on external tab updates', async () => {
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)

    const onExternal = vi.fn()
    const unsubscribe = subscribeProgressChanges(onExternal)
    try {
      await saveProgress({ ...createEmptyProgress(), updatedAt: 100 })
      expect(onExternal).not.toHaveBeenCalled()

      const externalTab = new MockBroadcastChannel('learnloop-progress-sync')
      externalTab.postMessage({
        type: 'progress-updated',
        revision: 99,
        senderId: 'other-tab-id',
      })
      externalTab.close()
      expect(onExternal).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('prevents an in-flight IndexedDB progress write from resurrecting cleared progress after resetProgressStorage', async () => {
    const mockIdb = createMockIndexedDb()
    let releasePut: (() => void) | null = null
    let putStartedResolve: (() => void) | null = null
    const putStarted = new Promise<void>((resolve) => {
      putStartedResolve = resolve
    })

    const origOpen = mockIdb.open.bind(mockIdb)
    let interceptedFirstPut = false
    mockIdb.open = () => {
      const openReq = origOpen()
      const origOnSuccessSetter = Object.getOwnPropertyDescriptor(openReq, 'onsuccess')
      const wrapDb = (db: typeof openReq.result) => {
        const origTx = db.transaction.bind(db)
        db.transaction = () => {
          const tx = origTx()
          const origObjectStore = tx.objectStore.bind(tx)
          tx.objectStore = () => {
            const os = origObjectStore()
            const origPut = os.put.bind(os)
            os.put = (val: unknown, key: string) => {
              if (!interceptedFirstPut && key === 'progress-v1') {
                interceptedFirstPut = true
                // IndexedDB serializes the write before a later transaction. Delay its callback.
                mockIdb._rawStore.set(key, val)
                const req = {
                  error: null,
                  onsuccess: null as (() => void) | null,
                  onerror: null as (() => void) | null,
                }
                releasePut = () => {
                  req.onsuccess?.()
                  tx.oncomplete?.()
                }
                putStartedResolve?.()
                return req
              }
              return origPut(val, key)
            }
            return os
          }
          return tx
        }
      }
      if (origOnSuccessSetter?.configurable !== false) {
        let handler: (() => void) | null = null
        Object.defineProperty(openReq, 'onsuccess', {
          get: () => handler,
          set: (fn: (() => void) | null) => {
            handler = () => {
              wrapDb(openReq.result)
              fn?.()
            }
          },
          configurable: true,
        })
      }
      return openReq
    }

    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const staleWrite = saveProgress({
      ...createEmptyProgress(),
      updatedAt: 500,
      questionNotes: { '1': { canonicalId: 1, text: '待清除笔记', updatedAt: 500 } },
    })

    await putStarted
    await resetProgressStorage()
    releasePut!()

    await expect(staleWrite).rejects.toThrow(/重置/)
    expect(mockLs.getItem('learnloop:progress-v1')).toBeNull()
    const reloaded = await loadProgress()
    expect(Object.keys(reloaded.questionNotes)).toHaveLength(0)
  })

  it('broadcasts progress-reset to sibling tabs and tolerates SecurityError IDB blocks on credential clear', async () => {
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)

    const receivedEvents: string[] = []
    const unsubscribe = subscribeProgressChanges((kind) => receivedEvents.push(kind))
    try {
      const sibling = new MockBroadcastChannel('learnloop-progress-sync')
      sibling.postMessage({ type: 'progress-reset', senderId: 'sibling-tab' })
      sibling.close()
      expect(receivedEvents).toEqual(['reset'])

      // Local resetProgressStorage must NOT trigger self listener
      await resetProgressStorage()
      expect(receivedEvents).toEqual(['reset'])
    } finally {
      unsubscribe()
    }

    // Simulate private-browsing SecurityError on indexedDB.open()
    resetStorageStateForTests()
    const securityErr = Object.assign(new Error('Access denied'), { name: 'SecurityError' })
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = {
          result: null,
          error: securityErr,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        }
        queueMicrotask(() => req.onerror?.())
        return req
      },
    } as unknown as IDBFactory)

    await expect(saveSyncCredentials({ githubToken: '', syncPassphrase: '' })).rejects.toThrow(/IndexedDB/)
    await expect(
      saveSyncCredentials({ githubToken: 'github_pat_blocked', syncPassphrase: 'Password#2026' }),
    ).rejects.toThrow(/IndexedDB/)
    await expect(
      saveSettingsWithCredentials(DEFAULT_LOCAL_SETTINGS, {
        githubToken: 'github_pat_bundle_blocked',
        syncPassphrase: 'Password#2026',
      }),
    ).rejects.toThrow(/当前浏览器 IndexedDB 不可用.*原有配置保持不变/)
  })

  it('persists non-secret LocalSettings to localStorage when IndexedDB is unavailable or throws SecurityError, never leaking secrets, and throws if both fail', async () => {
    const securityErr = Object.assign(new Error('Access denied'), { name: 'SecurityError' })
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = {
          result: null,
          error: securityErr,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        }
        queueMicrotask(() => req.onerror?.())
        return req
      },
    } as unknown as IDBFactory)

    const customSettings = {
      ...DEFAULT_LOCAL_SETTINGS,
      githubOwner: 'custom-owner',
      githubRepo: 'custom-repo',
      githubBranch: 'private-sync',
      githubPath: 'backup/data.json',
      autoSyncOnSubmit: false,
      defaultMode: 'study' as const,
      theme: 'dark' as const,
      githubToken: 'github_pat_MUST_NOT_LEAK',
      syncPassphrase: 'SecretPassMUST_NOT_LEAK',
    }

    await expect(saveSettings(customSettings)).resolves.toBeUndefined()

    const lsDump = JSON.stringify(mockLs._dump())
    expect(lsDump).not.toContain('github_pat_MUST_NOT_LEAK')
    expect(lsDump).not.toContain('SecretPassMUST_NOT_LEAK')
    expect(mockLs.getItem(SETTINGS_PREFS_LOCAL_KEY)).not.toBeNull()

    // Simulate reload with IDB still blocked: non-secret settings must persist accurately
    resetStorageStateForTests()
    const reloaded = await loadSettings()
    expect(reloaded).toEqual({
      githubOwner: 'custom-owner',
      githubRepo: 'custom-repo',
      githubBranch: 'private-sync',
      githubPath: 'backup/data.json',
      autoSyncOnSubmit: false,
      defaultMode: 'study',
      theme: 'dark',
    })

    // Also test indexedDB === undefined and normalizes passphrase trimming when IDB is available
    vi.stubGlobal('indexedDB', undefined)
    await expect(
      saveSyncCredentials({ githubToken: 'github_pat_no_idb', syncPassphrase: 'Password#2026' }),
    ).rejects.toThrow(/IndexedDB/)
    expect(JSON.stringify(mockLs._dump())).not.toContain('github_pat_no_idb')

    // If BOTH IDB and localStorage fail, saveSettings must reject instead of returning fake success
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    })
    await expect(saveSettings(DEFAULT_LOCAL_SETTINGS)).rejects.toThrow(/无法将学习数据保存/)

    // Normalizes whitespace on passphrase when saving to IndexedDB
    resetStorageStateForTests()
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    await saveSyncCredentials({
      githubToken: '  github_pat_clean  ',
      syncPassphrase: '  abcdefgh  ',
    })
    const creds = await loadSyncCredentials()
    expect(creds).toEqual({
      githubToken: 'github_pat_clean',
      // Older v1 ciphertexts can require the original, untrimmed passphrase.
      syncPassphrase: '  abcdefgh  ',
    })

    // Persists shuffleQuestions, shuffleOptions, autoAdvanceOnCorrect, and fontScale cleanly
    await saveSettings({
      ...DEFAULT_LOCAL_SETTINGS,
      shuffleQuestions: true,
      shuffleOptions: true,
      autoAdvanceOnCorrect: true,
      fontScale: 'xlarge',
    })
    resetStorageStateForTests()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    const prefsReloaded = await loadSettings()
    expect(prefsReloaded.shuffleQuestions).toBe(true)
    expect(prefsReloaded.shuffleOptions).toBe(true)
    expect(prefsReloaded.autoAdvanceOnCorrect).toBe(true)
    expect(prefsReloaded.fontScale).toBe('xlarge')
  })

  it('does not interpret localStorage quota purge of learnloop:progress-v1 as reset, and uses PROGRESS_RESET_SIGNAL_KEY for cross-tab resets', async () => {
    const storageListeners = new Set<(e: StorageEvent) => void>()
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (e: StorageEvent) => void) => {
        if (type === 'storage') storageListeners.add(fn)
      },
      removeEventListener: (type: string, fn: (e: StorageEvent) => void) => {
        if (type === 'storage') storageListeners.delete(fn)
      },
    })

    const received: string[] = []
    const unsubscribe = subscribeProgressChanges((kind) => received.push(kind))
    try {
      // Simulate sibling tab removing learnloop:progress-v1 due to localStorage quota overflow
      for (const fn of storageListeners) {
        fn({ key: 'learnloop:progress-v1', newValue: null } as unknown as StorageEvent)
      }
      expect(received).toEqual(['update'])

      // Explicit resetProgressStorage writes the dedicated reset signal key
      await resetProgressStorage()
      const signalVal = mockLs.getItem(PROGRESS_RESET_SIGNAL_KEY)
      expect(signalVal).toBeTruthy()

      // Simulate a later reset from a sibling tab.
      const peerSignal = 'r1:9999999999999999:peer'
      for (const fn of storageListeners) {
        fn({ key: PROGRESS_RESET_SIGNAL_KEY, newValue: peerSignal } as unknown as StorageEvent)
        fn({ key: PROGRESS_RESET_SIGNAL_KEY, newValue: peerSignal } as unknown as StorageEvent)
      }
      expect(received).toEqual(['update', 'reset'])
    } finally {
      unsubscribe()
    }
  })

  it('performs transactional read-merge-write in IDB when another tab already wrote a higher or equal revision (P0-1)', async () => {
    const mockIdb = createMockIndexedDb()
    // Simulate another tab having written revision 10 with note 200
    mockIdb._rawStore.set('progress-v1', {
      __v: 1,
      revision: 10,
      savedAt: 5000,
      data: {
        ...createEmptyProgress(),
        updatedAt: 5000,
        questionNotes: {
          '200': { canonicalId: 200, text: '其他标签页并发笔记', updatedAt: 5000 },
        },
      },
    })
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    // Current tab has localRev = 1 (< 10) and writes note 100
    const res = await saveProgress({
      ...createEmptyProgress(),
      updatedAt: 5100,
      questionNotes: {
        '100': { canonicalId: 100, text: '当前标签页笔记', updatedAt: 5100 },
      },
    })

    expect(res.revision).toBe(11)
    const reloaded = await loadProgress()
    expect(reloaded.questionNotes['100']?.text).toBe('当前标签页笔记')
    expect(reloaded.questionNotes['200']?.text).toBe('其他标签页并发笔记')
  })

  it('commits the reset generation before signaling siblings and rethrows non-unavailable IndexedDB errors', async () => {
    const events: string[] = []
    const mockIdb = createMockIndexedDb()
    const origOpen = mockIdb.open.bind(mockIdb)
    mockIdb.open = () => {
      const req = origOpen()
      let handler: (() => void) | null = null
      Object.defineProperty(req, 'onsuccess', {
        get: () => handler,
        set: (fn: (() => void) | null) => {
          handler = () => {
            const db = req.result
            const origTx = db.transaction.bind(db)
            db.transaction = () => {
              const tx = origTx()
              const origStore = tx.objectStore.bind(tx)
              tx.objectStore = () => {
                const os = origStore()
                const origPut = os.put.bind(os)
                os.put = (value: unknown, key: string) => {
                  events.push(`idb:put:${key}`)
                  return origPut(value, key)
                }
                return os
              }
              return tx
            }
            fn?.()
          }
        },
        configurable: true,
      })
      return req
    }
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const trackedLs = {
      ...mockLs,
      setItem: (k: string, v: string) => {
        events.push(`ls:set:${k}`)
        mockLs.setItem(k, v)
      },
      removeItem: (k: string) => {
        events.push(`ls:remove:${k}`)
        mockLs.removeItem(k)
      },
    }
    vi.stubGlobal('localStorage', trackedLs)

    class TrackingBroadcastChannel {
      name: string
      constructor(name: string) {
        this.name = name
      }
      postMessage(data: { type?: string }) {
        events.push(`bc:${data.type}`)
      }
      close() {}
    }
    vi.stubGlobal('BroadcastChannel', TrackingBroadcastChannel)

    await resetProgressStorage()
    expect(events).toEqual([
      'idb:put:progress-v1',
      `ls:set:${PROGRESS_RESET_SIGNAL_KEY}`,
      'ls:remove:learnloop:progress-v1',
      'ls:remove:learnloop:progress-drop-quarantine-v1',
      'bc:progress-reset',
    ])

    // Non-unavailable IDB errors must propagate upward.
    resetStorageStateForTests()
    const ioErr = new Error('Disk I/O failure')
    vi.stubGlobal('indexedDB', {
      open: () => {
        const db = {
          objectStoreNames: { contains: () => true },
          close: () => {},
          onclose: null,
          onversionchange: null,
          transaction: () => {
            const tx: {
              oncomplete: (() => void) | null
              onerror: (() => void) | null
              onabort: (() => void) | null
              error: Error | null
              objectStore: () => { put: () => unknown }
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: ioErr,
              objectStore: () => ({
                put: () => {
                  queueMicrotask(() => tx.onerror?.())
                  return {}
                },
              }),
            }
            return tx
          },
        }
        const req = {
          result: db,
          error: null,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
    } as unknown as IDBFactory)

    await expect(resetProgressStorage()).rejects.toThrow('Disk I/O failure')
  })

  it('picks newer localStorage settings over stale legacy IDB settings before scrubbing secrets (P1-03)', async () => {
    const mockIdb = createMockIndexedDb()
    // Stale unwrapped IDB settings (revision 0) with legacy token and old theme 'dark'
    mockIdb._rawStore.set('settings-v1', {
      ...DEFAULT_LOCAL_SETTINGS,
      githubToken: 'github_pat_stale_legacy',
      theme: 'dark',
      defaultMode: 'exam',
    })
    // Newer localStorage mirror (revision 5) with theme 'light' and defaultMode 'study'
    mockLs.setItem(
      SETTINGS_PREFS_LOCAL_KEY,
      JSON.stringify({
        __v: 1,
        revision: 5,
        savedAt: 9999,
        data: {
          ...DEFAULT_LOCAL_SETTINGS,
          theme: 'light',
          defaultMode: 'study',
        },
      }),
    )
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const loaded = await loadSettings()
    expect(loaded.theme).toBe('light')
    expect(loaded.defaultMode).toBe('study')
    // Legacy token was migrated & scrubbed from IDB without clobbering the newer settings
    const idbAfter = mockIdb._rawStore.get('settings-v1') as {
      revision: number
      data: { theme: string; defaultMode: string }
    }
    expect(JSON.stringify(idbAfter)).not.toContain('github_pat_stale_legacy')
    expect(idbAfter.data.theme).toBe('light')
    expect(idbAfter.data.defaultMode).toBe('study')
    expect(idbAfter.revision).toBeGreaterThan(5)
  })

  it('safely serializes BigInt and circular references in exportRawStorageSnapshot (P2-5)', async () => {
    const mockIdb = createMockIndexedDb()
    const circular: Record<string, unknown> = { big: BigInt(1234567890123456789n) }
    circular.self = circular
    mockIdb._rawStore.set('progress-v1', circular)
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const json = await exportRawStorageSnapshot()
    const parsed = JSON.parse(json) as { idbProgress: { big: string; self: string } }
    expect(parsed.idbProgress.big).toBe('1234567890123456789')
    expect(parsed.idbProgress.self).toBe('[Circular]')
  })

  it('merges external tab IDB writes when tab received BroadcastChannel revision notice before reloading snapshot (Issue #11 P1-1)', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      constructor(name: string) {
        this.name = name
      }
      postMessage() {}
      close() {}
    }
    const channels: MockBroadcastChannel[] = []
    class TrackingBc extends MockBroadcastChannel {
      constructor(name: string) {
        super(name)
        channels.push(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', TrackingBc)

    // Tab B starts on an empty store (loadProgress -> appliedProgressRevision = 0)
    await loadProgress()
    const unsub = subscribeProgressChanges(() => {
      // Simulate Tab B receiving notification BEFORE async loadProgress() finishes
    })
    try {
      // Tab A writes revision 1 with Note 1 directly into shared IDB and broadcasts revision 1
      mockIdb._rawStore.set('progress-v1', {
        __v: 1,
        revision: 1,
        savedAt: 1000,
        data: {
          ...createEmptyProgress(),
          updatedAt: 1000,
          questionNotes: {
            '101': { canonicalId: 101, text: '标签页A笔记1', updatedAt: 1000 },
          },
        },
      })
      for (const ch of channels) {
        ch.onmessage?.({
          data: { type: 'progress-updated', revision: 1, senderId: 'tab-a' },
        } as MessageEvent)
      }

      // Tab B saves Note 2 (then Note 3 before adopting) using only its stale in-memory state
      const res2 = await saveProgress({
        ...createEmptyProgress(),
        updatedAt: 1100,
        questionNotes: {
          '202': { canonicalId: 202, text: '标签页B笔记2', updatedAt: 1100 },
        },
      })
      expect(res2.mergedExternal).toBe(true)
      expect(res2.revision).toBe(2)

      const res3 = await saveProgress({
        ...createEmptyProgress(),
        updatedAt: 1200,
        questionNotes: {
          '202': { canonicalId: 202, text: '标签页B笔记2', updatedAt: 1100 },
          '303': { canonicalId: 303, text: '标签页B笔记3', updatedAt: 1200 },
        },
      })
      expect(res3.mergedExternal).toBe(true)
      expect(res3.revision).toBe(3)

      const finalLoaded = await loadProgress()
      expect(finalLoaded.questionNotes['101']?.text).toBe('标签页A笔记1')
      expect(finalLoaded.questionNotes['202']?.text).toBe('标签页B笔记2')
      expect(finalLoaded.questionNotes['303']?.text).toBe('标签页B笔记3')
    } finally {
      unsub()
    }
  })

  it('exports recovery snapshot, resets, and directly imports notes/drafts/history via parseImportedBackupWithReport (Issue #11 P1-2)', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const original = {
      ...createEmptyProgress(),
      updatedAt: 5000,
      activeRuns: {
        active_1: {
          id: 'active_1',
          subjectCode: 'fire_technical',
          title: '2026年真题',
          subtitle: '技术实务',
          scopeKind: 'annual' as const,
          mode: 'exam' as const,
          questionIds: [903662],
          currentIndex: 0,
          drafts: {
            903662: {
              selected: ['A'],
              excluded: [],
              note: '草稿恢复笔记',
              noteUpdatedAt: 4900,
              updatedAt: 4950,
            },
          },
          createdAt: 4800,
          updatedAt: 4950,
        },
      },
      questionNotes: {
        '903662': { canonicalId: 903662, text: '恢复核心笔记', updatedAt: 4900 },
      },
      starredQuestions: {
        '903662': { canonicalId: 903662, starred: true, updatedAt: 4920 },
      },
      promptTemplate: { text: '自定义模板', updatedAt: 4850 },
    }

    await saveProgress(original)
    const exportedRaw = await exportRawStorageSnapshot()
    const exportedJson = JSON.parse(exportedRaw) as { format?: string }
    expect(exportedJson.format).toBe('learnloop-recovery-snapshot')

    await resetProgressStorage()
    const afterReset = await loadProgress()
    expect(Object.keys(afterReset.questionNotes)).toHaveLength(0)

    const report = parseImportedBackupWithReport(exportedJson)
    expect(report.progress.questionNotes['903662']?.text).toBe('恢复核心笔记')
    expect(report.progress.activeRuns.active_1?.drafts[903662]?.note).toBe('草稿恢复笔记')
    expect(report.progress.starredQuestions?.['903662']?.starred).toBe(true)
    expect(report.progress.promptTemplate?.text).toBe('自定义模板')

    // Preserves anomaly quarantine report inside idbProgress.data and falls back to localProgress if idbProgress is corrupt
    const reportWithCorruptNote = parseImportedBackupWithReport({
      format: 'learnloop-recovery-snapshot',
      idbProgress: {
        __v: 1,
        revision: 2,
        savedAt: 2000,
        data: {
          schemaVersion: 1,
          updatedAt: 2000,
          activeRuns: {},
          settledRuns: {},
          deletedRunIds: {},
          questionNotes: {
            '903662': { canonicalId: 903662, text: '有效笔记', updatedAt: 2000 },
            bad: { canonicalId: -1, text: 123, updatedAt: 'bad' },
          },
        },
      },
      localProgress: null,
    })
    expect(reportWithCorruptNote.droppedNotes).toBe(1)
    expect(reportWithCorruptNote.progress.questionNotes['903662']?.text).toBe('有效笔记')

    const fallbackReport = parseImportedBackupWithReport({
      format: 'learnloop-recovery-snapshot',
      idbProgress: { invalid: true },
      localProgress: {
        __v: 1,
        revision: 1,
        savedAt: 1000,
        data: {
          schemaVersion: 1,
          updatedAt: 1000,
          activeRuns: {},
          settledRuns: {},
          deletedRunIds: {},
          questionNotes: {
            '1': { canonicalId: 1, text: '镜像兜底笔记', updatedAt: 1000 },
          },
        },
      },
    })
    expect(fallbackReport.progress.questionNotes['1']?.text).toBe('镜像兜底笔记')

    expect(() =>
      parseImportedBackupWithReport({
        format: 'learnloop-recovery-snapshot',
        idbProgress: null,
        localProgress: null,
      }),
    ).toThrow(/不包含可导入/)
  })

  it('reads legacy v1 PendingCloudClear intents across IDB/localStorage and merges/sanitizes them', async () => {
    const localStorageMock = createMockLocalStorage()
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('localStorage', localStorageMock)
    vi.stubGlobal('indexedDB', mockIdb)

    const targetA = buildSyncTargetBinding({
      githubOwner: ' owner ',
      githubRepo: ' repo ',
      githubBranch: ' sync ',
      githubPath: '/folder/progress.json/',
    })
    expect(targetA).toEqual({
      owner: 'owner',
      repo: 'repo',
      branch: 'sync',
      path: 'folder/progress.json',
    })
    expect(
      buildSyncTargetBinding({
        githubOwner: 'owner',
        githubRepo: 'repo',
        githubBranch: 'sync',
        githubPath: '../secret.json',
      }),
    ).toBeNull()

    const intentA = {
      target: targetA!,
      includeNotes: true,
      includeStarred: false,
      requestedAt: 10_000,
    }
    mockIdb._rawStore.set(PENDING_CLOUD_CLEAR_KEY, { __v: 1, revision: 1, savedAt: 10_000, data: intentA })
    expect(await loadCloudClearOperations()).toEqual([intentA])

    // Falls back to localStorage mirror when IndexedDB becomes unavailable
    localStorageMock.setItem(
      PENDING_CLOUD_CLEAR_LOCAL_KEY,
      JSON.stringify({ __v: 1, revision: 2, savedAt: 10_000, data: intentA }),
    )
    vi.stubGlobal('indexedDB', undefined)
    expect(await loadCloudClearOperations()).toEqual([intentA])

    // Picks newer revision across IDB and localStorage
    vi.stubGlobal('indexedDB', mockIdb)
    localStorageMock.setItem(
      PENDING_CLOUD_CLEAR_LOCAL_KEY,
      JSON.stringify({
        __v: 1,
        revision: 99,
        savedAt: 20_000,
        data: {
          target: targetA!,
          includeNotes: true,
          includeStarred: true,
          requestedAt: 20_000,
        },
      }),
    )
    const newer = await loadCloudClearOperations()
    expect(newer).toHaveLength(1)
    expect(newer[0]?.includeStarred).toBe(true)
    expect(newer[0]?.requestedAt).toBe(20_000)

    // Merging same target accumulates flags; different target replaces
    const mergedSame = mergePendingCloudClear(intentA, {
      target: targetA!,
      includeNotes: false,
      includeStarred: true,
      requestedAt: 15_000,
    })
    expect(mergedSame).toEqual({
      target: targetA!,
      includeNotes: true,
      includeStarred: true,
      requestedAt: 15_000,
      notesRequestedAt: intentA.requestedAt,
    })
    const targetB = buildSyncTargetBinding({
      githubOwner: 'owner',
      githubRepo: 'other',
      githubBranch: 'sync',
      githubPath: 'progress.json',
    })!
    expect(isSameSyncTarget(targetA!, targetB)).toBe(false)
    expect(
      mergePendingCloudClear(intentA, {
        target: targetB,
        includeNotes: false,
        includeStarred: false,
        requestedAt: 30_000,
      }).includeNotes,
    ).toBe(false)

    // Invalid payloads are rejected safely
    expect(sanitizePendingCloudClear({ target: { owner: 'a' } })).toBeNull()
  })

  it('does not let a delayed older IndexedDB write overwrite a newer pagehide localStorage mirror', async () => {
    const localStorageMock = createMockLocalStorage()
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('localStorage', localStorageMock)
    vi.stubGlobal('indexedDB', mockIdb)

    const first = createEmptyProgress()
    first.questionNotes['1'] = { canonicalId: 1, text: '旧版本', updatedAt: 1000 }
    await saveProgress(first)

    const pagehideProgress = createEmptyProgress()
    pagehideProgress.questionNotes['1'] = {
      canonicalId: 1,
      text: 'pagehide 刚刷入的最新编辑',
      updatedAt: 2000,
    }
    localStorageMock.setItem(
      'learnloop:progress-v1',
      JSON.stringify({ __v: 1, revision: 50, savedAt: 2000, data: pagehideProgress }),
    )

    await saveProgress(first)
    const mirrored = JSON.parse(localStorageMock.getItem('learnloop:progress-v1')!) as {
      revision: number
      data: SyncableProgress
    }
    expect(mirrored.revision).toBe(51)
    expect(mirrored.data.questionNotes['1']?.text).toBe('pagehide 刚刷入的最新编辑')
  })

  it('merges previously unread IndexedDB records on the first write after fallback recovers', async () => {
    const idb = createMockIndexedDb()
    const idbOnly = createEmptyProgress()
    idbOnly.questionNotes['1'] = { canonicalId: 1, text: 'idb note', updatedAt: 100 }
    idb._rawStore.set('progress-v1', { __v: 1, revision: 2, savedAt: 100, data: idbOnly })
    mockLs.setItem(
      'learnloop:progress-v1',
      JSON.stringify({ __v: 1, revision: 1, savedAt: 90, data: createEmptyProgress() }),
    )

    vi.stubGlobal('indexedDB', undefined)
    const local = await loadProgress()
    local.questionNotes['2'] = { canonicalId: 2, text: 'fallback note', updatedAt: 200 }
    expect(await saveProgress(local)).toMatchObject({ idbSaved: false, localSaved: true, revision: 2 })

    vi.stubGlobal('indexedDB', idb)
    const restored = await saveProgress(local)
    expect(restored.idbSaved).toBe(true)
    expect(restored.data?.questionNotes).toEqual({ ...idbOnly.questionNotes, ...local.questionNotes })
  })

  it('still settles IndexedDB saves when the localStorage getter throws', async () => {
    vi.stubGlobal('indexedDB', createMockIndexedDb())
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new DOMException('storage blocked', 'SecurityError')
      },
    })
    try {
      await expect(saveProgress(createEmptyProgress())).resolves.toMatchObject({ idbSaved: true, localSaved: false })
      await expect(loadSettings()).resolves.toMatchObject({ theme: 'system' })
    } finally {
      Object.defineProperty(globalThis, 'localStorage', descriptor)
    }
  })

  it('recovers independent notes from both valid slots with different revisions', () => {
    const idb = createEmptyProgress()
    const mirror = createEmptyProgress()
    idb.questionNotes['1'] = { canonicalId: 1, text: 'idb note', updatedAt: 100 }
    mirror.questionNotes['2'] = { canonicalId: 2, text: 'mirror note', updatedAt: 200 }
    const { progress } = parseImportedBackupWithReport({
      format: 'learnloop-recovery-snapshot',
      idbProgress: { __v: 1, revision: 1, savedAt: 100, data: idb },
      localProgress: { __v: 1, revision: 2, savedAt: 200, data: mirror },
    })
    expect(progress.questionNotes).toEqual({ ...idb.questionNotes, ...mirror.questionNotes })
  })

  it('uses the reset generation in IndexedDB before the sibling tab receives a reset signal', async () => {
    const idb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', idb)
    const stale = createEmptyProgress()
    stale.questionNotes['1'] = { canonicalId: 1, text: 'old note', updatedAt: 100 }
    await saveProgress(stale)
    const checkpoint = {
      __v: 1,
      revision: 0,
      savedAt: 120,
      data: createEmptyProgress(),
      resetGeneration: 'r1:0000000000000120:peer',
    }
    idb._rawStore.set('progress-v1', checkpoint)

    await expect(saveProgress(stale)).rejects.toThrow(/重置/)
    expect(idb._rawStore.get('progress-v1')).toEqual(checkpoint)
    expect((await loadProgress()).questionNotes).toEqual({})
  })

  it('acknowledges only the consumed clear and retains other requests and targets', async () => {
    vi.stubGlobal('indexedDB', createMockIndexedDb())
    const target = buildSyncTargetBinding(DEFAULT_LOCAL_SETTINGS)!
    const first = { target, operationId: 'clear-1', requestedAt: 100, includeNotes: true, includeStarred: true }
    const second = { target, operationId: 'clear-2', requestedAt: 200, includeNotes: false, includeStarred: false }
    const other = { ...second, target: { ...target, repo: 'other' }, operationId: 'clear-3' }
    for (const intent of [first, second, other]) await saveCloudClearOperation(intent)
    await acknowledgeCloudClearOperation(first)
    expect(await loadCloudClearOperations()).toEqual([second, other])
    vi.stubGlobal('indexedDB', undefined)
    expect(await loadCloudClearOperations()).toEqual([second, other])
  })

  it('does not loop when localStorage is restricted but IndexedDB already acknowledged the clear', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    const target = buildSyncTargetBinding(DEFAULT_LOCAL_SETTINGS)!
    const intent = {
      target,
      operationId: 'clear-abc123',
      requestedAt: 300,
      includeNotes: true,
      includeStarred: true,
    }
    await saveCloudClearOperation(intent)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('storage blocked', 'SecurityError')
      },
      setItem: () => {
        throw new DOMException('storage blocked', 'SecurityError')
      },
      removeItem: () => {
        throw new DOMException('storage blocked', 'SecurityError')
      },
      key: () => null,
      length: 0,
    } as unknown as Storage)
    await expect(acknowledgeCloudClearOperation(intent)).resolves.toBeUndefined()
    expect(await loadCloudClearOperations()).toEqual([])
  })

  it('throws recovery export instead of creating an empty backup when IDB is unreadable and no mirror exists', async () => {
    const localStorageMock = createMockLocalStorage()
    vi.stubGlobal('localStorage', localStorageMock)
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request = {
          result: undefined,
          error: new Error('IDB read denied'),
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        }
        queueMicrotask(() => request.onerror?.())
        return request
      },
    })

    await expect(exportRawStorageSnapshot()).rejects.toThrow(/没有有效的本地镜像可备份/)
  })

  it('rejects unsafe owner, repo, and branch coordinates when binding cloud-clear targets', () => {
    expect(buildSyncTargetBinding({ ...DEFAULT_LOCAL_SETTINGS, githubOwner: '../owner' })).toBeNull()
    expect(buildSyncTargetBinding({ ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'repo/../other' })).toBeNull()
    expect(buildSyncTargetBinding({ ...DEFAULT_LOCAL_SETTINGS, githubBranch: 'sync//main' })).toBeNull()
  })

  it('does not advance applied IDB revision from a localStorage-only pagehide flush', async () => {
    const localStorageMock = createMockLocalStorage()
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('localStorage', localStorageMock)
    vi.stubGlobal('indexedDB', mockIdb)

    class MockBroadcastChannel {
      onmessage: ((event: MessageEvent) => void) | null = null
      postMessage() {}
      close() {}
    }
    const channels: MockBroadcastChannel[] = []
    class TrackingBc extends MockBroadcastChannel {
      constructor() {
        super()
        channels.push(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', TrackingBc)

    await loadProgress()
    const unsub = subscribeProgressChanges(() => {})
    try {
      const external = createEmptyProgress()
      external.updatedAt = 10_000
      external.questionNotes['101'] = {
        canonicalId: 101,
        text: '另一标签页已写入 IDB',
        updatedAt: 10_000,
      }
      mockIdb._rawStore.set('progress-v1', {
        __v: 1,
        revision: 10,
        savedAt: 10_000,
        data: external,
      })
      localStorageMock.setItem(
        'learnloop:progress-v1',
        JSON.stringify({
          __v: 1,
          revision: 2,
          savedAt: 2000,
          data: createEmptyProgress(),
        }),
      )
      for (const ch of channels) {
        ch.onmessage?.({
          data: { type: 'progress-updated', revision: 10, senderId: 'tab-a' },
        } as MessageEvent)
      }

      const local = createEmptyProgress()
      local.updatedAt = 11_000
      local.questionNotes['202'] = {
        canonicalId: 202,
        text: '当前页 pagehide 编辑',
        updatedAt: 11_000,
      }
      expect(flushProgressMirrorSync(local)).toBe(true)

      const saved = await saveProgress(local)
      expect(saved.mergedExternal).toBe(true)
      expect(saved.data?.questionNotes['101']?.text).toBe('另一标签页已写入 IDB')
      expect(saved.data?.questionNotes['202']?.text).toBe('当前页 pagehide 编辑')
    } finally {
      unsub()
    }
  })

  it('does not poison lastKnownMirror when another tab writes localStorage concurrently during saveProgress', async () => {
    const mockIdb = createMockIndexedDb()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    vi.stubGlobal('navigator', { storage: undefined })

    const tabA = createEmptyProgress()
    tabA.updatedAt = 1000
    tabA.questionNotes['101'] = { canonicalId: 101, text: 'TabA笔记', updatedAt: 1000 }

    const tabB = createEmptyProgress()
    tabB.updatedAt = 1500
    tabB.questionNotes['202'] = { canonicalId: 202, text: '并发TabB笔记', updatedAt: 1500 }

    const origSetItem = mockLs.setItem.bind(mockLs)
    let injectedTabB = false
    mockLs.setItem = (key: string, value: string) => {
      origSetItem(key, value)
      if (!injectedTabB && key === 'learnloop:progress-v1') {
        injectedTabB = true
        const parsedEnv = JSON.parse(value) as Record<string, unknown>
        origSetItem(key, JSON.stringify({ ...parsedEnv, revision: 9, data: tabB }))
      }
    }

    await saveProgress(tabA)
    expect(injectedTabB).toBe(true)

    const tabC = {
      ...tabA,
      updatedAt: 2000,
      questionNotes: {
        ...tabA.questionNotes,
        '303': { canonicalId: 303, text: 'TabC后续笔记', updatedAt: 2000 },
      },
    }

    const res = await saveProgress(tabC)
    expect(res.mergedExternal).toBe(true)
    expect(res.data?.questionNotes['101']?.text).toBe('TabA笔记')
    expect(res.data?.questionNotes['202']?.text).toBe('并发TabB笔记')
    expect(res.data?.questionNotes['303']?.text).toBe('TabC后续笔记')
  })
})

describe('theme mode normalization and theme-init.js bootstrap', () => {
  afterEach(() => {
    resetStorageStateForTests()
    vi.unstubAllGlobals()
  })

  it('normalizes valid theme modes including system and defaults unknown values to system', () => {
    expect(normalizeThemeMode('light')).toBe('light')
    expect(normalizeThemeMode('dark')).toBe('dark')
    expect(normalizeThemeMode('system')).toBe('system')
    expect(normalizeThemeMode(undefined)).toBe('system')
    expect(normalizeThemeMode('auto')).toBe('system')
  })

  it('preserves theme: system across sanitize, saveSettings, loadSettings, and legacy migration', async () => {
    const mockIdb = createMockIndexedDb()
    const localStorageMock = createMockLocalStorage()
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage)
    resetStorageStateForTests()

    const sanitized = sanitizeSettingsForStorage({ ...DEFAULT_LOCAL_SETTINGS, theme: 'system' })
    expect(sanitized.theme).toBe('system')

    await saveSettings({ ...DEFAULT_LOCAL_SETTINGS, theme: 'system' })
    expect(localStorageMock.getItem(THEME_LOCAL_KEY)).toBe('system')

    const loaded = await loadSettings()
    expect(loaded.theme).toBe('system')

    // Legacy localStorage migration keeps 'system'
    const mockIdb2 = createMockIndexedDb()
    const localStorageMock2 = createMockLocalStorage()
    localStorageMock2.setItem(LEGACY_SETTINGS_LOCAL_KEY, JSON.stringify({ theme: 'system' }))
    vi.stubGlobal('indexedDB', mockIdb2 as unknown as IDBFactory)
    vi.stubGlobal('localStorage', localStorageMock2 as unknown as Storage)
    resetStorageStateForTests()

    const migrated = await loadSettings()
    expect(migrated.theme).toBe('system')
    expect(localStorageMock2.getItem(THEME_LOCAL_KEY)).toBe('system')
    expect(localStorageMock2.getItem(LEGACY_SETTINGS_LOCAL_KEY)).toBeNull()
  })

  it('does not let sanitize default theme overwrite migrated legacy theme when stored settings omit theme', async () => {
    const { theme: _legacyTheme, ...withoutTheme } = DEFAULT_LOCAL_SETTINGS
    const legacySettings = { ...withoutTheme, defaultMode: 'study' as const }

    const loadCase = async (
      setup: (mockIdb: ReturnType<typeof createMockIndexedDb>, ls: ReturnType<typeof createMockLocalStorage>) => void,
    ) => {
      const mockIdb = createMockIndexedDb()
      const localStorageMock = createMockLocalStorage()
      setup(mockIdb, localStorageMock)
      vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)
      vi.stubGlobal('localStorage', localStorageMock as unknown as Storage)
      resetStorageStateForTests()
      return loadSettings()
    }

    const migrated = await loadCase((mockIdb, ls) => {
      mockIdb._rawStore.set('settings-v1', legacySettings)
      ls.setItem(THEME_LOCAL_KEY, 'dark')
    })
    expect(migrated.theme).toBe('dark')
    expect(migrated.defaultMode).toBe('study')

    // Explicit stored theme still wins over the lightweight hint.
    const explicit = await loadCase((mockIdb, ls) => {
      mockIdb._rawStore.set('settings-v1', { ...legacySettings, theme: 'light' })
      ls.setItem(THEME_LOCAL_KEY, 'dark')
    })
    expect(explicit.theme).toBe('light')

    // localStorage preferences without a theme also inherit the migrated hint.
    const localFallback = await loadCase((_mockIdb, ls) => {
      ls.setItem(THEME_LOCAL_KEY, 'dark')
      ls.setItem(SETTINGS_PREFS_LOCAL_KEY, JSON.stringify({ __v: 1, revision: 3, savedAt: 1000, data: legacySettings }))
    })
    expect(localFallback.theme).toBe('dark')
  })

  it('theme-init.js resolves system theme and syncs all theme-color meta tags plus apple status bar', () => {
    const scriptPath = path.resolve(process.cwd(), 'public/theme-init.js')
    const scriptCode = fs.readFileSync(scriptPath, 'utf8')

    function runInit(storedTheme: string | null, prefersDark: boolean) {
      const store = new Map<string, string>()
      if (storedTheme !== null) store.set('learnloop:theme', storedTheme)
      const themeMetas = [
        {
          content: '#eef4fc',
          setAttribute(k: string, v: string) {
            if (k === 'content') this.content = v
          },
        },
        {
          content: '#070a10',
          setAttribute(k: string, v: string) {
            if (k === 'content') this.content = v
          },
        },
      ]
      const appleMeta = {
        content: 'default',
        setAttribute(k: string, v: string) {
          if (k === 'content') this.content = v
        },
      }
      const dataset: Record<string, string> = {}
      const sandbox = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, String(v)),
          removeItem: (k: string) => store.delete(k),
        },
        window: {
          matchMedia: (query: string) => ({ matches: query === '(prefers-color-scheme: dark)' && prefersDark }),
        },
        document: {
          documentElement: { dataset },
          querySelectorAll: (sel: string) => (sel === 'meta[name="theme-color"]' ? themeMetas : []),
          querySelector: (sel: string) =>
            sel === 'meta[name="apple-mobile-web-app-status-bar-style"]' ? appleMeta : null,
        },
      }
      vm.runInNewContext(scriptCode, sandbox)
      return {
        theme: dataset.theme,
        metaColors: themeMetas.map((m) => m.content),
        appleStatus: appleMeta.content,
      }
    }

    expect(runInit(null, true)).toEqual({
      theme: 'dark',
      metaColors: ['#070a10', '#070a10'],
      appleStatus: 'black-translucent',
    })
    expect(runInit(null, false)).toEqual({
      theme: 'light',
      metaColors: ['#eef4fc', '#eef4fc'],
      appleStatus: 'default',
    })
    expect(runInit('system', true)).toEqual({
      theme: 'dark',
      metaColors: ['#070a10', '#070a10'],
      appleStatus: 'black-translucent',
    })
    expect(runInit('system', false)).toEqual({
      theme: 'light',
      metaColors: ['#eef4fc', '#eef4fc'],
      appleStatus: 'default',
    })
    expect(runInit('dark', false)).toEqual({
      theme: 'dark',
      metaColors: ['#070a10', '#070a10'],
      appleStatus: 'black-translucent',
    })

    // Legacy key must remain intact for storageSettings.ts to migrate non-theme preferences on app boot
    const legacyStore = new Map<string, string>([
      [LEGACY_SETTINGS_LOCAL_KEY, JSON.stringify({ theme: 'dark', githubOwner: 'alice' })],
    ])
    const legacyDataset: Record<string, string> = {}
    vm.runInNewContext(scriptCode, {
      localStorage: {
        getItem: (k: string) => legacyStore.get(k) ?? null,
        setItem: (k: string, v: string) => legacyStore.set(k, String(v)),
        removeItem: (k: string) => legacyStore.delete(k),
      },
      window: { matchMedia: () => ({ matches: false }) },
      document: {
        documentElement: { dataset: legacyDataset },
        querySelectorAll: () => [],
        querySelector: () => null,
      },
    })
    expect(legacyDataset.theme).toBe('dark')
    expect(legacyStore.get(THEME_LOCAL_KEY)).toBe('dark')
    expect(legacyStore.has(LEGACY_SETTINGS_LOCAL_KEY)).toBe(true)
  })

  it('sanitizes starredTableIds (trims, deduplicates, enforces length and 500-item cap, omits when empty)', () => {
    const empty = sanitizeSettingsForStorage({ starredTableIds: ['', '   ', 123, null, 'x'.repeat(161)] })
    expect('starredTableIds' in empty).toBe(false)

    const many = Array.from({ length: 520 }, (_, i) => `fire_technical:L${i}:s1:0`)
    const cleaned = sanitizeSettingsForStorage({
      starredTableIds: [' fire_technical:L0:s1:0 ', 'fire_technical:L0:s1:0', '', ...many],
    })
    expect(cleaned.starredTableIds).toHaveLength(500)
    expect(cleaned.starredTableIds?.[0]).toBe('fire_technical:L0:s1:0')
    expect(new Set(cleaned.starredTableIds).size).toBe(500)
  })

  it('theme-init.js marks data-framed, unhides #frame-blocker, and hides/inerts #app when framed or when window.top throws', () => {
    const scriptPath = path.resolve(process.cwd(), 'public/theme-init.js')
    const scriptCode = fs.readFileSync(scriptPath, 'utf8')

    function runFramed(throwOnTop: boolean) {
      const dataset: Record<string, string> = {}
      const blockerAttrs = new Set<string>(['hidden'])
      const appAttrs = new Map<string, string>()
      const appEl = {
        inert: false,
        setAttribute: (k: string, v: string) => appAttrs.set(k, v),
      }
      const blockerEl = {
        removeAttribute: (k: string) => blockerAttrs.delete(k),
      }
      const domReadyListeners: Array<() => void> = []
      const winObj: Record<string, unknown> = {
        location: { href: 'https://learnloop.test/' },
      }
      winObj.self = winObj
      if (throwOnTop) {
        Object.defineProperty(winObj, 'top', {
          get() {
            throw new Error('Cross-origin top blocked')
          },
        })
      } else {
        winObj.top = { location: '' }
      }
      vm.runInNewContext(scriptCode, {
        window: winObj,
        document: {
          readyState: 'loading',
          documentElement: { dataset },
          getElementById: (id: string) => (id === 'frame-blocker' ? blockerEl : id === 'app' ? appEl : null),
          addEventListener: (type: string, fn: () => void) => {
            if (type === 'DOMContentLoaded') domReadyListeners.push(fn)
          },
        },
      })
      for (const fn of domReadyListeners) fn()
      return {
        framed: dataset.framed,
        blockerHidden: blockerAttrs.has('hidden'),
        appHidden: appAttrs.has('hidden'),
        appInertAttr: appAttrs.has('inert'),
        appInertProp: appEl.inert,
      }
    }

    expect(runFramed(false)).toEqual({
      framed: 'true',
      blockerHidden: false,
      appHidden: true,
      appInertAttr: true,
      appInertProp: true,
    })
    expect(runFramed(true)).toEqual({
      framed: 'true',
      blockerHidden: false,
      appHidden: true,
      appInertAttr: true,
      appInertProp: true,
    })
  })

  it('keeps strict FIFO ordering so enqueueWrite cannot jump ahead of enqueueSerializedWrite (M5)', async () => {
    const { enqueueSerializedWrite, enqueueWrite, resetWriteQueueStateForTests } =
      await import('../lib/storageWriteQueue')
    resetWriteQueueStateForTests()
    const order: string[] = []
    let releaseBarrier!: () => void
    const mockIdb = createMockIndexedDb()
    const origOpen = mockIdb.open.bind(mockIdb)
    mockIdb.open = () => {
      const req = origOpen()
      let handler: (() => void) | null = null
      Object.defineProperty(req, 'onsuccess', {
        get: () => handler,
        set: (fn: (() => void) | null) => {
          handler = () => {
            const db = req.result
            const origTx = db.transaction.bind(db)
            db.transaction = () => {
              const tx = origTx()
              const origStore = tx.objectStore.bind(tx)
              tx.objectStore = () => {
                const os = origStore()
                const origPut = os.put.bind(os)
                os.put = (value: unknown, key: string) => {
                  const rec = value as { data?: { theme?: string } } | undefined
                  order.push(`put:${key}:${rec?.data?.theme ?? ''}`)
                  return origPut(value, key)
                }
                return os
              }
              return tx
            }
            fn?.()
          }
        },
        configurable: true,
      })
      return req
    }
    vi.stubGlobal('indexedDB', mockIdb as unknown as IDBFactory)

    const pBarrier = enqueueSerializedWrite(
      () =>
        new Promise<void>((resolve) => {
          order.push('barrier:start')
          releaseBarrier = () => {
            order.push('barrier:end')
            resolve()
          }
        }),
    )
    const pAfter = enqueueWrite('settings-v1', { theme: 'dark' })

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['barrier:start'])
    releaseBarrier()
    await Promise.all([pBarrier, pAfter])
    expect(order.indexOf('barrier:end')).toBeLessThan(order.findIndex((entry) => entry.startsWith('put:settings-v1:')))
  })
})
