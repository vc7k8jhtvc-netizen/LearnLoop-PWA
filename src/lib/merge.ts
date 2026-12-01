import type {
  ActiveRun,
  DraftItem,
  MistakeAnnotation,
  MistakeReason,
  PracticeMode,
  QuestionNoteRecord,
  QuestionOutcome,
  RunScopeKind,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  SyncableProgress,
} from '../types'
import { isMistakeReason } from './mistakeAnnotations'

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

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function isFiniteNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val)
}

function isNonNegativeNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
}

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((x) => typeof x === 'string')
}

function sanitizeOptionIds(arr: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of arr) {
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function isPositiveIntArray(val: unknown): val is number[] {
  return Array.isArray(val) && val.every((x) => Number.isInteger(x) && x > 0)
}

const VALID_MODES = new Set<PracticeMode>(['exam', 'study'])
const VALID_SCOPES = new Set<RunScopeKind>(['annual', 'kp', 'wrong', 'notes', 'retest', 'search', 'mock', 'adaptive', 'all'])
const VALID_OUTCOMES = new Set<QuestionOutcome>(['correct', 'omission', 'wrong', 'skipped'])
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isSafeObjectKey(key: string): boolean {
  return Boolean(key) && !FORBIDDEN_OBJECT_KEYS.has(key)
}

function getOwn<T>(rec: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!rec || !isSafeObjectKey(key)) return undefined
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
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

export interface SanitizeReport {
  progress: SyncableProgress
  droppedActiveRuns: number
  droppedSettledRuns: number
  droppedNotes: number
  droppedDeletedIds: number
  droppedStarred: number
}

export function createEmptyProgress(): SyncableProgress {
  return {
    schemaVersion: 1,
    updatedAt: 0,
    activeRuns: {},
    settledRuns: {},
    deletedRunIds: {},
    questionNotes: {},
  }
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

function validateDraftItem(raw: unknown): DraftItem | null {
  if (!isPlainObject(raw)) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.excluded)) return null
  if (typeof raw.note !== 'string' || !isNonNegativeNum(raw.updatedAt)) return null
  if (raw.noteUpdatedAt !== undefined && !isNonNegativeNum(raw.noteUpdatedAt)) return null
  if (raw.revealed !== undefined && typeof raw.revealed !== 'boolean') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

  return {
    selected: sanitizeOptionIds(raw.selected),
    excluded: sanitizeOptionIds(raw.excluded),
    note: raw.note,
    ...(raw.noteUpdatedAt !== undefined ? { noteUpdatedAt: raw.noteUpdatedAt } : {}),
    ...(raw.revealed !== undefined ? { revealed: raw.revealed } : {}),
    ...(raw.flagged === true ? { flagged: true } : {}),
    updatedAt: raw.updatedAt,
  }
}

function validateActiveRun(runKey: string, raw: unknown): ActiveRun | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || raw.id !== runKey) return null
  if (typeof raw.subjectCode !== 'string' || !raw.subjectCode) return null
  if (typeof raw.title !== 'string' || typeof raw.subtitle !== 'string') return null
  if (!VALID_SCOPES.has(raw.scopeKind as RunScopeKind)) return null
  if (!VALID_MODES.has(raw.mode as PracticeMode)) return null
  if (!isPositiveIntArray(raw.questionIds) || raw.questionIds.length === 0) return null
  const questionIdSet = new Set(raw.questionIds)
  if (questionIdSet.size !== raw.questionIds.length) return null
  if (
    typeof raw.currentIndex !== 'number' ||
    !Number.isInteger(raw.currentIndex) ||
    raw.currentIndex < 0 ||
    raw.currentIndex >= raw.questionIds.length
  ) {
    return null
  }
  if (!isNonNegativeNum(raw.createdAt) || !isNonNegativeNum(raw.updatedAt)) return null
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) {
    return null
  }
  if (!isPlainObject(raw.drafts)) return null

  const drafts: Record<number, DraftItem> = {}
  for (const [k, v] of Object.entries(raw.drafts)) {
    const qid = Number(k)
    if (!Number.isInteger(qid) || qid <= 0 || String(qid) !== k || !questionIdSet.has(qid)) {
      return null
    }
    const cleanDraft = validateDraftItem(v)
    if (!cleanDraft) return null
    drafts[qid] = cleanDraft
  }

  return {
    id: raw.id,
    subjectCode: raw.subjectCode,
    title: raw.title,
    subtitle: raw.subtitle,
    scopeKind: raw.scopeKind as RunScopeKind,
    ...(typeof raw.paperYear === 'string' && raw.paperYear ? { paperYear: raw.paperYear } : {}),
    ...(typeof raw.isFullPaper === 'boolean' ? { isFullPaper: raw.isFullPaper } : {}),
    ...(typeof raw.shuffleQuestions === 'boolean'
      ? { shuffleQuestions: raw.shuffleQuestions }
      : {}),
    ...(typeof raw.shuffleOptions === 'boolean' ? { shuffleOptions: raw.shuffleOptions } : {}),
    ...(isFiniteNum(raw.elapsedMs) && raw.elapsedMs >= 0 ? { elapsedMs: raw.elapsedMs } : {}),
    ...(isFiniteNum(raw.timerLimitSec) && raw.timerLimitSec >= 0
      ? { timerLimitSec: raw.timerLimitSec }
      : {}),
    mode: raw.mode as PracticeMode,
    questionIds: [...raw.questionIds],
    currentIndex: raw.currentIndex,
    drafts,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
}

const SCORE_EPSILON = 1e-6

function isOutcomeConsistentWithScore(
  outcome: QuestionOutcome,
  selectedCount: number,
  earnedScore: number,
  maxScore: number,
): boolean {
  switch (outcome) {
    case 'correct':
      return selectedCount > 0 && Math.abs(earnedScore - maxScore) <= SCORE_EPSILON
    case 'omission':
      return selectedCount > 0 && earnedScore > 0 && earnedScore < maxScore - SCORE_EPSILON
    case 'wrong':
      return selectedCount > 0 && Math.abs(earnedScore) <= SCORE_EPSILON
    case 'skipped':
      return selectedCount === 0 && Math.abs(earnedScore) <= SCORE_EPSILON
  }
}

function validateMistakeAnnotation(raw: unknown): MistakeAnnotation | undefined {
  if (!isPlainObject(raw)) return undefined
  if (!Array.isArray(raw.reasons) || !raw.reasons.every(isMistakeReason)) return undefined
  if (typeof raw.note !== 'string' || !isFiniteNum(raw.updatedAt) || raw.updatedAt < 0) return undefined
  const reasons = Array.from(new Set(raw.reasons as MistakeReason[])).sort()
  return {
    reasons,
    note: raw.note,
    updatedAt: raw.updatedAt,
  }
}

function validateSettledItem(raw: unknown): SettledItem | null {
  if (!isPlainObject(raw)) return null
  if (!Number.isInteger(raw.questionId) || (raw.questionId as number) <= 0) return null
  if (!Number.isInteger(raw.canonicalId) || (raw.canonicalId as number) <= 0) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.correctOptionIds)) return null
  const selected = sanitizeOptionIds(raw.selected)
  const correctOptionIds = sanitizeOptionIds(raw.correctOptionIds)
  if (correctOptionIds.length === 0) return null
  if (!VALID_OUTCOMES.has(raw.outcome as QuestionOutcome)) return null
  if (
    !isFiniteNum(raw.earnedScore) ||
    raw.earnedScore < 0 ||
    !isFiniteNum(raw.maxScore) ||
    raw.maxScore <= 0 ||
    raw.earnedScore > raw.maxScore + SCORE_EPSILON ||
    !isNonNegativeNum(raw.noteUpdatedAt)
  ) {
    return null
  }
  if (
    !isOutcomeConsistentWithScore(
      raw.outcome as QuestionOutcome,
      selected.length,
      raw.earnedScore,
      raw.maxScore,
    )
  ) {
    return null
  }
  if (typeof raw.note !== 'string') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

  let acceptedAnswerSets: string[][] | undefined
  if (raw.acceptedAnswerSets !== undefined) {
    if (!Array.isArray(raw.acceptedAnswerSets) || !raw.acceptedAnswerSets.every(isStringArray)) {
      return null
    }
    const cleanedSets = raw.acceptedAnswerSets
      .map((s) => sanitizeOptionIds(s))
      .filter((s) => s.length > 0)
    if (cleanedSets.length > 0) {
      acceptedAnswerSets = cleanedSets
    }
  }

  const reviewNote = typeof raw.reviewNote === 'string' ? raw.reviewNote : undefined
  const reviewNoteUpdatedAt =
    reviewNote !== undefined
      ? isNonNegativeNum(raw.reviewNoteUpdatedAt)
        ? raw.reviewNoteUpdatedAt
        : 0
      : undefined
  const mistakeAnnotation = validateMistakeAnnotation(raw.mistakeAnnotation)
  return {
    questionId: raw.questionId as number,
    canonicalId: raw.canonicalId as number,
    selected,
    correctOptionIds,
    ...(acceptedAnswerSets ? { acceptedAnswerSets } : {}),
    outcome: raw.outcome as QuestionOutcome,
    earnedScore: raw.earnedScore,
    maxScore: raw.maxScore,
    note: raw.note,
    noteUpdatedAt: raw.noteUpdatedAt,
    ...(reviewNote !== undefined ? { reviewNote } : {}),
    ...(reviewNoteUpdatedAt !== undefined ? { reviewNoteUpdatedAt } : {}),
    ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
    ...(raw.flagged === true ? { flagged: true } : {}),
  }
}

function validateSettledRun(runKey: string, raw: unknown): SettledRun | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || raw.id !== runKey) return null
  if (typeof raw.subjectCode !== 'string' || !raw.subjectCode) return null
  if (typeof raw.title !== 'string' || typeof raw.subtitle !== 'string') return null
  if (!VALID_SCOPES.has(raw.scopeKind as RunScopeKind)) return null
  if (!VALID_MODES.has(raw.mode as PracticeMode)) return null
  if (!isPositiveIntArray(raw.questionIds) || raw.questionIds.length === 0) return null
  const questionIdSet = new Set(raw.questionIds)
  if (questionIdSet.size !== raw.questionIds.length) return null
  if (!Array.isArray(raw.items) || raw.items.length !== raw.questionIds.length) return null
  if (
    !isFiniteNum(raw.totalScore) ||
    raw.totalScore < 0 ||
    !isFiniteNum(raw.maxScore) ||
    raw.maxScore < 0 ||
    typeof raw.correctCount !== 'number' ||
    !Number.isInteger(raw.correctCount) ||
    raw.correctCount < 0 ||
    typeof raw.omissionCount !== 'number' ||
    !Number.isInteger(raw.omissionCount) ||
    raw.omissionCount < 0 ||
    typeof raw.wrongCount !== 'number' ||
    !Number.isInteger(raw.wrongCount) ||
    raw.wrongCount < 0 ||
    typeof raw.skippedCount !== 'number' ||
    !Number.isInteger(raw.skippedCount) ||
    raw.skippedCount < 0 ||
    !isNonNegativeNum(raw.startedAt) ||
    !isNonNegativeNum(raw.settledAt) ||
    !isNonNegativeNum(raw.updatedAt)
  ) {
    return null
  }
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) {
    return null
  }

  const items: SettledItem[] = []
  const seenItemQids = new Set<number>()
  let sumEarned = 0
  let sumMax = 0
  let actualCorrect = 0
  let actualOmission = 0
  let actualWrong = 0
  let actualSkipped = 0

  for (const rawItem of raw.items) {
    const clean = validateSettledItem(rawItem)
    if (!clean) return null
    if (!questionIdSet.has(clean.questionId) || seenItemQids.has(clean.questionId)) {
      return null
    }
    seenItemQids.add(clean.questionId)
    sumEarned += clean.earnedScore
    sumMax += clean.maxScore
    if (clean.outcome === 'correct') actualCorrect += 1
    else if (clean.outcome === 'omission') actualOmission += 1
    else if (clean.outcome === 'wrong') actualWrong += 1
    else actualSkipped += 1
    items.push(clean)
  }

  if (seenItemQids.size !== questionIdSet.size) return null
  if (
    raw.correctCount !== actualCorrect ||
    raw.omissionCount !== actualOmission ||
    raw.wrongCount !== actualWrong ||
    raw.skippedCount !== actualSkipped
  ) {
    return null
  }
  if (
    Math.abs(raw.totalScore - sumEarned) > SCORE_EPSILON ||
    Math.abs(raw.maxScore - sumMax) > SCORE_EPSILON ||
    raw.totalScore > raw.maxScore + SCORE_EPSILON
  ) {
    return null
  }

  return {
    id: raw.id,
    subjectCode: raw.subjectCode,
    title: raw.title,
    subtitle: raw.subtitle,
    scopeKind: raw.scopeKind as RunScopeKind,
    ...(typeof raw.paperYear === 'string' && raw.paperYear ? { paperYear: raw.paperYear } : {}),
    ...(typeof raw.isFullPaper === 'boolean' ? { isFullPaper: raw.isFullPaper } : {}),
    ...(typeof raw.shuffleQuestions === 'boolean'
      ? { shuffleQuestions: raw.shuffleQuestions }
      : {}),
    ...(typeof raw.shuffleOptions === 'boolean' ? { shuffleOptions: raw.shuffleOptions } : {}),
    ...(isFiniteNum(raw.elapsedMs) && raw.elapsedMs >= 0 ? { elapsedMs: raw.elapsedMs } : {}),
    ...(isFiniteNum(raw.timerLimitSec) && raw.timerLimitSec >= 0
      ? { timerLimitSec: raw.timerLimitSec }
      : {}),
    mode: raw.mode as PracticeMode,
    questionIds: [...raw.questionIds],
    items,
    totalScore: raw.totalScore,
    maxScore: raw.maxScore,
    correctCount: raw.correctCount,
    omissionCount: raw.omissionCount,
    wrongCount: raw.wrongCount,
    skippedCount: raw.skippedCount,
    startedAt: raw.startedAt,
    settledAt: raw.settledAt,
    updatedAt: raw.updatedAt,
  }
}

/**
 * Deeply validates imported or stored SyncableProgress snapshots,
 * quarantining malformed runs/notes instead of letting corrupt entries crash the UI.
 */
export function sanitizeProgressWithReport(raw: unknown): SanitizeReport {
  if (!isPlainObject(raw)) {
    throw new Error('导入文件格式无效：不是 JSON 对象')
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`不支持的备份版本：${String(raw.schemaVersion ?? '未知')}`)
  }

  let droppedActiveRuns = 0
  let droppedSettledRuns = 0
  let droppedNotes = 0
  let droppedDeletedIds = 0
  let droppedStarred = 0

  const activeRuns: Record<string, ActiveRun> = {}
  if (isPlainObject(raw.activeRuns)) {
    for (const [key, val] of Object.entries(raw.activeRuns)) {
      const clean = isSafeObjectKey(key) ? validateActiveRun(key, val) : null
      if (clean) activeRuns[key] = clean
      else droppedActiveRuns += 1
    }
  } else if (raw.activeRuns !== undefined) {
    droppedActiveRuns += 1
  }

  const settledRuns: Record<string, SettledRun> = {}
  if (isPlainObject(raw.settledRuns)) {
    for (const [key, val] of Object.entries(raw.settledRuns)) {
      const clean = isSafeObjectKey(key) ? validateSettledRun(key, val) : null
      if (clean) settledRuns[key] = clean
      else droppedSettledRuns += 1
    }
  } else if (raw.settledRuns !== undefined) {
    droppedSettledRuns += 1
  }

  const deletedRunIds: Record<string, number> = {}
  if (isPlainObject(raw.deletedRunIds)) {
    for (const [key, val] of Object.entries(raw.deletedRunIds)) {
      if (isSafeObjectKey(key) && isFiniteNum(val) && val >= 0) {
        deletedRunIds[key] = val
      } else {
        droppedDeletedIds += 1
      }
    }
  } else if (raw.deletedRunIds !== undefined) {
    droppedDeletedIds += 1
  }

  // Normalize cross-collection runId conflicts: deletedRunIds > settledRuns > activeRuns
  for (const runId of Object.keys(deletedRunIds)) {
    if (Object.prototype.hasOwnProperty.call(settledRuns, runId)) {
      delete settledRuns[runId]
    }
    if (Object.prototype.hasOwnProperty.call(activeRuns, runId)) {
      delete activeRuns[runId]
    }
  }
  for (const runId of Object.keys(settledRuns)) {
    if (Object.prototype.hasOwnProperty.call(activeRuns, runId)) {
      delete activeRuns[runId]
    }
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  if (isPlainObject(raw.questionNotes)) {
    for (const [key, val] of Object.entries(raw.questionNotes)) {
      if (
        isSafeObjectKey(key) &&
        isPlainObject(val) &&
        Number.isInteger(val.canonicalId) &&
        (val.canonicalId as number) > 0 &&
        key === String(val.canonicalId) &&
        typeof val.text === 'string' &&
        isNonNegativeNum(val.updatedAt)
      ) {
        questionNotes[key] = {
          canonicalId: val.canonicalId as number,
          text: val.text,
          updatedAt: val.updatedAt,
        }
      } else {
        droppedNotes += 1
      }
    }
  } else if (raw.questionNotes !== undefined) {
    droppedNotes += 1
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  if (isPlainObject(raw.starredQuestions)) {
    for (const [key, val] of Object.entries(raw.starredQuestions)) {
      if (
        isSafeObjectKey(key) &&
        isPlainObject(val) &&
        Number.isInteger(val.canonicalId) &&
        (val.canonicalId as number) > 0 &&
        key === String(val.canonicalId) &&
        typeof val.starred === 'boolean' &&
        isNonNegativeNum(val.updatedAt)
      ) {
        starredQuestions[key] = {
          canonicalId: val.canonicalId as number,
          starred: val.starred,
          updatedAt: val.updatedAt,
        }
      } else {
        droppedStarred += 1
      }
    }
  } else if (raw.starredQuestions !== undefined) {
    droppedStarred += 1
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  if (isPlainObject(raw.promptTemplate) && typeof raw.promptTemplate.text === 'string') {
    promptTemplate = {
      text: raw.promptTemplate.text,
      updatedAt: isNonNegativeNum(raw.promptTemplate.updatedAt) ? raw.promptTemplate.updatedAt : 0,
    }
  }

  return {
    progress: {
      schemaVersion: 1,
      updatedAt: isNonNegativeNum(raw.updatedAt) ? raw.updatedAt : Date.now(),
      activeRuns,
      settledRuns,
      deletedRunIds,
      questionNotes,
      ...(Object.keys(starredQuestions).length > 0 ? { starredQuestions } : {}),
      ...(promptTemplate ? { promptTemplate } : {}),
    },
    droppedActiveRuns,
    droppedSettledRuns,
    droppedNotes,
    droppedDeletedIds,
    droppedStarred,
  }
}

export function sanitizeImportedProgress(raw: unknown): SyncableProgress {
  return sanitizeProgressWithReport(raw).progress
}
