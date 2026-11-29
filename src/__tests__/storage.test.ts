import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  LEGACY_SETTINGS_LOCAL_KEY,
  THEME_LOCAL_KEY,
  clearSyncCredentials,
  exportRawStorageSnapshot,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  resetProgressStorage,
  resetStorageStateForTests,
  sanitizeSettingsForStorage,
  saveProgress,
  saveSettings,
  saveSyncCredentials,
} from '../lib/storage'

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
          put: (val: unknown, key: string) => {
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
        objectStore: () => ({
          get: (key: string) => {
            const req = {
              result: store.get(key),
              error: null,
              onsuccess: null as (() => void) | null,
              onerror: null as (() => void) | null,
            }
            queueMicrotask(() => {
              req.onsuccess?.()
              tx.oncomplete?.()
            })
            return req
          },
          put: (val: unknown, key: string) => {
            store.set(key, val)
            const req = {
              error: null,
              onsuccess: null as (() => void) | null,
              onerror: null as (() => void) | null,
            }
            queueMicrotask(() => {
              req.onsuccess?.()
              tx.oncomplete?.()
            })
            return req
          },
          delete: (key: string) => {
            store.delete(key)
            const req = {
              error: null,
              onsuccess: null as (() => void) | null,
              onerror: null as (() => void) | null,
            }
            queueMicrotask(() => {
              req.onsuccess?.()
              tx.oncomplete?.()
            })
            return req
          },
        }),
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

    await clearSyncCredentials()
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
    expect(JSON.stringify(mockIdb._rawStore.get('settings-v1'))).not.toContain(
      'github_pat_legacy_idb',
    )

    const migratedCreds = await loadSyncCredentials()
    expect(migratedCreds.githubToken).toBe('github_pat_legacy_idb')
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

  it('picks higher-revision snapshot across localStorage and IndexedDB and excludes creds from recovery snapshot', async () => {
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
})
