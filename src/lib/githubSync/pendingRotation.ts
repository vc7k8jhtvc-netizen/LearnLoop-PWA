import type { SyncTargetBinding } from '../../types'
import { hasIndexedDb, idbDeleteRaw, idbGetRaw, idbPutRaw, isIdbUnavailableError } from '../idbClient'

export const PENDING_PASSPHRASE_ROTATION_KEY = 'sync-passphrase-rotation-pending-v1'

export interface PendingPassphraseRotation {
  version: 1
  target: SyncTargetBinding
  previousPassphrase: string
  nextPassphrase: string
  startedAt: number
}

let memoryPending: PendingPassphraseRotation | null = null
let memoryOnlyPending = false

function clonePending(pending: PendingPassphraseRotation): PendingPassphraseRotation {
  return { ...pending, target: { ...pending.target } }
}

function sanitizePendingRotation(raw: unknown): PendingPassphraseRotation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== 1) return null
  if (typeof obj.previousPassphrase !== 'string' || !obj.previousPassphrase) return null
  if (typeof obj.nextPassphrase !== 'string' || !obj.nextPassphrase) return null
  if (typeof obj.startedAt !== 'number' || !Number.isFinite(obj.startedAt)) return null
  const rawTarget = obj.target
  if (!rawTarget || typeof rawTarget !== 'object' || Array.isArray(rawTarget)) return null
  const target = rawTarget as Record<string, unknown>
  const owner = typeof target.owner === 'string' ? target.owner.trim() : ''
  const repo = typeof target.repo === 'string' ? target.repo.trim() : ''
  const branch = typeof target.branch === 'string' ? target.branch.trim() : ''
  const path = typeof target.path === 'string' ? target.path.trim() : ''
  if (!owner || !repo || !branch || !path) return null
  return {
    version: 1,
    target: { owner, repo, branch, path },
    previousPassphrase: obj.previousPassphrase,
    nextPassphrase: obj.nextPassphrase,
    startedAt: obj.startedAt,
  }
}

export async function loadPendingPassphraseRotation(): Promise<PendingPassphraseRotation | null> {
  try {
    if (hasIndexedDb()) {
      const raw = await idbGetRaw(PENDING_PASSPHRASE_ROTATION_KEY)
      const parsed = sanitizePendingRotation(raw)
      if (parsed) {
        memoryPending = clonePending(parsed)
        memoryOnlyPending = false
        return clonePending(parsed)
      }
      if (!memoryOnlyPending) return null
    }
  } catch {
    // Fall through to the in-memory mirror when IndexedDB is blocked or fails.
  }
  return memoryPending ? clonePending(memoryPending) : null
}

export async function savePendingPassphraseRotation(pending: PendingPassphraseRotation): Promise<void> {
  const snapshot = clonePending(pending)
  memoryPending = snapshot
  try {
    if (!hasIndexedDb()) {
      memoryOnlyPending = true
      return
    }
    await idbPutRaw(PENDING_PASSPHRASE_ROTATION_KEY, snapshot)
    memoryOnlyPending = false
  } catch (err) {
    if (!isIdbUnavailableError(err)) {
      memoryPending = null
      memoryOnlyPending = false
      throw err
    }
    // IndexedDB unavailable: keep the marker in memory so this session can still recover.
    memoryOnlyPending = true
  }
}

export async function clearPendingPassphraseRotation(): Promise<void> {
  memoryPending = null
  memoryOnlyPending = false
  try {
    await idbDeleteRaw(PENDING_PASSPHRASE_ROTATION_KEY)
  } catch {
    // Best-effort cleanup; stale markers are reconciled on the next startup.
  }
}
