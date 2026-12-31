import type { PendingCloudClear } from '../types'
import {
  idbGetRaw,
  idbUpdateRaw,
  isIdbUnavailableError,
  readLocalStorageRaw,
  removeLocalStorageItem,
  unwrapEnvelope,
  writeLocalStorageRaw,
} from './idbClient'
import { buildSyncTargetBinding, isSameSyncTarget, pickNewerCandidate } from './storageSettings'

export const PENDING_CLOUD_CLEAR_KEY = 'pending-cloud-clear-v1'
export const PENDING_CLOUD_CLEARS_KEY = 'pending-cloud-clears-v2'
export const PENDING_CLOUD_CLEAR_LOCAL_KEY = 'learnloop:pending-cloud-clear-v1'
const PENDING_CLOUD_CLEAR_LOCAL_PREFIX = 'learnloop:pending-cloud-clear-v2:'

export function getCloudClearOperationId(intent: PendingCloudClear): string {
  if (intent.operationId) return intent.operationId
  const { owner, repo, branch, path } = intent.target
  return JSON.stringify([
    owner,
    repo,
    branch,
    path,
    intent.requestedAt,
    intent.includeNotes,
    intent.includeStarred,
    ...(intent.notesRequestedAt || intent.starredRequestedAt
      ? [intent.notesRequestedAt ?? null, intent.starredRequestedAt ?? null]
      : []),
  ])
}

/** Merges two pending cloud-clear intents, preserving flags when targeting the same file. */
export function mergePendingCloudClear(
  existing: PendingCloudClear | null,
  incoming: PendingCloudClear,
): PendingCloudClear {
  if (existing && isSameSyncTarget(existing.target, incoming.target)) {
    const requestedAt = Math.max(existing.requestedAt, incoming.requestedAt)
    const notesRequestedAt = Math.max(
      existing.includeNotes ? (existing.notesRequestedAt ?? existing.requestedAt) : 0,
      incoming.includeNotes ? (incoming.notesRequestedAt ?? incoming.requestedAt) : 0,
    )
    const starredRequestedAt = Math.max(
      existing.includeStarred ? (existing.starredRequestedAt ?? existing.requestedAt) : 0,
      incoming.includeStarred ? (incoming.starredRequestedAt ?? incoming.requestedAt) : 0,
    )
    return {
      target: incoming.target,
      includeNotes: notesRequestedAt > 0,
      includeStarred: starredRequestedAt > 0,
      requestedAt,
      ...(notesRequestedAt > 0 && notesRequestedAt < requestedAt ? { notesRequestedAt } : {}),
      ...(starredRequestedAt > 0 && starredRequestedAt < requestedAt ? { starredRequestedAt } : {}),
    }
  }
  return {
    ...incoming,
    target: { ...incoming.target },
    includeNotes: Boolean(incoming.includeNotes),
    includeStarred: Boolean(incoming.includeStarred),
    requestedAt: incoming.requestedAt,
  }
}

/** Validates and normalizes an untrusted persisted PendingCloudClear record. */
export function sanitizePendingCloudClear(raw: unknown): PendingCloudClear | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (!obj.target || typeof obj.target !== 'object' || Array.isArray(obj.target)) return null
  const t = obj.target as Record<string, unknown>
  const target = buildSyncTargetBinding({
    githubOwner: typeof t.owner === 'string' ? t.owner : '',
    githubRepo: typeof t.repo === 'string' ? t.repo : '',
    githubBranch: typeof t.branch === 'string' ? t.branch : '',
    githubPath: typeof t.path === 'string' ? t.path : '',
  })
  if (!target) return null
  if (typeof obj.includeNotes !== 'boolean' || typeof obj.includeStarred !== 'boolean') {
    return null
  }
  if (typeof obj.requestedAt !== 'number' || !Number.isFinite(obj.requestedAt) || obj.requestedAt <= 0) {
    return null
  }
  const requestedAt = Math.floor(obj.requestedAt)
  const versions = obj.clearVersions
  if (
    versions !== undefined &&
    (!versions ||
      typeof versions !== 'object' ||
      Array.isArray(versions) ||
      Object.entries(versions).some(
        ([key, version]) =>
          !/^(active|settled|note|star|table):./.test(key) ||
          typeof version !== 'number' ||
          !Number.isFinite(version) ||
          version < 0,
      ))
  )
    return null
  const scopeTimestamps = [obj.notesRequestedAt, obj.starredRequestedAt]
  if (
    scopeTimestamps.some(
      (value) =>
        value !== undefined &&
        (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > requestedAt),
    )
  ) {
    return null
  }
  return {
    target,
    ...(typeof obj.operationId === 'string' && /^clear-[a-f0-9-]+$/i.test(obj.operationId)
      ? { operationId: obj.operationId }
      : {}),
    includeNotes: obj.includeNotes,
    includeStarred: obj.includeStarred,
    ...(versions ? { clearVersions: { ...versions } as Record<string, number> } : {}),
    requestedAt,
    ...(obj.includeNotes && typeof obj.notesRequestedAt === 'number' ? { notesRequestedAt: obj.notesRequestedAt } : {}),
    ...(obj.includeStarred && typeof obj.starredRequestedAt === 'number'
      ? { starredRequestedAt: obj.starredRequestedAt }
      : {}),
  }
}

function sanitizeCloudClearOperations(raw: unknown): PendingCloudClear[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(sanitizePendingCloudClear)
    .filter((intent): intent is PendingCloudClear => Boolean(intent?.operationId))
}

export async function loadPendingCloudClearWithObserver(
  observeClearRevision: (revision: number) => void,
): Promise<PendingCloudClear | null> {
  const candidates: Array<{
    data: PendingCloudClear
    revision: number
    updatedAt: number
    savedAt: number
  }> = []

  try {
    const idbRaw = await idbGetRaw(PENDING_CLOUD_CLEAR_KEY)
    const unwrapped = unwrapEnvelope<unknown>(idbRaw)
    if (unwrapped) {
      const valid = sanitizePendingCloudClear(unwrapped.data)
      if (valid) {
        candidates.push({
          data: valid,
          revision: unwrapped.revision,
          updatedAt: valid.requestedAt,
          savedAt: unwrapped.savedAt,
        })
      }
    }
  } catch {
    // Fall back to localStorage mirror below
  }

  const localRaw = readLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_KEY)
  const localUnwrapped = unwrapEnvelope<unknown>(localRaw)
  if (localUnwrapped) {
    const valid = sanitizePendingCloudClear(localUnwrapped.data)
    if (valid) {
      candidates.push({
        data: valid,
        revision: localUnwrapped.revision,
        updatedAt: valid.requestedAt,
        savedAt: localUnwrapped.savedAt,
      })
    }
  }

  const winner = pickNewerCandidate(candidates)
  if (winner) {
    observeClearRevision(winner.revision)
    return winner.data
  }
  return null
}

export async function loadCloudClearOperationsWithObserver(
  observeClearRevision: (revision: number) => void,
): Promise<PendingCloudClear[]> {
  const operations = new Map<string, PendingCloudClear>()
  const legacy = await loadPendingCloudClearWithObserver(observeClearRevision)
  if (legacy) operations.set(getCloudClearOperationId(legacy), legacy)
  try {
    for (const intent of sanitizeCloudClearOperations(await idbGetRaw(PENDING_CLOUD_CLEARS_KEY))) {
      operations.set(getCloudClearOperationId(intent), intent)
    }
  } catch {
    // The local mirror also carries independently keyed operations.
  }
  try {
    const storage = globalThis.localStorage
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(PENDING_CLOUD_CLEAR_LOCAL_PREFIX)) continue
      const intent = sanitizePendingCloudClear(readLocalStorageRaw(key))
      if (intent?.operationId && key === PENDING_CLOUD_CLEAR_LOCAL_PREFIX + intent.operationId) {
        operations.set(intent.operationId, intent)
      }
    }
  } catch {
    // IndexedDB remains the primary store.
  }
  return Array.from(operations.values())
}

export async function saveCloudClearOperation(intent: PendingCloudClear): Promise<void> {
  const clean = sanitizePendingCloudClear(intent)
  if (!clean?.operationId) throw new Error('无效的待清除云端同步意图')
  let idbSaved = false
  try {
    await idbUpdateRaw(PENDING_CLOUD_CLEARS_KEY, (raw) => {
      const existing = sanitizeCloudClearOperations(raw)
      return [...existing.filter((item) => item.operationId !== clean.operationId), clean]
    })
    idbSaved = true
  } catch {
    // A separate local key prevents concurrent confirmations from overwriting each other.
  }
  const localSaved = writeLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_PREFIX + clean.operationId, clean)
  if (!idbSaved && !localSaved) throw new Error('无法保存云端清除请求，请检查浏览器存储后重试')
}

export async function acknowledgeCloudClearOperation(intent: PendingCloudClear): Promise<void> {
  const operationId = getCloudClearOperationId(intent)
  let idbAcknowledged = false
  try {
    if (intent.operationId) {
      await idbUpdateRaw(PENDING_CLOUD_CLEARS_KEY, (raw) =>
        sanitizeCloudClearOperations(raw).filter((item) => item.operationId !== operationId),
      )
    } else {
      await idbUpdateRaw(PENDING_CLOUD_CLEAR_KEY, (raw) => {
        const existing = sanitizePendingCloudClear(unwrapEnvelope<unknown>(raw)?.data)
        return existing && getCloudClearOperationId(existing) === operationId ? undefined : raw
      })
    }
    idbAcknowledged = true
  } catch (error) {
    if (!isIdbUnavailableError(error)) throw error
  }

  const key = intent.operationId ? PENDING_CLOUD_CLEAR_LOCAL_PREFIX + intent.operationId : PENDING_CLOUD_CLEAR_LOCAL_KEY
  const existing = intent.operationId
    ? sanitizePendingCloudClear(readLocalStorageRaw(key))
    : sanitizePendingCloudClear(unwrapEnvelope<unknown>(readLocalStorageRaw(key))?.data)
  const shouldRemoveLocal = !existing || getCloudClearOperationId(existing) === operationId
  const localRemoved = shouldRemoveLocal ? removeLocalStorageItem(key) : true
  if (!localRemoved && !idbAcknowledged) {
    // Only surface an error when neither store can confirm the acknowledgement. If the
    // authoritative IndexedDB record is already gone, restricted localStorage must not
    // trap the caller in an endless retry loop.
    throw new Error('无法安全移除已执行的云端清除标记')
  }
  if (intent.operationId) {
    const legacyExisting = sanitizePendingCloudClear(
      unwrapEnvelope<unknown>(readLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_KEY))?.data,
    )
    if (legacyExisting && getCloudClearOperationId(legacyExisting) === operationId) {
      removeLocalStorageItem(PENDING_CLOUD_CLEAR_LOCAL_KEY)
    }
    try {
      await idbUpdateRaw(PENDING_CLOUD_CLEAR_KEY, (raw) => {
        const legacyIdb = sanitizePendingCloudClear(unwrapEnvelope<unknown>(raw)?.data)
        return legacyIdb && getCloudClearOperationId(legacyIdb) === operationId ? undefined : raw
      })
    } catch (error) {
      if (!isIdbUnavailableError(error)) throw error
    }
  }
}
