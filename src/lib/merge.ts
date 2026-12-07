import type {
  ActiveRun,
  DraftItem,
  GradingStatus,
  MistakeAnnotation,
  QuestionNoteRecord,
  QuestionOutcome,
  RubricHitState,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../types'
import {
  type SanitizeReport,
  abandonActiveRunMarker,
  countDroppedSanitizeEntries,
  createEmptyProgress,
  getOwn,
  hasSubjectiveProgressData,
  isSafeObjectKey,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
} from './progressSanitize'
import { recomputeSettledRunTotals } from './runBuilder'
import { isSubjectiveSettledItem } from './scoring'

export {
  type SanitizeReport,
  countDroppedSanitizeEntries,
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

const GRADING_STATUS_RANK: Record<GradingStatus, number> = {
  auto: 0,
  pending: 1,
  ai_assisted: 2,
  self: 3,
}

interface SubjectiveGradeBundle {
  gradingStatus?: GradingStatus
  rubricScores?: Record<string, RubricHitState>
  manualScoreOverride?: number
  selfGradedAt?: number
  aiComment?: string
  earnedScore?: number
  outcome?: QuestionOutcome
}

function compareGradeBundles(a: SubjectiveGradeBundle, b: SubjectiveGradeBundle): number {
  const tsDiff = (a.selfGradedAt ?? -1) - (b.selfGradedAt ?? -1)
  if (tsDiff !== 0) return tsDiff
  const rankA = a.gradingStatus ? GRADING_STATUS_RANK[a.gradingStatus] : 0
  const rankB = b.gradingStatus ? GRADING_STATUS_RANK[b.gradingStatus] : 0
  if (rankA !== rankB) return rankA - rankB
  const ovA = a.manualScoreOverride ?? -1
  const ovB = b.manualScoreOverride ?? -1
  if (ovA !== ovB) return ovA - ovB
  const commentDiff = Number(Boolean(a.aiComment)) - Number(Boolean(b.aiComment))
  if (commentDiff !== 0) return commentDiff
  const rubricCountA = a.rubricScores ? Object.keys(a.rubricScores).length : 0
  const rubricCountB = b.rubricScores ? Object.keys(b.rubricScores).length : 0
  if (rubricCountA !== rubricCountB) return rubricCountA - rubricCountB
  return compareStrings(stableJson(a), stableJson(b))
}

function hasDraftGradeBundle(item: DraftItem): boolean {
  return (
    item.gradingStatus !== undefined ||
    item.rubricScores !== undefined ||
    item.manualScoreOverride !== undefined ||
    item.selfGradedAt !== undefined ||
    item.aiComment !== undefined
  )
}

function cloneRubricScores(scores?: Record<string, RubricHitState>): Record<string, RubricHitState> | undefined {
  if (!scores) return undefined
  const keys = Object.keys(scores).filter(isSafeObjectKey).sort(compareStrings)
  if (keys.length === 0) return undefined
  const out: Record<string, RubricHitState> = {}
  for (const k of keys) out[k] = scores[k]
  return out
}

function cloneAppliedCloudClears(...sources: Array<Record<string, true> | undefined>): Record<string, true> {
  const keys = Array.from(new Set(sources.flatMap((src) => (src ? Object.keys(src) : []))))
    .filter(isSafeObjectKey)
    .sort(compareStrings)
  const out: Record<string, true> = {}
  for (const key of keys) {
    if (sources.some((src) => getOwn(src, key) === true)) {
      out[key] = true
    }
  }
  return out
}

function cloneDraftItem(item: DraftItem): DraftItem {
  const rubricScores = cloneRubricScores(item.rubricScores)
  const copy: DraftItem = {
    ...item,
    selected: [...item.selected],
    excluded: [...item.excluded],
  }
  if (rubricScores) {
    copy.rubricScores = rubricScores
  } else {
    delete copy.rubricScores
  }
  return copy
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
      ...(item.acceptedAnswerSets ? { acceptedAnswerSets: item.acceptedAnswerSets.map((s) => [...s]) } : {}),
      ...(item.rubricScores ? { rubricScores: cloneRubricScores(item.rubricScores) } : {}),
      ...(item.mistakeAnnotation ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) } : {}),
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
  const restoredRunIds: Record<string, number> = {}
  for (const key of Object.keys(progress.restoredRunIds || {})) {
    const ts = getOwn(progress.restoredRunIds, key)
    if (typeof ts === 'number') restoredRunIds[key] = ts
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
  const starredTables: Record<string, StarredTableRecord> = {}
  for (const key of Object.keys(progress.starredTables || {})) {
    const star = getOwn(progress.starredTables, key)
    if (star) starredTables[key] = { ...star }
  }
  const hasStarredTables = Object.keys(starredTables).length > 0
  const schemaVersion: 1 | 2 =
    progress.schemaVersion === 2 || hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1
  return {
    schemaVersion,
    updatedAt: progress.updatedAt,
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
  }
}

export function canonicalProgressFingerprint(progress: SyncableProgress): string {
  const starred = progress.starredQuestions
  const hasStarred = starred && Object.keys(starred).length > 0
  const starredTables = progress.starredTables
  const hasStarredTables = starredTables && Object.keys(starredTables).length > 0
  return stableJson({
    schemaVersion: progress.schemaVersion,
    activeRuns: progress.activeRuns,
    settledRuns: progress.settledRuns,
    deletedRunIds: progress.deletedRunIds,
    ...(progress.restoredRunIds && Object.keys(progress.restoredRunIds).length > 0
      ? { restoredRunIds: progress.restoredRunIds }
      : {}),
    ...(progress.appliedCloudClears && Object.keys(progress.appliedCloudClears).length > 0
      ? { appliedCloudClears: progress.appliedCloudClears }
      : {}),
    questionNotes: progress.questionNotes,
    ...(hasStarred ? { starredQuestions: starred } : {}),
    ...(hasStarredTables ? { starredTables } : {}),
    ...(progress.promptTemplate ? { promptTemplate: progress.promptTemplate } : {}),
  })
}

function resolveNoteTimestamp(item: DraftItem): number {
  if (typeof item.noteUpdatedAt === 'number' && Number.isFinite(item.noteUpdatedAt)) {
    return item.noteUpdatedAt
  }
  return item.note.trim().length > 0 ? item.updatedAt : 0
}

function resolveTextAnswerTimestamp(item: DraftItem): number {
  if (typeof item.textAnswerUpdatedAt === 'number' && Number.isFinite(item.textAnswerUpdatedAt)) {
    return item.textAnswerUpdatedAt
  }
  return item.textAnswer !== undefined ? item.updatedAt : 0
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
      stableJson({
        selected: b.selected,
        excluded: b.excluded,
        flagged: Boolean(b.flagged),
      }),
      stableJson({
        selected: a.selected,
        excluded: a.excluded,
        flagged: Boolean(a.flagged),
      }),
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

  let gradeWinner: DraftItem | null = null
  if (hasDraftGradeBundle(a) || hasDraftGradeBundle(b)) {
    const bundleA: SubjectiveGradeBundle = {
      gradingStatus: a.gradingStatus,
      rubricScores: cloneRubricScores(a.rubricScores),
      manualScoreOverride: a.manualScoreOverride,
      selfGradedAt: a.selfGradedAt,
      aiComment: a.aiComment,
    }
    const bundleB: SubjectiveGradeBundle = {
      gradingStatus: b.gradingStatus,
      rubricScores: cloneRubricScores(b.rubricScores),
      manualScoreOverride: b.manualScoreOverride,
      selfGradedAt: b.selfGradedAt,
      aiComment: b.aiComment,
    }
    gradeWinner = compareGradeBundles(bundleB, bundleA) >= 0 ? b : a
  }
  const winningRubric = gradeWinner ? cloneRubricScores(gradeWinner.rubricScores) : undefined
  const hasTextA = a.textAnswer !== undefined
  const hasTextB = b.textAnswer !== undefined
  const hasTextAnswer = hasTextA || hasTextB
  let winningTextAnswer: string | undefined
  let winningTextTs = 0
  if (hasTextA && hasTextB) {
    const textTsA = resolveTextAnswerTimestamp(a)
    const textTsB = resolveTextAnswerTimestamp(b)
    if (textTsB !== textTsA) {
      winningTextAnswer = textTsB > textTsA ? b.textAnswer : a.textAnswer
      winningTextTs = Math.max(textTsA, textTsB)
    } else {
      winningTextAnswer = compareStrings(b.textAnswer!, a.textAnswer!) >= 0 ? b.textAnswer : a.textAnswer
      winningTextTs = textTsA
    }
  } else if (hasTextA) {
    winningTextAnswer = a.textAnswer
    winningTextTs = resolveTextAnswerTimestamp(a)
  } else if (hasTextB) {
    winningTextAnswer = b.textAnswer
    winningTextTs = resolveTextAnswerTimestamp(b)
  }

  const revealed = Boolean(primary.revealed || secondary.revealed)
  const flagged = Boolean(primary.flagged)
  return {
    selected: [...primary.selected],
    excluded: [...primary.excluded],
    ...(hasTextAnswer && winningTextAnswer !== undefined ? { textAnswer: winningTextAnswer } : {}),
    ...(hasTextAnswer &&
    (winningTextTs > 0 || a.textAnswerUpdatedAt !== undefined || b.textAnswerUpdatedAt !== undefined)
      ? { textAnswerUpdatedAt: winningTextTs }
      : {}),
    ...(winningRubric ? { rubricScores: winningRubric } : {}),
    ...(gradeWinner?.manualScoreOverride !== undefined ? { manualScoreOverride: gradeWinner.manualScoreOverride } : {}),
    ...(gradeWinner?.gradingStatus !== undefined ? { gradingStatus: gradeWinner.gradingStatus } : {}),
    ...(gradeWinner?.selfGradedAt !== undefined ? { selfGradedAt: gradeWinner.selfGradedAt } : {}),
    ...(gradeWinner?.aiComment !== undefined ? { aiComment: gradeWinner.aiComment } : {}),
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

  const allowedQuestionIds = new Set(newer.questionIds)
  const allDraftKeys = Array.from(
    new Set<number>([...Object.keys(a.drafts).map(Number), ...Object.keys(b.drafts).map(Number)]),
  )
    .filter((qid) => allowedQuestionIds.has(qid))
    .sort((x, y) => x - y)

  const drafts: Record<number, DraftItem> = {}
  for (const qid of allDraftKeys) {
    const da = Object.prototype.hasOwnProperty.call(a.drafts, qid) ? a.drafts[qid] : undefined
    const db = Object.prototype.hasOwnProperty.call(b.drafts, qid) ? b.drafts[qid] : undefined
    drafts[qid] = mergeDraftItem(da, db)
  }
  const mergedElapsed = Math.max(a.elapsedMs ?? 0, b.elapsedMs ?? 0)
  const mergedRun: ActiveRun = {
    ...newer,
    questionIds: [...newer.questionIds],
    drafts,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
  if (
    (a.currentIndexUpdatedAt !== undefined || b.currentIndexUpdatedAt !== undefined) &&
    a.questionIds.length === b.questionIds.length &&
    a.questionIds.every((id, index) => id === b.questionIds[index])
  ) {
    const aTime = a.currentIndexUpdatedAt ?? a.updatedAt
    const bTime = b.currentIndexUpdatedAt ?? b.updatedAt
    mergedRun.currentIndex =
      aTime === bTime ? Math.max(a.currentIndex, b.currentIndex) : aTime > bTime ? a.currentIndex : b.currentIndex
    mergedRun.currentIndexUpdatedAt = Math.max(aTime, bTime)
  }
  if (mergedElapsed > 0) {
    mergedRun.elapsedMs = mergedElapsed
  } else {
    delete mergedRun.elapsedMs
  }
  return mergedRun
}

function settledRunImmutableKey(run: SettledRun): string {
  const hasSubjective = run.items.some((it) => isSubjectiveSettledItem(it))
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
    ...(hasSubjective
      ? { maxScore: run.maxScore }
      : {
          totalScore: run.totalScore,
          maxScore: run.maxScore,
          correctCount: run.correctCount,
          omissionCount: run.omissionCount,
          wrongCount: run.wrongCount,
          skippedCount: run.skippedCount,
        }),
    startedAt: run.startedAt,
    settledAt: run.settledAt,
    items: run.items.map((it) => {
      if (isSubjectiveSettledItem(it)) {
        return {
          questionId: it.questionId,
          canonicalId: it.canonicalId,
          questionType: 'short_answer',
          textAnswer: it.textAnswer ?? '',
          maxScore: it.maxScore,
          note: it.note,
          noteUpdatedAt: it.noteUpdatedAt,
          flagged: Boolean(it.flagged),
        }
      }
      return {
        questionId: it.questionId,
        canonicalId: it.canonicalId,
        questionType: it.questionType ?? null,
        selected: it.selected,
        correctOptionIds: it.correctOptionIds,
        acceptedAnswerSets: it.acceptedAnswerSets ?? null,
        outcome: it.outcome,
        earnedScore: it.earnedScore,
        maxScore: it.maxScore,
        note: it.note,
        noteUpdatedAt: it.noteUpdatedAt,
        flagged: Boolean(it.flagged),
      }
    }),
  })
}

function mergeSettledRun(a: SettledRun, b: SettledRun): SettledRun {
  // Official settled answers and the original submission note are immutable.
  // Later review text and structured mistake annotations merge separately.
  let base: SettledRun
  if (a.settledAt !== b.settledAt) {
    base = a.settledAt < b.settledAt ? a : b
  } else {
    base = compareStrings(settledRunImmutableKey(a), settledRunImmutableKey(b)) <= 0 ? a : b
  }
  const other = base === a ? b : a
  const otherByQid = new Map<number, SettledItem>(other.items.map((it) => [it.questionId, it]))
  const mergedItems: SettledItem[] = base.items.map((item) => {
    const clonedItem: SettledItem = {
      ...item,
      selected: [...item.selected],
      correctOptionIds: [...item.correctOptionIds],
      ...(item.acceptedAnswerSets ? { acceptedAnswerSets: item.acceptedAnswerSets.map((s) => [...s]) } : {}),
      ...(item.rubricScores ? { rubricScores: cloneRubricScores(item.rubricScores) } : {}),
      ...(item.reviewNote !== undefined ? { reviewNote: item.reviewNote } : {}),
      ...(item.reviewNoteUpdatedAt !== undefined ? { reviewNoteUpdatedAt: item.reviewNoteUpdatedAt } : {}),
      ...(item.mistakeAnnotation ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) } : {}),
    }
    const peer = otherByQid.get(item.questionId)
    if (!peer) return clonedItem

    if (isSubjectiveSettledItem(clonedItem) && isSubjectiveSettledItem(peer)) {
      clonedItem.gradingStatus = clonedItem.gradingStatus ?? 'pending'
      const curBundle: SubjectiveGradeBundle = {
        gradingStatus: clonedItem.gradingStatus ?? 'pending',
        rubricScores: cloneRubricScores(clonedItem.rubricScores),
        manualScoreOverride: clonedItem.manualScoreOverride,
        selfGradedAt: clonedItem.selfGradedAt,
        aiComment: clonedItem.aiComment,
        earnedScore: clonedItem.earnedScore,
        outcome: clonedItem.outcome,
      }
      const peerBundle: SubjectiveGradeBundle = {
        gradingStatus: peer.gradingStatus ?? 'pending',
        rubricScores: cloneRubricScores(peer.rubricScores),
        manualScoreOverride: peer.manualScoreOverride,
        selfGradedAt: peer.selfGradedAt,
        aiComment: peer.aiComment,
        earnedScore: peer.earnedScore,
        outcome: peer.outcome,
      }
      if (compareGradeBundles(peerBundle, curBundle) > 0) {
        clonedItem.gradingStatus = peer.gradingStatus ?? 'pending'
        const nextRubric = cloneRubricScores(peer.rubricScores)
        if (nextRubric) clonedItem.rubricScores = nextRubric
        else delete clonedItem.rubricScores
        if (peer.manualScoreOverride !== undefined) clonedItem.manualScoreOverride = peer.manualScoreOverride
        else delete clonedItem.manualScoreOverride
        if (peer.selfGradedAt !== undefined) clonedItem.selfGradedAt = peer.selfGradedAt
        else delete clonedItem.selfGradedAt
        if (peer.aiComment !== undefined) clonedItem.aiComment = peer.aiComment
        else delete clonedItem.aiComment
        clonedItem.earnedScore = peer.earnedScore
        clonedItem.outcome = peer.outcome
      }
    }

    if ((peer.reviewNoteUpdatedAt ?? 0) > (clonedItem.reviewNoteUpdatedAt ?? 0)) {
      clonedItem.reviewNote = peer.reviewNote ?? ''
      clonedItem.reviewNoteUpdatedAt = peer.reviewNoteUpdatedAt
    } else if (
      (peer.reviewNoteUpdatedAt ?? 0) === (clonedItem.reviewNoteUpdatedAt ?? 0) &&
      compareStrings(peer.reviewNote ?? '', clonedItem.reviewNote ?? '') > 0
    ) {
      clonedItem.reviewNote = peer.reviewNote ?? ''
    }

    if (typeof clonedItem.reviewNoteUpdatedAt !== 'number' || clonedItem.reviewNoteUpdatedAt <= 0) {
      delete clonedItem.reviewNoteUpdatedAt
      if (clonedItem.reviewNote === '') delete clonedItem.reviewNote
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
  const hasSubjective = mergedItems.some((it) => isSubjectiveSettledItem(it))
  if (!hasSubjective) {
    return {
      ...base,
      questionIds: [...base.questionIds],
      items: mergedItems,
      updatedAt: Math.max(a.updatedAt, b.updatedAt),
    }
  }
  const totals = recomputeSettledRunTotals(mergedItems)
  const mergedRun: SettledRun = {
    ...base,
    questionIds: [...base.questionIds],
    items: mergedItems,
    totalScore: totals.totalScore,
    maxScore: totals.maxScore,
    correctCount: totals.correctCount,
    omissionCount: totals.omissionCount,
    wrongCount: totals.wrongCount,
    skippedCount: totals.skippedCount,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
  if (totals.pendingCount > 0) mergedRun.pendingCount = totals.pendingCount
  else delete mergedRun.pendingCount
  return mergedRun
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

function mergeStarredTable(a: StarredTableRecord | undefined, b: StarredTableRecord | undefined): StarredTableRecord {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  if (b.updatedAt !== a.updatedAt) {
    return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
  }
  return b.starred ? { ...b } : { ...a }
}

/**
 * One-time migration from legacy LocalSettings.starredTableIds into SyncableProgress.starredTables.
 */
export function migrateLegacyStarredTables(
  progress: SyncableProgress,
  legacyTableIds: readonly string[] | undefined,
  now = Date.now(),
): { progress: SyncableProgress; migratedCount: number } {
  if (!legacyTableIds || legacyTableIds.length === 0) {
    return { progress, migratedCount: 0 }
  }
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const nextStarredTables: Record<string, StarredTableRecord> = { ...(progress.starredTables ?? {}) }
  let totalCount = Object.keys(nextStarredTables).length
  let migratedCount = 0
  for (const rawId of legacyTableIds) {
    if (totalCount >= 500) break
    if (typeof rawId !== 'string') continue
    const tableId = rawId.trim()
    if (!tableId || tableId.length > 160 || !isSafeObjectKey(tableId)) continue
    if (getOwn(nextStarredTables, tableId) !== undefined) continue
    nextStarredTables[tableId] = {
      tableId,
      starred: true,
      updatedAt: effectiveNow,
    }
    totalCount += 1
    migratedCount += 1
  }
  if (migratedCount === 0) {
    return { progress, migratedCount: 0 }
  }
  return {
    progress: {
      ...progress,
      updatedAt: Math.max(progress.updatedAt, effectiveNow),
      starredTables: nextStarredTables,
    },
    migratedCount,
  }
}

function mergeQuestionNote(a: QuestionNoteRecord | undefined, b: QuestionNoteRecord | undefined): QuestionNoteRecord {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  if (b.updatedAt !== a.updatedAt) {
    return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
  }
  return compareStrings(b.text, a.text) >= 0 ? { ...b } : { ...a }
}

export interface RestoreProgressReport {
  progress: SyncableProgress
  importedSettledCount: number
  restoredSettledCount: number
  skippedSettledCount: number
  importedActiveCount: number
  restoredActiveCount: number
  skippedActiveCount: number
  importedNoteCount: number
  restoredNoteCount: number
  skippedNoteCount: number
  importedStarredCount: number
  restoredStarredCount: number
  skippedStarredCount: number
}

/**
 * Explicit user backup restore. Unlike cloud CRDT merge, this intentionally revives
 * tombstoned records while assigning fresh run IDs so the old deletion tombstones
 * cannot immediately suppress the recovered history again.
 */
export function restoreProgressFromBackup(
  current: SyncableProgress,
  imported: SyncableProgress,
  now = Date.now(),
): RestoreProgressReport {
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const occupiedRunIds = new Set<string>([
    ...Object.keys(current.activeRuns),
    ...Object.keys(current.settledRuns),
    ...Object.keys(current.deletedRunIds),
  ])
  let restoreSequence = 0
  const newRestoredId = (baseId: string) => {
    let candidate = `${baseId}-restored-${effectiveNow}`
    while (!isSafeObjectKey(candidate) || occupiedRunIds.has(candidate)) {
      restoreSequence += 1
      candidate = `${baseId}-restored-${effectiveNow}-${restoreSequence}`
    }
    occupiedRunIds.add(candidate)
    return candidate
  }

  const settledContent = new Map(
    Object.values(current.settledRuns).map((run) => [settledRunImmutableKey({ ...run, id: '' }), run]),
  )
  const settledRuns: Record<string, SettledRun> = {}
  let importedSettledCount = 0
  let restoredSettledCount = 0
  let skippedSettledCount = 0
  for (const runId of Object.keys(imported.settledRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.settledRuns, runId)
    if (!source) continue
    const contentKey = settledRunImmutableKey({ ...source, id: '' })
    const existing = settledContent.get(contentKey)
    if (existing) {
      const merged = mergeSettledRun(existing, { ...source, id: existing.id })
      if (stableJson(merged.items) === stableJson(existing.items)) {
        skippedSettledCount += 1
      } else {
        settledRuns[existing.id] = merged
        settledContent.set(contentKey, merged)
        restoredSettledCount += 1
      }
      continue
    }
    const cloned = cloneSettledRun(source)
    if (occupiedRunIds.has(runId)) {
      cloned.id = newRestoredId(runId)
      restoredSettledCount += 1
    } else {
      occupiedRunIds.add(runId)
      importedSettledCount += 1
    }
    settledRuns[cloned.id] = cloned
    settledContent.set(contentKey, cloned)
  }

  const activeContent = new Set(Object.values(current.activeRuns).map((run) => stableJson({ ...run, id: '' })))
  const activeRuns: Record<string, ActiveRun> = {}
  let importedActiveCount = 0
  let restoredActiveCount = 0
  let skippedActiveCount = 0
  for (const runId of Object.keys(imported.activeRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.activeRuns, runId)
    if (!source) continue
    const contentKey = stableJson({ ...source, id: '' })
    if (activeContent.has(contentKey)) {
      skippedActiveCount += 1
      continue
    }
    activeContent.add(contentKey)
    const cloned = cloneActiveRun(source)
    if (occupiedRunIds.has(runId)) {
      cloned.id = newRestoredId(runId)
      restoredActiveCount += 1
    } else {
      occupiedRunIds.add(runId)
      importedActiveCount += 1
    }
    activeRuns[cloned.id] = cloned
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  let importedNoteCount = 0
  let restoredNoteCount = 0
  let skippedNoteCount = 0
  for (const key of Object.keys(imported.questionNotes).filter(isSafeObjectKey)) {
    const source = getOwn(imported.questionNotes, key)
    if (!source) continue
    if (!source.text.trim()) {
      skippedNoteCount += 1
      continue
    }
    const existing = getOwn(current.questionNotes, key)
    if (existing?.text.trim() === source.text.trim()) {
      skippedNoteCount += 1
      continue
    }
    importedNoteCount += 1
    if (!existing || !existing.text.trim() || existing.updatedAt < source.updatedAt) {
      restoredNoteCount += 1
      questionNotes[key] = {
        ...source,
        updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
      }
    } else {
      skippedNoteCount += 1
    }
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  let importedStarredCount = 0
  let restoredStarredCount = 0
  let skippedStarredCount = 0
  for (const key of Object.keys(imported.starredQuestions ?? {}).filter(isSafeObjectKey)) {
    const source = getOwn(imported.starredQuestions, key)
    if (!source || !source.starred) {
      skippedStarredCount += 1
      continue
    }
    const existing = getOwn(current.starredQuestions, key)
    if (existing?.starred) {
      skippedStarredCount += 1
      continue
    }
    importedStarredCount += 1
    restoredStarredCount += 1
    starredQuestions[key] = {
      ...source,
      starred: true,
      updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
    }
  }

  const starredTables: Record<string, StarredTableRecord> = {}
  for (const key of Object.keys(imported.starredTables ?? {}).filter(isSafeObjectKey)) {
    const source = getOwn(imported.starredTables, key)
    if (!source || !source.starred) {
      skippedStarredCount += 1
      continue
    }
    const existing = getOwn(current.starredTables, key)
    if (existing?.starred) {
      skippedStarredCount += 1
      continue
    }
    importedStarredCount += 1
    restoredStarredCount += 1
    starredTables[key] = {
      ...source,
      starred: true,
      updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
    }
  }

  const revivedImport: SyncableProgress = {
    ...imported,
    restoredRunIds: undefined,
    appliedCloudClears: undefined,
    updatedAt: effectiveNow,
    settledRuns,
    activeRuns,
    deletedRunIds: {},
    questionNotes,
    starredQuestions,
    starredTables,
  }
  const merged = mergeProgress(current, revivedImport)
  return {
    progress: { ...merged, updatedAt: Math.max(merged.updatedAt, effectiveNow) },
    importedSettledCount,
    restoredSettledCount,
    skippedSettledCount,
    importedActiveCount,
    restoredActiveCount,
    skippedActiveCount,
    importedNoteCount,
    restoredNoteCount,
    skippedNoteCount,
    importedStarredCount,
    restoredStarredCount,
    skippedStarredCount,
  }
}

export interface ClearProgressOptions {
  includeNotes?: boolean
  includeStarred?: boolean
}

export interface ClearScopeCutoffs {
  notesRequestedAt?: number
  starredRequestedAt?: number
}

export function abandonActiveRun(progress: SyncableProgress, runId: string, now = Date.now()): SyncableProgress {
  if (!getOwn(progress.activeRuns, runId)) return progress
  const activeRuns = { ...progress.activeRuns }
  delete activeRuns[runId]
  return {
    ...progress,
    updatedAt: Math.max(progress.updatedAt, now),
    activeRuns,
    appliedCloudClears: { ...progress.appliedCloudClears, [abandonActiveRunMarker(runId)]: true },
  }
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
    if (cutoff !== null && Number.isFinite(run.updatedAt) && run.updatedAt > cutoff) {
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
  }

  const activeRuns: Record<string, ActiveRun> = {}
  for (const runId of Object.keys(progress.activeRuns || {})) {
    if (!isSafeObjectKey(runId)) continue
    const run = getOwn(progress.activeRuns, runId)
    if (!run) continue
    if (cutoff !== null && Number.isFinite(run.updatedAt) && run.updatedAt > cutoff) {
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
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  const noteCutoff = scopeCutoffs?.notesRequestedAt ?? cutoff
  for (const key of Object.keys(progress.questionNotes || {})) {
    if (!isSafeObjectKey(key)) continue
    const note = getOwn(progress.questionNotes, key)
    if (!note) continue
    const withinCutoff = noteCutoff === null || !Number.isFinite(note.updatedAt) || note.updatedAt <= noteCutoff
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
    const withinCutoff = starCutoff === null || !Number.isFinite(star.updatedAt) || star.updatedAt <= starCutoff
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
    const withinCutoff = starCutoff === null || !Number.isFinite(star.updatedAt) || star.updatedAt <= starCutoff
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
    const a = typeof localTs === 'number' && Number.isFinite(localTs) ? localTs : 0
    const b = typeof remoteTs === 'number' && Number.isFinite(remoteTs) ? remoteTs : 0
    restoredRunIds[runId] = Math.max(a, b)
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
    const merged = a && b ? mergeSettledRun(a, b) : cloneSettledRun((a ?? b)!)
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (deletedAt > 0 && deletedAt >= restoredAt) continue
    settledRuns[runId] = merged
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
    if (everSettledIds.has(runId) || getOwn(appliedCloudClears, abandonActiveRunMarker(runId))) continue
    const a = getOwn(local.activeRuns, runId)
    const b = getOwn(remote.activeRuns, runId)
    if (!a && !b) continue
    const merged = a && b ? mergeActiveRun(a, b) : cloneActiveRun((a ?? b)!)
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (restoredAt > 0 || (deletedAt > 0 && deletedAt >= restoredAt)) continue
    activeRuns[runId] = merged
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
