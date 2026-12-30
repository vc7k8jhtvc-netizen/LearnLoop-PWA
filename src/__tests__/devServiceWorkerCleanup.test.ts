import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupDevServiceWorker,
  readSessionStorageSafely,
  type DevSessionStorageLike,
} from '../lib/devServiceWorkerCleanup'

function createSessionStorage(initial: Record<string, string> = {}): DevSessionStorageLike {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
}

describe('cleanupDevServiceWorker', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads sessionStorage safely when storage access throws SecurityError (P3-3)', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    try {
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: The operation is insecure.')
        },
      })
      expect(readSessionStorageSafely()).toBeNull()
      const storage = createSessionStorage()
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
      expect(readSessionStorageSafely()).toBe(storage)
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'sessionStorage', originalDescriptor)
      } else {
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage
      }
    }
  })

  it('only evaluates development cleanup storage in the DEV branch of main.tsx (P3-3)', () => {
    const main = fs.readFileSync(path.resolve(__dirname, '../../src/main.tsx'), 'utf-8')
    expect(main).toContain('if (import.meta.env.DEV) {')
    const devBranch = main.slice(main.indexOf('if (import.meta.env.DEV) {'))
    expect(devBranch).toContain('await cleanupDevServiceWorker({')
    expect(devBranch).toContain('sessionStorage: readSessionStorageSafely()')
    expect(main).not.toMatch(/sessionStorage:\s*typeof sessionStorage/)
  })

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

  it('falls back to an in-memory guard when sessionStorage throws and does not reload repeatedly', async () => {
    const throwingStorage: DevSessionStorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    const reload = vi.fn()
    const options = {
      enabled: true,
      serviceWorker: { controller: {}, getRegistrations: async () => [{ unregister: async () => true }] },
      cacheStorage: { keys: async () => [], delete: async () => true },
      sessionStorage: throwingStorage,
      reload,
    }

    await expect(cleanupDevServiceWorker(options)).resolves.toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    await expect(cleanupDevServiceWorker(options)).resolves.toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('uses window.name as a reload guard when sessionStorage is unavailable', async () => {
    const throwingStorage: DevSessionStorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    const fakeWindow = { name: 'existing-name' }
    vi.stubGlobal('window', fakeWindow)
    const reload = vi.fn()
    const options = {
      enabled: true,
      serviceWorker: { controller: {}, getRegistrations: async () => [{ unregister: async () => true }] },
      cacheStorage: { keys: async () => [], delete: async () => true },
      sessionStorage: throwingStorage,
      reload,
    }

    await expect(cleanupDevServiceWorker(options)).resolves.toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fakeWindow.name).toContain('learnloop-dev-sw-cleanup-reload')
    expect(fakeWindow.name).toContain('existing-name')

    // Simulates the reloaded page: same window.name survives, sessionStorage still throws.
    await expect(cleanupDevServiceWorker(options)).resolves.toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fakeWindow.name).not.toContain('learnloop-dev-sw-cleanup-reload')
    expect(fakeWindow.name).toContain('existing-name')
  })
})
