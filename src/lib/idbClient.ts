export const DB_NAME = 'learnloop-pwa-db'
export const DB_VERSION = 1
export const STORE_NAME = 'kv'

export interface StorageEnvelope<T> {
  __v: 1
  revision: number
  savedAt: number
  data: T
  schemaVersion?: number
  mirrorWriteId?: string
  resetGeneration?: string
}

let dbPromise: Promise<IDBDatabase> | null = null

export function getResetGeneration(value?: string | null): string | undefined {
  return value && /^r1:[0-9]{16}:/.test(value) ? value : undefined
}

export function isEnvelope<T>(raw: unknown): raw is StorageEnvelope<T> {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return obj.__v === 1 && typeof obj.revision === 'number' && typeof obj.savedAt === 'number' && 'data' in obj
}

export function unwrapEnvelope<T>(raw: unknown): {
  data: T
  revision: number
  savedAt: number
  wrapped: boolean
  schemaVersion?: number
  mirrorWriteId?: string
  resetGeneration?: string
} | null {
  if (raw === undefined || raw === null) return null
  if (isEnvelope<T>(raw)) {
    return {
      data: raw.data,
      revision: raw.revision,
      savedAt: raw.savedAt,
      wrapped: true,
      schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : undefined,
      mirrorWriteId: typeof raw.mirrorWriteId === 'string' ? raw.mirrorWriteId : undefined,
      resetGeneration: typeof raw.resetGeneration === 'string' ? raw.resetGeneration : undefined,
    }
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    return {
      data: raw as T,
      revision: 0,
      savedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
      wrapped: false,
    }
  }
  return null
}

export function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

export function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error('IndexedDB unavailable'))
  }
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onclose = () => {
        dbPromise = null
      }
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    req.onerror = () => {
      dbPromise = null
      reject(req.error ?? new Error('IndexedDB open failed'))
    }
    req.onblocked = () => {
      dbPromise = null
      reject(new Error('IndexedDB open blocked'))
    }
  })

  return dbPromise
}

function isStaleConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === 'InvalidStateError' || err.name === 'AbortError'
}

export async function withDbRetry<T>(op: (db: IDBDatabase) => Promise<T>): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await openDb()
      return await op(db)
    } catch (err) {
      lastErr = err
      if (attempt === 0 && isStaleConnectionError(err)) {
        dbPromise = null
        continue
      }
      throw err
    }
  }
  throw lastErr
}

export async function idbGetRaw(key: string): Promise<unknown> {
  if (!hasIndexedDb()) return undefined
  return withDbRetry(
    (db) =>
      new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(key)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'))
      }),
  )
}

export function isIdbUnavailableError(err: unknown): boolean {
  if (!hasIndexedDb()) return true
  return (
    err instanceof Error &&
    (err.name === 'SecurityError' ||
      err.name === 'InvalidStateError' ||
      err.message === 'IndexedDB unavailable' ||
      err.message === 'IndexedDB open failed' ||
      err.message === 'IndexedDB open blocked')
  )
}

export async function idbPutRaw(key: string, value: unknown): Promise<void> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  await withDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(value, key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'))
      }),
  )
}

export async function idbUpdateRaw(key: string, update: (current: unknown) => unknown): Promise<void> {
  await withDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)
        const request = store.get(key)
        request.onsuccess = () => {
          try {
            const next = update(request.result)
            if (next === request.result) return
            if (next === undefined) store.delete(key)
            else store.put(next, key)
          } catch (error) {
            reject(error)
            tx.abort()
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB update failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB update aborted'))
      }),
  )
}

export async function idbDeleteRaw(key: string): Promise<void> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  await withDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).delete(key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'))
      }),
  )
}

export function readLocalStorageString(storageKey: string): string | null {
  try {
    return globalThis.localStorage?.getItem(storageKey) ?? null
  } catch {
    return null
  }
}

export function removeLocalStorageItem(storageKey: string): boolean {
  try {
    globalThis.localStorage?.removeItem(storageKey)
    return true
  } catch {
    return false
  }
}

export function readLocalStorageRaw(storageKey: string): unknown {
  try {
    const raw = readLocalStorageString(storageKey)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

export function writeLocalStorageString(storageKey: string, serialized: string): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    storage.setItem(storageKey, serialized)
    return true
  } catch {
    return false
  }
}

export function writeLocalStorageRaw(storageKey: string, value: unknown): boolean {
  try {
    return writeLocalStorageString(storageKey, JSON.stringify(value))
  } catch {
    return false
  }
}

export function resetIdbClientForTests(): void {
  dbPromise = null
}
