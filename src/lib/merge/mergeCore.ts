import type {
  ActiveRun,
  QuestionNoteRecord,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { abandonActiveRunMarker, getOwn, hasSubjectiveProgressData, isSafeObjectKey } from '../progressSanitize'
import { mergeActiveRun, mergeQuestionNote, mergeSettledRun, mergeStarredQuestion, mergeStarredTable } from './crdtRuns'
import { cloneActiveRun, cloneAppliedCloudClears, cloneSettledRun, compareStrings, stableJson } from './fingerprint'
import { restoredDraftId } from './abandonRun'

/**
 * Deterministically merges two SyncableProgress snapshots without losing runs or notes.
 * Commutative, associative & idempotent across multi-device merges.
 */
export function mergeProgress(local: SyncableProgress, remote: SyncableProgress): SyncableProgress {
  const deletedKeys = Array.from(
    new Set([...Object.keys(local.deletedRunIds || {}), ...Object.keys(remote.deletedRunIds || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const deletedRunIds: Record<string, number> = {}
  for (const runId of deletedKeys) {
    const localTs = getOwn(local.deletedRunIds, runId)
    const remoteTs = getOwn(remote.deletedRunIds, runId)
    const a = typeof localTs === 'number' && Number.isFinite(localTs) ? localTs : 0
    const b = typeof remoteTs === 'number' && Number.isFinite(remoteTs) ? remoteTs : 0
    const deletedAt = Math.max(a, b)
    if (deletedAt > 0) {
      deletedRunIds[runId] = deletedAt
    }
  }

  const restoredKeys = Array.from(
    new Set([...Object.keys(local.restoredRunIds || {}), ...Object.keys(remote.restoredRunIds || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const restoredRunIds: Record<string, number> = {}
  for (const runId of restoredKeys) {
    const localTs = getOwn(local.restoredRunIds, runId)
    const remoteTs = getOwn(remote.restoredRunIds, runId)
    // A restoration marker only counts alongside the settled content it restores.
    // Orphan markers (e.g. after the run was deleted again or from damaged imports)
    // must not resurrect content arriving from another snapshot, otherwise binary
    // merging stops being associative.
    const a = typeof localTs === 'number' && Number.isFinite(localTs) && getOwn(local.settledRuns, runId) ? localTs : 0
    const b =
      typeof remoteTs === 'number' && Number.isFinite(remoteTs) && getOwn(remote.settledRuns, runId) ? remoteTs : 0
    const restoredAt = Math.max(a, b)
    if (restoredAt > 0) {
      restoredRunIds[runId] = restoredAt
    }
  }

  const settledRuns: Record<string, SettledRun> = {}
  const settledIds = Array.from(
    new Set([...Object.keys(local.settledRuns || {}), ...Object.keys(remote.settledRuns || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const everSettledIds = new Set<string>(settledIds)
  for (const runId of settledIds) {
    const a = getOwn(local.settledRuns, runId)
    const b = getOwn(remote.settledRuns, runId)
    if (!a && !b) continue
    // A snapshot that carries a restoration marker is authoritative for that run's
    // content: restoration is a lifecycle event, not a field-level edit. When two
    // live copies disagree, the newer restoration wins outright and a tie merges
    // field-wise; copies without a marker never merge into a restored one. Otherwise
    // a tombstone sitting between two restorations would make the result depend on
    // which pair merged first (breaking associativity).
    const aRestoredAt = a ? (getOwn(local.restoredRunIds, runId) ?? 0) : 0
    const bRestoredAt = b ? (getOwn(remote.restoredRunIds, runId) ?? 0) : 0
    let merged: SettledRun
    if (a && b) {
      if (aRestoredAt > bRestoredAt) merged = cloneSettledRun(a)
      else if (bRestoredAt > aRestoredAt) merged = cloneSettledRun(b)
      else merged = mergeSettledRun(a, b)
    } else {
      merged = cloneSettledRun((a ?? b)!)
    }
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (deletedAt > 0 && deletedAt >= restoredAt) continue
    settledRuns[runId] = merged
  }
  for (const runId of Object.keys(restoredRunIds)) {
    if (!getOwn(settledRuns, runId)) delete restoredRunIds[runId]
  }

  const activeRuns: Record<string, ActiveRun> = {}
  const activeIds = Array.from(
    new Set([...Object.keys(local.activeRuns || {}), ...Object.keys(remote.activeRuns || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const appliedCloudClears = cloneAppliedCloudClears(local.appliedCloudClears, remote.appliedCloudClears)
  for (const runId of activeIds) {
    // Settled (even if subsequently tombstoned) always wins over active for the same run ID
    if (everSettledIds.has(runId)) continue
    const a = getOwn(local.activeRuns, runId)
    const b = getOwn(remote.activeRuns, runId)
    if (!a && !b) continue
    const merged = a && b ? mergeActiveRun(a, b) : cloneActiveRun((a ?? b)!)
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (restoredAt > 0 || (deletedAt > 0 && deletedAt >= restoredAt)) continue
    if (getOwn(appliedCloudClears, abandonActiveRunMarker(runId))) {
      if (!merged.backupRestoreAt) continue
      const id = restoredDraftId(runId, merged.backupRestoreAt)
      if (
        everSettledIds.has(id) ||
        getOwn(deletedRunIds, id) ||
        getOwn(restoredRunIds, id) ||
        getOwn(appliedCloudClears, abandonActiveRunMarker(id))
      )
        continue
      merged.id = id
      delete merged.backupRestoreAt
    }
    const prior = getOwn(activeRuns, merged.id)
    activeRuns[merged.id] = prior && stableJson(prior) !== stableJson(merged) ? mergeActiveRun(prior, merged) : merged
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  const noteKeys = Array.from(
    new Set([...Object.keys(local.questionNotes || {}), ...Object.keys(remote.questionNotes || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  for (const key of noteKeys) {
    const a = getOwn(local.questionNotes, key)
    const b = getOwn(remote.questionNotes, key)
    if (!a && !b) continue
    questionNotes[key] = mergeQuestionNote(a, b)
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  const starredKeys = Array.from(
    new Set([...Object.keys(local.starredQuestions || {}), ...Object.keys(remote.starredQuestions || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  for (const key of starredKeys) {
    const a = getOwn(local.starredQuestions, key)
    const b = getOwn(remote.starredQuestions, key)
    if (!a && !b) continue
    starredQuestions[key] = mergeStarredQuestion(a, b)
  }

  const starredTables: Record<string, StarredTableRecord> = {}
  const starredTableKeys = Array.from(
    new Set([...Object.keys(local.starredTables || {}), ...Object.keys(remote.starredTables || {})]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  for (const key of starredTableKeys) {
    const a = getOwn(local.starredTables, key)
    const b = getOwn(remote.starredTables, key)
    if (!a && !b) continue
    starredTables[key] = mergeStarredTable(a, b)
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  const aTpl = local.promptTemplate
  const bTpl = remote.promptTemplate
  if (aTpl && bTpl) {
    if (bTpl.updatedAt !== aTpl.updatedAt) {
      promptTemplate = bTpl.updatedAt > aTpl.updatedAt ? { ...bTpl } : { ...aTpl }
    } else {
      promptTemplate = compareStrings(bTpl.text, aTpl.text) >= 0 ? { ...bTpl } : { ...aTpl }
    }
  } else if (aTpl || bTpl) {
    promptTemplate = { ...(aTpl ?? bTpl)! }
  }

  const schemaVersion: 1 | 2 =
    local.schemaVersion === 2 || remote.schemaVersion === 2 || hasSubjectiveProgressData(activeRuns, settledRuns)
      ? 2
      : 1
  return {
    schemaVersion,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
    activeRuns,
    settledRuns,
    deletedRunIds,
    ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
    ...(Object.keys(appliedCloudClears).length > 0 ? { appliedCloudClears } : {}),
    questionNotes,
    ...(Object.keys(starredQuestions).length > 0 ? { starredQuestions } : {}),
    ...(Object.keys(starredTables).length > 0 ? { starredTables } : {}),
    ...(promptTemplate ? { promptTemplate } : {}),
  }
}
