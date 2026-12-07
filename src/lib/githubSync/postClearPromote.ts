import type { SyncableProgress } from '../../types'
import type { ClearProgressOptions, ClearScopeCutoffs } from '../merge'

/**
 * Protects local note/star mutations made after a cloud-clear request from a
 * clock-skewed remote tombstone that was created with a later timestamp.
 */
export function promotePostClearLocalRecords(
  local: SyncableProgress,
  remote: SyncableProgress,
  clearRequestedAt: number,
  scope: ClearProgressOptions & ClearScopeCutoffs,
  beforeRequest?: SyncableProgress,
): SyncableProgress {
  let changed = false
  const questionNotes = { ...local.questionNotes }
  for (const [key, note] of Object.entries(local.questionNotes)) {
    const previous = beforeRequest?.questionNotes[key]
    if (
      !scope.includeNotes ||
      note.updatedAt <= (scope.notesRequestedAt ?? clearRequestedAt) ||
      (previous?.updatedAt === note.updatedAt && previous.text === note.text)
    )
      continue
    const remoteNote = Object.prototype.hasOwnProperty.call(remote.questionNotes, key)
      ? remote.questionNotes[key]
      : undefined
    const remoteUpdatedAt = remoteNote?.updatedAt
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
        star.updatedAt <= (scope.starredRequestedAt ?? clearRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredQuestions, key)
        ? remote.starredQuestions[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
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
        star.updatedAt <= (scope.starredRequestedAt ?? clearRequestedAt) ||
        (previous?.updatedAt === star.updatedAt && previous.starred === star.starred)
      )
        continue
      const remoteStar = Object.prototype.hasOwnProperty.call(remote.starredTables, key)
        ? remote.starredTables[key]
        : undefined
      const remoteUpdatedAt = remoteStar?.updatedAt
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
    questionNotes,
    ...(starredQuestions ? { starredQuestions } : {}),
    ...(starredTables ? { starredTables } : {}),
  }
}
