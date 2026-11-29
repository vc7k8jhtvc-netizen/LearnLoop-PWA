import type { LocalSettings, SyncableProgress } from '../types'
import { createEmptyProgress } from './merge'

const DB_NAME = 'learnloop-pwa-db'
const DB_VERSION = 1
const STORE_NAME = 'kv'
const PROGRESS_KEY = 'progress-v1'
const SETTINGS_KEY = 'settings-v1'

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  githubOwner: 'vc7k8jhtvc-netizen',
  githubRepo: 'LearnLoop-PWA',
  githubBranch: 'sync',
  githubPath: 'progress.json',
  githubToken: '',
  autoSyncOnSubmit: true,
  defaultMode: 'exam',
  theme: 'light',
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
  })
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb()
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(key)
      req.onsuccess = () => resolve(req.result as T | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch {
    try {
      const raw = localStorage.getItem(`learnloop:${key}`)
      return raw ? (JSON.parse(raw) as T) : undefined
    } catch {
      return undefined
    }
  }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // Fallback below
  }
  try {
    localStorage.setItem(`learnloop:${key}`, JSON.stringify(value))
  } catch {
    // Ignore quota errors on secondary mirror
  }
}

export async function loadProgress(): Promise<SyncableProgress> {
  const stored = await idbGet<SyncableProgress>(PROGRESS_KEY)
  if (stored && stored.schemaVersion === 1) {
    return {
      schemaVersion: 1,
      updatedAt: stored.updatedAt ?? 0,
      activeRuns: stored.activeRuns ?? {},
      settledRuns: stored.settledRuns ?? {},
      deletedRunIds: stored.deletedRunIds ?? {},
      questionNotes: stored.questionNotes ?? {},
      ...(stored.promptTemplate ? { promptTemplate: stored.promptTemplate } : {}),
    }
  }
  return createEmptyProgress()
}

export async function saveProgress(progress: SyncableProgress): Promise<void> {
  await idbSet(PROGRESS_KEY, progress)
}

export async function loadSettings(): Promise<LocalSettings> {
  const stored = await idbGet<Partial<LocalSettings>>(SETTINGS_KEY)
  return {
    ...DEFAULT_LOCAL_SETTINGS,
    ...(stored ?? {}),
  }
}

export async function saveSettings(settings: LocalSettings): Promise<void> {
  await idbSet(SETTINGS_KEY, settings)
}

export function requestPersistentStorage(): void {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => {})
  }
}
