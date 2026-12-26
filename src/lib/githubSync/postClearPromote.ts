import type { SyncableProgress } from '../../types'
import type { ClearProgressOptions, ClearScopeCutoffs } from '../merge'
import { getOwn } from '../progressSanitize'
import { restoredDraftId } from '../merge/abandonRun'

/**
 * Protects local note/star mutations made after a cloud-clear request from a
 * clock-skewed remote tombstone that was created with a later timestamp.
 */
/**
 * Preserves local runs/drafts that a remote tombstone would otherwise swallow.
 * Settled runs get a restoration marker newer than the tombstone; active drafts are
 * moved to a fresh local identity so their edits can still upload on the next merge.
 */
export function preserveNewerLocalRunsAgainstTombstones(
  local: SyncableProgress,
  remote: Pick<SyncableProgress, 'deletedRunIds' | 'settledRuns' | 'activeRuns'>,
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
    const draft = getOwn(activeRuns, id)
    if (!draft) continue
    const draftVersion = Math.max(draft.updatedAt ?? 0, draft.backupRestoreAt ?? 0)
    if (draftVersion <= deletedAt) continue
    let freshId = restoredDraftId(id, deletedAt)
    let suffix = 1
    while (
      getOwn(activeRuns, freshId) !== undefined ||
      getOwn(local.settledRuns, freshId) !== undefined ||
      getOwn(remote.settledRuns, freshId) !== undefined ||
      getOwn(local.deletedRunIds, freshId) !== undefined ||
      getOwn(remote.deletedRunIds, freshId) !== undefined
    ) {
      suffix += 1
      freshId = `${restoredDraftId(id, deletedAt)}-${suffix}`
    }
    activeRuns[freshId] = { ...draft, id: freshId }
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

export function promotePostClearLocalRecords(
  local: SyncableProgress,
  remote: SyncableProgress,
  clearRequestedAt: number,
  scope: ClearProgressOptions & ClearScopeCutoffs,
  beforeRequest?: SyncableProgress,
): SyncableProgress {
  let changed = false
  const versions = scope.clearVersions
  const after = (key: string, at: number, cutoff = clearRequestedAt) =>
    at > (versions ? (getOwn(versions, key) ?? -1) : cutoff)
  // A newer version of the very same run can still collide with the other side's
  // deletion. Only counter a tombstone from this clear, never a later explicit delete.
  const restoredRunIds = { ...local.restoredRunIds }
  const activeRuns = { ...local.activeRuns }
  for (const [id, deletedAt] of Object.entries(remote.deletedRunIds)) {
    const confirmedAt = versions ? (getOwn(versions, 'active:' + id) ?? getOwn(versions, 'settled:' + id)) : undefined
    if (versions && confirmedAt === undefined) continue
    const maxClearDeletedAt = Math.max(clearRequestedAt, (confirmedAt ?? 0) + 1)
    if (deletedAt < clearRequestedAt || deletedAt > maxClearDeletedAt) continue
    const settled = getOwn(local.settledRuns, id)
    if (settled && after('settled:' + id, settled.updatedAt) && (getOwn(restoredRunIds, id) ?? 0) <= deletedAt) {
      restoredRunIds[id] = deletedAt + 1
      changed = true
    }
    const draft = getOwn(local.activeRuns, id)
    if (draft && after('active:' + id, draft.updatedAt)) {
      let freshId = restoredDraftId(id, deletedAt)
      let suffix = 1
      while (
        getOwn(activeRuns, freshId) !== undefined ||
        getOwn(local.settledRuns, freshId) !== undefined ||
        getOwn(remote.settledRuns, freshId) !== undefined ||
        getOwn(local.deletedRunIds, freshId) !== undefined ||
        getOwn(remote.deletedRunIds, freshId) !== undefined
      ) {
        suffix += 1
        freshId = `${restoredDraftId(id, deletedAt)}-${suffix}`
      }
      activeRuns[freshId] = { ...draft, id: freshId }
      delete activeRuns[id]
      changed = true
    }
  }
  const questionNotes = { ...local.questionNotes }
  for (const [key, note] of Object.entries(local.questionNotes)) {
    const previous = beforeRequest?.questionNotes[key]
    if (
      !scope.includeNotes ||
      !note.text ||
      !after('note:' + key, note.updatedAt, scope.notesRequestedAt) ||
      (previous?.updatedAt === note.updatedAt && previous.text === note.text)
    )
      continue
    const remoteNote = Object.prototype.hasOwnProperty.call(remote.questionNotes, key)
      ? remote.questionNotes[key]
      : undefined
    const remoteUpdatedAt = remoteNote?.updatedAt
    if (remoteNote?.text) continue
    if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
    const promotedAt = Math.max(note.updatedAt, remoteUpdatedAt + 1)
    if (promotedAt !== note.updatedAt) {
      questionNotes[key] = { ...note, updatedAt: promotedAt }
      changed = true
    }
  }

  const starredSource = local.starredQuestions
  const starredQuestions = starredSource ? { ...starredSource } : undefined
  if (scope.includeStarred && starredSource && remote.starredQuestions) {
    for (const [key, star] of Object.entries(starredSource)) {
      const previous = beforeRequest?.starredQuestions?.[key]
      if (
        !star.starred ||
        !after('star:' + key, star.updatedAt, scope.starredRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredQuestions, key)
        ? remote.starredQuestions[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
      if (remoteStar?.starred) continue
      if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
      const promotedAt = Math.max(star.updatedAt, remoteUpdatedAt + 1)
      if (promotedAt !== star.updatedAt) {
        starredQuestions![key] = { ...star, updatedAt: promotedAt }
        changed = true
      }
    }
  }

  const starredTablesSource = local.starredTables
  const starredTables = starredTablesSource ? { ...starredTablesSource } : undefined
  if (scope.includeStarred && starredTablesSource && remote.starredTables) {
    for (const [key, star] of Object.entries(starredTablesSource)) {
      const previous = beforeRequest?.starredTables?.[key]
      if (
        !star.starred ||
        !after('table:' + key, star.updatedAt, scope.starredRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredTables, key)
        ? remote.starredTables[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
      if (remoteStar?.starred) continue
      if (typeof remoteUpdatedAt !== 'number' || !Number.isFinite(remoteUpdatedAt)) continue
      const promotedAt = Math.max(star.updatedAt, remoteUpdatedAt + 1)
      if (promotedAt !== star.updatedAt) {
        starredTables![key] = { ...star, updatedAt: promotedAt }
        changed = true
      }
    }
  }

  if (!changed) return local
  return {
    ...local,
    activeRuns,
    ...(Object.keys(restoredRunIds).length ? { restoredRunIds } : {}),
    questionNotes,
    ...(starredQuestions ? { starredQuestions } : {}),
    ...(starredTables ? { starredTables } : {}),
  }
}
