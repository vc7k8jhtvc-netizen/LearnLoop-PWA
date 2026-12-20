import type {
  ActiveRun,
  QuestionNoteRecord,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { getOwn, hasSubjectiveProgressData, isSafeObjectKey } from '../progressSanitize'
import { abandonActiveRun } from './abandonRun'
import { cloneActiveRun, cloneAppliedCloudClears, cloneSettledRun } from './fingerprint'

export { abandonActiveRun }

export interface ClearProgressOptions {
  includeNotes?: boolean
  includeStarred?: boolean
}

export interface ClearScopeCutoffs {
  clearVersions?: Record<string, number>
  notesRequestedAt?: number
  starredRequestedAt?: number
}

/** Keep only version numbers in the durable request, never the answer/note text. */
export function captureClearVersions(
  progress: SyncableProgress,
  options: ClearProgressOptions,
): Record<string, number> {
  const versions: Record<string, number> = {}
  for (const [id, run] of Object.entries(progress.activeRuns)) versions['active:' + id] = run.updatedAt
  for (const [id, run] of Object.entries(progress.settledRuns))
    versions['settled:' + id] = Math.max(run.updatedAt, getOwn(progress.restoredRunIds, id) ?? 0)
  if (options.includeNotes)
    for (const [id, note] of Object.entries(progress.questionNotes))
      if (note.text) versions['note:' + id] = note.updatedAt
  if (options.includeStarred) {
    for (const [id, star] of Object.entries(progress.starredQuestions ?? {}))
      if (star.starred) versions['star:' + id] = star.updatedAt
    for (const [id, star] of Object.entries(progress.starredTables ?? {}))
      if (star.starred) versions['table:' + id] = star.updatedAt
  }
  return versions
}

export interface ClearProgressResult {
  progress: SyncableProgress
  clearedSettledCount: number
  clearedActiveCount: number
  clearedNoteCount: number
  clearedStarredCount: number
  changed: boolean
}

function clearProgressRecordsInternal(
  progress: SyncableProgress,
  options: ClearProgressOptions,
  now: number,
  cutoffTimestamp: number | null,
  scopeCutoffs?: ClearScopeCutoffs,
): ClearProgressResult {
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const cutoff =
    cutoffTimestamp === null
      ? null
      : Math.max(1, Math.floor(Number.isFinite(cutoffTimestamp) ? cutoffTimestamp : Date.now()))
  let clearedSettledCount = 0
  let clearedActiveCount = 0
  let clearedNoteCount = 0
  let clearedStarredCount = 0
  let changed = false
  const versions = scopeCutoffs?.clearVersions
  const confirmed = (key: string, updatedAt: number, limit: number | null = cutoff) =>
    versions ? updatedAt <= (getOwn(versions, key) ?? -1) : limit === null || updatedAt <= limit

  const deletedRunIds: Record<string, number> = {}
  for (const runId of Object.keys(progress.deletedRunIds || {})) {
    if (!isSafeObjectKey(runId)) continue
    const ts = getOwn(progress.deletedRunIds, runId)
    if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) {
      deletedRunIds[runId] = ts
    }
  }
  const restoredRunIds: Record<string, number> = {}
  for (const runId of Object.keys(progress.restoredRunIds || {})) {
    if (!isSafeObjectKey(runId)) continue
    const ts = getOwn(progress.restoredRunIds, runId)
    if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) {
      restoredRunIds[runId] = ts
    }
  }

  const settledRuns: Record<string, SettledRun> = {}
  for (const runId of Object.keys(progress.settledRuns || {})) {
    if (!isSafeObjectKey(runId)) continue
    const run = getOwn(progress.settledRuns, runId)
    if (!run) continue
    if (!confirmed('settled:' + runId, Math.max(run.updatedAt, getOwn(restoredRunIds, runId) ?? 0))) {
      settledRuns[runId] = cloneSettledRun(run)
      continue
    }
    clearedSettledCount += 1
    changed = true
    deletedRunIds[runId] = Math.max(
      deletedRunIds[runId] ?? 0,
      (restoredRunIds[runId] ?? 0) + 1,
      effectiveNow,
      (Number.isFinite(run.updatedAt) ? run.updatedAt : 0) + 1,
    )
    delete restoredRunIds[runId]
  }

  const activeRuns: Record<string, ActiveRun> = {}
  for (const runId of Object.keys(progress.activeRuns || {})) {
    if (!isSafeObjectKey(runId)) continue
    const run = getOwn(progress.activeRuns, runId)
    if (!run) continue
    if (!confirmed('active:' + runId, run.updatedAt)) {
      activeRuns[runId] = cloneActiveRun(run)
      continue
    }
    clearedActiveCount += 1
    changed = true
    deletedRunIds[runId] = Math.max(
      deletedRunIds[runId] ?? 0,
      (restoredRunIds[runId] ?? 0) + 1,
      effectiveNow,
      (Number.isFinite(run.updatedAt) ? run.updatedAt : 0) + 1,
    )
    delete restoredRunIds[runId]
  }
  for (const runId of Object.keys(restoredRunIds)) {
    if (!Object.prototype.hasOwnProperty.call(settledRuns, runId)) {
      delete restoredRunIds[runId]
    }
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  const noteCutoff = scopeCutoffs?.notesRequestedAt ?? cutoff
  for (const key of Object.keys(progress.questionNotes || {})) {
    if (!isSafeObjectKey(key)) continue
    const note = getOwn(progress.questionNotes, key)
    if (!note) continue
    const withinCutoff = confirmed('note:' + key, note.updatedAt, noteCutoff)
    if (options.includeNotes && note.text.length > 0 && withinCutoff) {
      if (note.text.trim().length > 0) {
        clearedNoteCount += 1
      }
      changed = true
      questionNotes[key] = {
        canonicalId: note.canonicalId,
        text: '',
        updatedAt: Math.max(noteCutoff ?? effectiveNow, (Number.isFinite(note.updatedAt) ? note.updatedAt : 0) + 1),
      }
    } else {
      questionNotes[key] = { ...note }
    }
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  const starCutoff = scopeCutoffs?.starredRequestedAt ?? cutoff
  for (const key of Object.keys(progress.starredQuestions || {})) {
    if (!isSafeObjectKey(key)) continue
    const star = getOwn(progress.starredQuestions, key)
    if (!star) continue
    const withinCutoff = confirmed('star:' + key, star.updatedAt, starCutoff)
    if (options.includeStarred && star.starred === true && withinCutoff) {
      clearedStarredCount += 1
      changed = true
      starredQuestions[key] = {
        canonicalId: star.canonicalId,
        starred: false,
        updatedAt: Math.max(starCutoff ?? effectiveNow, (Number.isFinite(star.updatedAt) ? star.updatedAt : 0) + 1),
      }
    } else {
      starredQuestions[key] = { ...star }
    }
  }

  const starredTables: Record<string, StarredTableRecord> = {}
  for (const key of Object.keys(progress.starredTables || {})) {
    if (!isSafeObjectKey(key)) continue
    const star = getOwn(progress.starredTables, key)
    if (!star) continue
    const withinCutoff = confirmed('table:' + key, star.updatedAt, starCutoff)
    if (options.includeStarred && star.starred === true && withinCutoff) {
      clearedStarredCount += 1
      changed = true
      starredTables[key] = {
        tableId: star.tableId,
        starred: false,
        updatedAt: Math.max(starCutoff ?? effectiveNow, (Number.isFinite(star.updatedAt) ? star.updatedAt : 0) + 1),
      }
    } else {
      starredTables[key] = { ...star }
    }
  }

  if (!changed) {
    return {
      progress,
      clearedSettledCount: 0,
      clearedActiveCount: 0,
      clearedNoteCount: 0,
      clearedStarredCount: 0,
      changed: false,
    }
  }

  const hasStarred = Object.keys(starredQuestions).length > 0
  const hasStarredTables = Object.keys(starredTables).length > 0
  return {
    progress: {
      schemaVersion: progress.schemaVersion === 2 || hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1,
      updatedAt: Math.max(progress.updatedAt || 0, effectiveNow),
      activeRuns,
      settledRuns,
      deletedRunIds,
      ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
      ...(() => {
        const cleaned = cloneAppliedCloudClears(progress.appliedCloudClears)
        return Object.keys(cleaned).length > 0 ? { appliedCloudClears: cleaned } : {}
      })(),
      questionNotes,
      ...(hasStarred ? { starredQuestions } : {}),
      ...(hasStarredTables ? { starredTables } : {}),
      ...(progress.promptTemplate ? { promptTemplate: { ...progress.promptTemplate } } : {}),
    },
    clearedSettledCount,
    clearedActiveCount,
    clearedNoteCount,
    clearedStarredCount,
    changed: true,
  }
}

/**
 * Clears settled/active runs (recording deletion tombstones) and optionally wipes notes
 * and starred flags with bumped LWW timestamps so cloud sync propagates the deletion.
 */
export function clearProgressRecords(
  progress: SyncableProgress,
  options: ClearProgressOptions = {},
  now = Date.now(),
): ClearProgressResult {
  return clearProgressRecordsInternal(progress, options, now, null)
}

/**
 * Clears local runs/notes/starred flags updated at or before `cutoffTimestamp` while preserving
 * newer offline mutations recorded after the user initiated the clear action.
 */
export function clearProgressRecordsUpTo(
  progress: SyncableProgress,
  options: ClearProgressOptions = {},
  cutoffTimestamp = Date.now(),
  scopeCutoffs?: ClearScopeCutoffs,
): ClearProgressResult {
  return clearProgressRecordsInternal(progress, options, cutoffTimestamp, cutoffTimestamp, scopeCutoffs)
}
