import type {
  ActiveRun,
  DraftItem,
  MistakeAnnotation,
  QuestionNoteRecord,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  SyncableProgress,
} from '../types'
import {
  type SanitizeReport,
  createEmptyProgress,
  getOwn,
  isSafeObjectKey,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
} from './progressSanitize'

export {
  type SanitizeReport,
  createEmptyProgress,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
}

function compareStrings(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableJson(item))).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareStrings)
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`
}

function cloneDraftItem(item: DraftItem): DraftItem {
  return {
    ...item,
    selected: [...item.selected],
    excluded: [...item.excluded],
  }
}

function cloneActiveRun(run: ActiveRun): ActiveRun {
  const drafts: Record<number, DraftItem> = {}
  for (const key of Object.keys(run.drafts)) {
    const qid = Number(key)
    const item = Object.prototype.hasOwnProperty.call(run.drafts, key) ? run.drafts[qid] : undefined
    if (item) drafts[qid] = cloneDraftItem(item)
  }
  return {
    ...run,
    questionIds: [...run.questionIds],
    drafts,
  }
}

function cloneMistakeAnnotation(annotation: MistakeAnnotation): MistakeAnnotation {
  return { ...annotation, reasons: [...annotation.reasons], note: annotation.note }
}

function cloneSettledRun(run: SettledRun): SettledRun {
  return {
    ...run,
    questionIds: [...run.questionIds],
    items: run.items.map((item) => ({
      ...item,
      selected: [...item.selected],
      correctOptionIds: [...item.correctOptionIds],
      ...(item.acceptedAnswerSets
        ? { acceptedAnswerSets: item.acceptedAnswerSets.map((s) => [...s]) }
        : {}),
      ...(item.mistakeAnnotation
        ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) }
        : {}),
    })),
  }
}

export function cloneProgress(progress: SyncableProgress): SyncableProgress {
  const activeRuns: Record<string, ActiveRun> = {}
  for (const key of Object.keys(progress.activeRuns || {})) {
    const run = getOwn(progress.activeRuns, key)
    if (run) activeRuns[key] = cloneActiveRun(run)
  }
  const settledRuns: Record<string, SettledRun> = {}
  for (const key of Object.keys(progress.settledRuns || {})) {
    const run = getOwn(progress.settledRuns, key)
    if (run) settledRuns[key] = cloneSettledRun(run)
  }
  const deletedRunIds: Record<string, number> = {}
  for (const key of Object.keys(progress.deletedRunIds || {})) {
    const ts = getOwn(progress.deletedRunIds, key)
    if (typeof ts === 'number') deletedRunIds[key] = ts
  }
  const questionNotes: Record<string, QuestionNoteRecord> = {}
  for (const key of Object.keys(progress.questionNotes || {})) {
    const note = getOwn(progress.questionNotes, key)
    if (note) questionNotes[key] = { ...note }
  }
  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  for (const key of Object.keys(progress.starredQuestions || {})) {
    const star = getOwn(progress.starredQuestions, key)
    if (star) starredQuestions[key] = { ...star }
  }
  const hasStarred = Object.keys(starredQuestions).length > 0
  return {
    schemaVersion: 1,
    updatedAt: progress.updatedAt,
    activeRuns,
    settledRuns,
    deletedRunIds,
    questionNotes,
    ...(hasStarred ? { starredQuestions } : {}),
    ...(progress.promptTemplate ? { promptTemplate: { ...progress.promptTemplate } } : {}),
  }
}

export function canonicalProgressFingerprint(progress: SyncableProgress): string {
  const starred = progress.starredQuestions
  const hasStarred = starred && Object.keys(starred).length > 0
  return stableJson({
    schemaVersion: progress.schemaVersion,
    activeRuns: progress.activeRuns,
    settledRuns: progress.settledRuns,
    deletedRunIds: progress.deletedRunIds,
    questionNotes: progress.questionNotes,
    ...(hasStarred ? { starredQuestions: starred } : {}),
    ...(progress.promptTemplate ? { promptTemplate: progress.promptTemplate } : {}),
  })
}

function resolveNoteTimestamp(item: DraftItem): number {
  if (typeof item.noteUpdatedAt === 'number' && Number.isFinite(item.noteUpdatedAt)) {
    return item.noteUpdatedAt
  }
  return item.note.trim().length > 0 ? item.updatedAt : 0
}

function mergeDraftItem(a: DraftItem | undefined, b: DraftItem | undefined): DraftItem {
  if (!a) return cloneDraftItem(b!)
  if (!b) return cloneDraftItem(a)

  let primary: DraftItem
  let secondary: DraftItem
  if (b.updatedAt !== a.updatedAt) {
    primary = b.updatedAt > a.updatedAt ? b : a
    secondary = primary === b ? a : b
  } else {
    const cmp = compareStrings(
      stableJson({ selected: b.selected, excluded: b.excluded, flagged: Boolean(b.flagged) }),
      stableJson({ selected: a.selected, excluded: a.excluded, flagged: Boolean(a.flagged) }),
    )
    primary = cmp >= 0 ? b : a
    secondary = primary === b ? a : b
  }

  const noteTsA = resolveNoteTimestamp(a)
  const noteTsB = resolveNoteTimestamp(b)
  let winningNote: string
  let winningNoteTs: number
  if (noteTsB !== noteTsA) {
    const noteWinner = noteTsB > noteTsA ? b : a
    winningNote = noteWinner.note
    winningNoteTs = Math.max(noteTsA, noteTsB)
  } else {
    winningNote = compareStrings(b.note, a.note) >= 0 ? b.note : a.note
    winningNoteTs = noteTsA
  }

  const revealed = Boolean(primary.revealed || secondary.revealed)
  const flagged = Boolean(primary.flagged)
  return {
    selected: [...primary.selected],
    excluded: [...primary.excluded],
    note: winningNote,
    ...(winningNoteTs > 0 || a.noteUpdatedAt !== undefined || b.noteUpdatedAt !== undefined
      ? { noteUpdatedAt: winningNoteTs }
      : {}),
    ...(revealed ? { revealed: true } : {}),
    ...(flagged ? { flagged: true } : {}),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeActiveRun(a: ActiveRun, b: ActiveRun): ActiveRun {
  let newer: ActiveRun
  if (b.updatedAt !== a.updatedAt) {
    newer = b.updatedAt > a.updatedAt ? b : a
  } else {
    const metaA = stableJson({
      id: a.id,
      subjectCode: a.subjectCode,
      title: a.title,
      subtitle: a.subtitle,
      scopeKind: a.scopeKind,
      paperYear: a.paperYear ?? '',
      isFullPaper: a.isFullPaper ?? null,
      shuffleQuestions: a.shuffleQuestions ?? null,
      shuffleOptions: a.shuffleOptions ?? null,
      timerLimitSec: a.timerLimitSec ?? null,
      mode: a.mode,
      currentIndex: a.currentIndex,
      questionIds: a.questionIds,
    })
    const metaB = stableJson({
      id: b.id,
      subjectCode: b.subjectCode,
      title: b.title,
      subtitle: b.subtitle,
      scopeKind: b.scopeKind,
      paperYear: b.paperYear ?? '',
      isFullPaper: b.isFullPaper ?? null,
      shuffleQuestions: b.shuffleQuestions ?? null,
      shuffleOptions: b.shuffleOptions ?? null,
      timerLimitSec: b.timerLimitSec ?? null,
      mode: b.mode,
      currentIndex: b.currentIndex,
      questionIds: b.questionIds,
    })
    newer = compareStrings(metaB, metaA) >= 0 ? b : a
  }

  const allDraftKeys = Array.from(
    new Set<number>([
      ...Object.keys(a.drafts).map(Number),
      ...Object.keys(b.drafts).map(Number),
    ]),
  ).sort((x, y) => x - y)

  const drafts: Record<number, DraftItem> = {}
  for (const qid of allDraftKeys) {
    const da = Object.prototype.hasOwnProperty.call(a.drafts, qid) ? a.drafts[qid] : undefined
    const db = Object.prototype.hasOwnProperty.call(b.drafts, qid) ? b.drafts[qid] : undefined
    drafts[qid] = mergeDraftItem(da, db)
  }
  const mergedElapsed = Math.max(a.elapsedMs ?? 0, b.elapsedMs ?? 0)
  return {
    ...newer,
    ...(mergedElapsed > 0 ? { elapsedMs: mergedElapsed } : {}),
    questionIds: [...newer.questionIds],
    drafts,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function settledRunImmutableKey(run: SettledRun): string {
  return stableJson({
    id: run.id,
    subjectCode: run.subjectCode,
    title: run.title,
    subtitle: run.subtitle,
    scopeKind: run.scopeKind,
    paperYear: run.paperYear ?? '',
    isFullPaper: run.isFullPaper ?? null,
    shuffleQuestions: run.shuffleQuestions ?? null,
    shuffleOptions: run.shuffleOptions ?? null,
    elapsedMs: run.elapsedMs ?? null,
    timerLimitSec: run.timerLimitSec ?? null,
    mode: run.mode,
    questionIds: run.questionIds,
    totalScore: run.totalScore,
    maxScore: run.maxScore,
    correctCount: run.correctCount,
    omissionCount: run.omissionCount,
    wrongCount: run.wrongCount,
    skippedCount: run.skippedCount,
    startedAt: run.startedAt,
    settledAt: run.settledAt,
    items: run.items.map((it) => ({
      questionId: it.questionId,
      canonicalId: it.canonicalId,
      selected: it.selected,
      correctOptionIds: it.correctOptionIds,
      acceptedAnswerSets: it.acceptedAnswerSets ?? null,
      outcome: it.outcome,
      earnedScore: it.earnedScore,
      maxScore: it.maxScore,
      note: it.note,
      noteUpdatedAt: it.noteUpdatedAt,
      flagged: Boolean(it.flagged),
    })),
  })
}

function mergeSettledRun(a: SettledRun, b: SettledRun): SettledRun {
  // Official settled answers and the original submission note are immutable.
  // Later review text and structured mistake annotations merge separately.
  let base: SettledRun
  if (a.settledAt !== b.settledAt) {
    base = a.settledAt < b.settledAt ? a : b
  } else {
    base =
      compareStrings(settledRunImmutableKey(a), settledRunImmutableKey(b)) <= 0 ? a : b
  }
  const other = base === a ? b : a
  const otherByQid = new Map<number, SettledItem>(other.items.map((it) => [it.questionId, it]))
  const mergedItems: SettledItem[] = base.items.map((item) => {
    const clonedItem: SettledItem = {
      ...item,
      selected: [...item.selected],
      correctOptionIds: [...item.correctOptionIds],
      ...(item.acceptedAnswerSets
        ? { acceptedAnswerSets: item.acceptedAnswerSets.map((s) => [...s]) }
        : {}),
      ...(item.reviewNote !== undefined ? { reviewNote: item.reviewNote } : {}),
      ...(item.reviewNoteUpdatedAt !== undefined
        ? { reviewNoteUpdatedAt: item.reviewNoteUpdatedAt }
        : {}),
      ...(item.mistakeAnnotation
        ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) }
        : {}),
    }
    const peer = otherByQid.get(item.questionId)
    if (!peer) return clonedItem

    if ((peer.reviewNoteUpdatedAt ?? 0) > (clonedItem.reviewNoteUpdatedAt ?? 0)) {
      clonedItem.reviewNote = peer.reviewNote ?? ''
      clonedItem.reviewNoteUpdatedAt = peer.reviewNoteUpdatedAt
    } else if (
      (peer.reviewNoteUpdatedAt ?? 0) === (clonedItem.reviewNoteUpdatedAt ?? 0) &&
      compareStrings(peer.reviewNote ?? '', clonedItem.reviewNote ?? '') > 0
    ) {
      clonedItem.reviewNote = peer.reviewNote ?? ''
    }

    if (peer.mistakeAnnotation) {
      const peerAnnotation = peer.mistakeAnnotation
      const currentAnnotation = clonedItem.mistakeAnnotation
      if (!currentAnnotation || peerAnnotation.updatedAt > currentAnnotation.updatedAt) {
        clonedItem.mistakeAnnotation = cloneMistakeAnnotation(peerAnnotation)
      } else if (
        peerAnnotation.updatedAt === currentAnnotation.updatedAt &&
        compareStrings(stableJson(peerAnnotation), stableJson(currentAnnotation)) > 0
      ) {
        clonedItem.mistakeAnnotation = cloneMistakeAnnotation(peerAnnotation)
      }
    }
    return clonedItem
  })
  return {
    ...base,
    questionIds: [...base.questionIds],
    items: mergedItems,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeStarredQuestion(
  a: StarredQuestionRecord | undefined,
  b: StarredQuestionRecord | undefined,
): StarredQuestionRecord {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  if (b.updatedAt !== a.updatedAt) {
    return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
  }
  return b.starred ? { ...b } : { ...a }
}

function mergeQuestionNote(
  a: QuestionNoteRecord | undefined,
  b: QuestionNoteRecord | undefined,
): QuestionNoteRecord {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  if (b.updatedAt !== a.updatedAt) {
    return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
  }
  return compareStrings(b.text, a.text) >= 0 ? { ...b } : { ...a }
}

/**
 * Deterministically merges two SyncableProgress snapshots without losing runs or notes.
 * Commutative, associative & idempotent across multi-device merges.
 */
export function mergeProgress(
  local: SyncableProgress,
  remote: SyncableProgress,
): SyncableProgress {
  const deletedKeys = Array.from(
    new Set([
      ...Object.keys(local.deletedRunIds || {}),
      ...Object.keys(remote.deletedRunIds || {}),
    ]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const deletedRunIds: Record<string, number> = {}
  for (const runId of deletedKeys) {
    const localTs = getOwn(local.deletedRunIds, runId)
    const remoteTs = getOwn(remote.deletedRunIds, runId)
    const a = typeof localTs === 'number' && Number.isFinite(localTs) ? localTs : 0
    const b = typeof remoteTs === 'number' && Number.isFinite(remoteTs) ? remoteTs : 0
    deletedRunIds[runId] = Math.max(a, b)
  }

  const settledRuns: Record<string, SettledRun> = {}
  const settledIds = Array.from(
    new Set([
      ...Object.keys(local.settledRuns || {}),
      ...Object.keys(remote.settledRuns || {}),
    ]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const everSettledIds = new Set<string>(settledIds)
  for (const runId of settledIds) {
    const a = getOwn(local.settledRuns, runId)
    const b = getOwn(remote.settledRuns, runId)
    if (!a && !b) continue
    const merged = a && b ? mergeSettledRun(a, b) : cloneSettledRun((a ?? b)!)
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    if (deletedAt > 0) continue
    settledRuns[runId] = merged
  }

  const activeRuns: Record<string, ActiveRun> = {}
  const activeIds = Array.from(
    new Set([
      ...Object.keys(local.activeRuns || {}),
      ...Object.keys(remote.activeRuns || {}),
    ]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  for (const runId of activeIds) {
    // Settled (even if subsequently tombstoned) always wins over active for the same run ID
    if (everSettledIds.has(runId)) continue
    const a = getOwn(local.activeRuns, runId)
    const b = getOwn(remote.activeRuns, runId)
    if (!a && !b) continue
    const merged = a && b ? mergeActiveRun(a, b) : cloneActiveRun((a ?? b)!)
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    if (deletedAt > 0) continue
    activeRuns[runId] = merged
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  const noteKeys = Array.from(
    new Set([
      ...Object.keys(local.questionNotes || {}),
      ...Object.keys(remote.questionNotes || {}),
    ]),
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
    new Set([
      ...Object.keys(local.starredQuestions || {}),
      ...Object.keys(remote.starredQuestions || {}),
    ]),
  )
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  for (const key of starredKeys) {
    const a = getOwn(local.starredQuestions, key)
    const b = getOwn(remote.starredQuestions, key)
    if (!a && !b) continue
    starredQuestions[key] = mergeStarredQuestion(a, b)
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  const aTpl = local.promptTemplate
  const bTpl = remote.promptTemplate
  if (aTpl && bTpl) {
    if (bTpl.updatedAt !== aTpl.updatedAt) {
      promptTemplate = bTpl.updatedAt > aTpl.updatedAt ? { ...bTpl } : { ...aTpl }
    } else {
      promptTemplate =
        compareStrings(bTpl.text, aTpl.text) >= 0 ? { ...bTpl } : { ...aTpl }
    }
  } else if (aTpl || bTpl) {
    promptTemplate = { ...(aTpl ?? bTpl)! }
  }

  return {
    schemaVersion: 1,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
    activeRuns,
    settledRuns,
    deletedRunIds,
    questionNotes,
    ...(Object.keys(starredQuestions).length > 0 ? { starredQuestions } : {}),
    ...(promptTemplate ? { promptTemplate } : {}),
  }
}
