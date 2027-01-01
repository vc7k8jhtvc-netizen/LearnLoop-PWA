import type { SyncableProgress } from '../../types'
import { getAbandonedActiveAt, getOwn } from '../progressSanitize'
import { nextTombstoneRestoredDraftId } from './abandonRun'
import { mergeActiveRun } from './crdtRuns'
import { mergeProgress } from './mergeCore'

/**
 * Preserves local runs/drafts that a remote tombstone (deleted run or applied
 * cloud abandonment) would otherwise swallow. Settled runs get a restoration
 * marker newer than the tombstone; active drafts are moved to a fresh local
 * identity so their edits can still upload on the next merge.
 */
export function preserveNewerLocalRunsAgainstTombstones(
  local: SyncableProgress,
  remote: Pick<SyncableProgress, 'deletedRunIds' | 'settledRuns' | 'activeRuns' | 'appliedCloudClears'>,
): SyncableProgress {
  let changed = false
  const restoredRunIds = { ...local.restoredRunIds }
  const activeRuns = { ...local.activeRuns }
  const remoteDeleted = remote.deletedRunIds ?? {}

  for (const [id, deletedAt] of Object.entries(remoteDeleted)) {
    if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt) || deletedAt <= 0) continue
    const settled = getOwn(local.settledRuns, id)
    const restoredAt = getOwn(local.restoredRunIds, id) ?? 0
    if (settled && Math.max(settled.updatedAt, restoredAt) > deletedAt) {
      if ((getOwn(restoredRunIds, id) ?? 0) <= deletedAt) {
        restoredRunIds[id] = deletedAt + 1
        changed = true
      }
    }
  }

  const activeIds = Object.keys(local.activeRuns).sort().reverse()
  for (const id of activeIds) {
    const draft = getOwn(activeRuns, id)
    if (!draft) continue
    const deletedAt = getOwn(remoteDeleted, id) ?? 0
    const abandonedAt = getAbandonedActiveAt(remote.appliedCloudClears, id)
    // Legacy timestamp-less abandonment markers (value 1) only suppress the draft
    // itself; they must not mint a fresh-ID copy from any newer timestamp.
    const timedAbandonedAt = abandonedAt > 1 ? abandonedAt : 0
    const cutoff = Math.max(
      typeof deletedAt === 'number' && Number.isFinite(deletedAt) ? deletedAt : 0,
      timedAbandonedAt,
    )
    if (cutoff <= 0) continue
    const draftVersion = Math.max(draft.updatedAt ?? 0, draft.backupRestoreAt ?? 0)
    if (draftVersion <= cutoff) continue
    let freshId = nextTombstoneRestoredDraftId(id)
    while (
      getOwn(local.settledRuns, freshId) !== undefined ||
      getOwn(remote.settledRuns, freshId) !== undefined ||
      getOwn(local.deletedRunIds, freshId) !== undefined ||
      getOwn(remote.deletedRunIds, freshId) !== undefined ||
      getAbandonedActiveAt(local.appliedCloudClears, freshId) > 0 ||
      getAbandonedActiveAt(remote.appliedCloudClears, freshId) > 0
    ) {
      freshId = nextTombstoneRestoredDraftId(freshId)
    }
    const movedDraft = { ...draft, id: freshId }
    const existing = getOwn(activeRuns, freshId)
    activeRuns[freshId] = existing ? mergeActiveRun(existing, movedDraft) : movedDraft
    delete activeRuns[id]
    changed = true
  }

  if (!changed) return local
  return {
    ...local,
    activeRuns,
    ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
  }
}

/**
 * Symmetric merge entry for snapshots exchanged between devices/tabs.
 * Protecting both directions before the CRDT merge keeps newer live runs from
 * being deleted by an older tombstone regardless of which side initiates sync.
 */
export function mergeProgressWithTombstoneProtection(
  local: SyncableProgress,
  remote: SyncableProgress,
): SyncableProgress {
  const preservedLocal = preserveNewerLocalRunsAgainstTombstones(local, remote)
  const preservedRemote = preserveNewerLocalRunsAgainstTombstones(remote, local)
  // A tombstone filters runs by effective time. Prefer the newer conflicting
  // version so filtering before or after a binary merge produces the same run.
  return mergeProgress(preservedLocal, preservedRemote, { preferNewerOnConflict: true })
}
