import { describe, expect, it, vi } from 'vitest'
import { cleanupDevServiceWorker, type DevSessionStorageLike } from '../lib/devServiceWorkerCleanup'

function createSessionStorage(initial: Record<string, string> = {}): DevSessionStorageLike {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
}

describe('cleanupDevServiceWorker', () => {
  it('does nothing outside development', async () => {
    const unregister = vi.fn(async () => true)
    const getRegistrations = vi.fn(async () => [{ unregister }])
    const reload = vi.fn()

    await expect(
      cleanupDevServiceWorker({
        enabled: false,
        serviceWorker: { controller: {}, getRegistrations },
        reload,
      }),
    ).resolves.toBe(false)
    expect(getRegistrations).not.toHaveBeenCalled()
    expect(unregister).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('clears leftover LearnLoop caches even after the stale controller is already gone', async () => {
    const removeCache = vi.fn(async () => true)
    const reload = vi.fn()

    await expect(
      cleanupDevServiceWorker({
        enabled: true,
        serviceWorker: { controller: null, getRegistrations: async () => [] },
        cacheStorage: {
          keys: async () => ['learnloop-pwa-data-leftover', 'unrelated-cache'],
          delete: removeCache,
        },
        reload,
      }),
    ).resolves.toBe(false)

    expect(removeCache).toHaveBeenCalledTimes(1)
    expect(removeCache).toHaveBeenCalledWith('learnloop-pwa-data-leftover')
    expect(reload).not.toHaveBeenCalled()
  })

  it('unregisters a stale controller, clears LearnLoop caches, and reloads once', async () => {
    const unregisterOne = vi.fn(async () => true)
    const unregisterTwo = vi.fn(async () => true)
    const removeCache = vi.fn(async () => true)
    const storage = createSessionStorage()
    const reload = vi.fn()

    await expect(
      cleanupDevServiceWorker({
        enabled: true,
        serviceWorker: {
          controller: {},
          getRegistrations: async () => [{ unregister: unregisterOne }, { unregister: unregisterTwo }],
        },
        cacheStorage: {
          keys: async () => [
            'learnloop-pwa-shell',
            'learnloop-pwa-data-abc',
            'learnloop-pwa-media-abc',
            'unrelated-cache',
          ],
          delete: removeCache,
        },
        sessionStorage: storage,
        reload,
      }),
    ).resolves.toBe(true)

    expect(unregisterOne).toHaveBeenCalledTimes(1)
    expect(unregisterTwo).toHaveBeenCalledTimes(1)
    expect(removeCache).toHaveBeenCalledTimes(3)
    expect(removeCache).not.toHaveBeenCalledWith('unrelated-cache')
    expect(storage.getItem('learnloop:dev-sw-cleanup-reload')).toBe('1')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload when no active controller remains', async () => {
    const unregister = vi.fn(async () => true)
    const storage = createSessionStorage({ 'learnloop:dev-sw-cleanup-reload': '1' })
    const reload = vi.fn()

    await expect(
      cleanupDevServiceWorker({
        enabled: true,
        serviceWorker: { controller: null, getRegistrations: async () => [{ unregister }] },
        cacheStorage: { keys: async () => ['learnloop-pwa-shell'], delete: async () => true },
        sessionStorage: storage,
        reload,
      }),
    ).resolves.toBe(false)

    expect(unregister).toHaveBeenCalledTimes(1)
    expect(storage.getItem('learnloop:dev-sw-cleanup-reload')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it('continues after one cleanup reload instead of entering a reload loop', async () => {
    const storage = createSessionStorage({ 'learnloop:dev-sw-cleanup-reload': '1' })
    const reload = vi.fn()

    await expect(
      cleanupDevServiceWorker({
        enabled: true,
        serviceWorker: { controller: {}, getRegistrations: async () => [{ unregister: async () => true }] },
        cacheStorage: { keys: async () => [], delete: async () => true },
        sessionStorage: storage,
        reload,
      }),
    ).resolves.toBe(false)

    expect(storage.getItem('learnloop:dev-sw-cleanup-reload')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })
})
