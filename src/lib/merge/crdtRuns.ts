import type {
  ActiveRun,
  DraftItem,
  GradingStatus,
  PracticeMode,
  QuestionNoteRecord,
  QuestionOutcome,
  RubricHitState,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { MAX_OTHER_ANSWERS, getOwn, isSafeObjectKey } from '../progressSanitize'
import { recomputeSettledRunTotals } from '../runBuilder'
import { isSubjectiveSettledItem } from '../scoring'
import {
  cloneDraftItem,
  cloneMistakeAnnotation,
  cloneRubricScores,
  cloneSettledRun,
  compareStrings,
  stableJson,
} from './fingerprint'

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

function isDraftGradeStale(item: DraftItem, modeChangedAt: number): boolean {
  if (modeChangedAt <= 0 || !hasDraftGradeBundle(item)) return false
  const stateAt = typeof item.selfGradedAt === 'number' ? item.selfGradedAt : item.updatedAt
  return stateAt < modeChangedAt
}

function isRevealedStale(item: DraftItem, modeChangedAt: number): boolean {
  if (modeChangedAt <= 0 || item.revealed !== true) return false
  const stateAt = typeof item.revealedAt === 'number' ? item.revealedAt : item.updatedAt
  return stateAt < modeChangedAt
}

function stripStaleModeState(item: DraftItem, modeChangedAt: number): DraftItem {
  const copy = cloneDraftItem(item)
  if (isRevealedStale(item, modeChangedAt)) {
    delete copy.revealed
    delete copy.revealedAt
  }
  if (isDraftGradeStale(item, modeChangedAt)) {
    delete copy.gradingStatus
    delete copy.rubricScores
    delete copy.manualScoreOverride
    delete copy.selfGradedAt
    delete copy.aiComment
  }
  return copy
}

function stripAllModeBoundState(item: DraftItem): DraftItem {
  const copy = cloneDraftItem(item)
  delete copy.revealed
  delete copy.revealedAt
  delete copy.gradingStatus
  delete copy.rubricScores
  delete copy.manualScoreOverride
  delete copy.selfGradedAt
  delete copy.aiComment
  return copy
}

function resolveSelectionTimestamp(item: DraftItem): number {
  if (typeof item.selectionUpdatedAt === 'number' && Number.isFinite(item.selectionUpdatedAt)) {
    return item.selectionUpdatedAt
  }
  return item.updatedAt
}

function resolveFlagTimestamp(item: DraftItem): number {
  if (typeof item.flaggedUpdatedAt === 'number' && Number.isFinite(item.flaggedUpdatedAt)) {
    return item.flaggedUpdatedAt
  }
  return item.updatedAt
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

export interface MergeDraftItemOptions {
  /** Mode-switch timestamp: reveal/grading state older than this belongs to a prior mode. */
  modeChangedAt?: number
}

export function mergeDraftItem(
  a: DraftItem | undefined,
  b: DraftItem | undefined,
  opts?: MergeDraftItemOptions,
): DraftItem {
  const rawCutoff = opts?.modeChangedAt
  const modeChangedAt = typeof rawCutoff === 'number' && Number.isFinite(rawCutoff) && rawCutoff > 0 ? rawCutoff : 0
  if (!a) return stripStaleModeState(b!, modeChangedAt)
  if (!b) return stripStaleModeState(a, modeChangedAt)

  const mergedUpdatedAt = Math.max(a.updatedAt, b.updatedAt)

  // Selection/exclusion and flag are independent LWW registers with their own
  // versions, so note/mistake/text/reveal edits that advance draft.updatedAt
  // cannot overwrite a peer's newer answer selection or flag.
  const selectionTsA = resolveSelectionTimestamp(a)
  const selectionTsB = resolveSelectionTimestamp(b)
  let selectionWinner: DraftItem
  let selectionTs: number
  if (selectionTsA !== selectionTsB) {
    selectionWinner = selectionTsB > selectionTsA ? b : a
    selectionTs = Math.max(selectionTsA, selectionTsB)
  } else {
    const selectionA = stableJson({ selected: a.selected, excluded: a.excluded })
    const selectionB = stableJson({ selected: b.selected, excluded: b.excluded })
    selectionWinner = compareStrings(selectionB, selectionA) >= 0 ? b : a
    selectionTs = selectionTsA
  }
  const shouldPersistSelectionTs =
    a.selectionUpdatedAt !== undefined || b.selectionUpdatedAt !== undefined || selectionTs !== mergedUpdatedAt

  const flagTsA = resolveFlagTimestamp(a)
  const flagTsB = resolveFlagTimestamp(b)
  let flagged: boolean
  let flaggedTs: number
  if (flagTsA !== flagTsB) {
    flagged = Boolean(flagTsB > flagTsA ? b.flagged : a.flagged)
    flaggedTs = Math.max(flagTsA, flagTsB)
  } else {
    flagged = Boolean(a.flagged) || Boolean(b.flagged)
    flaggedTs = flagTsA
  }
  const shouldPersistFlaggedTs =
    a.flaggedUpdatedAt !== undefined || b.flaggedUpdatedAt !== undefined || flaggedTs !== mergedUpdatedAt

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

  // Grades belong to the exact text version tuple (presence, content, timestamp) so
  // lexicographic (textVersion, gradeBundle) merging remains commutative and associative.
  const matchesWinningText = (item: DraftItem): boolean =>
    (item.textAnswer !== undefined) === hasTextAnswer &&
    (item.textAnswer ?? '') === (winningTextAnswer ?? '') &&
    (!hasTextAnswer || resolveTextAnswerTimestamp(item) === winningTextTs)
  const buildDraftBundle = (item: DraftItem): SubjectiveGradeBundle => ({
    gradingStatus: item.gradingStatus,
    rubricScores: cloneRubricScores(item.rubricScores),
    manualScoreOverride: item.manualScoreOverride,
    selfGradedAt: item.selfGradedAt,
    aiComment: item.aiComment,
  })
  const canGradeA = hasDraftGradeBundle(a) && matchesWinningText(a) && !isDraftGradeStale(a, modeChangedAt)
  const canGradeB = hasDraftGradeBundle(b) && matchesWinningText(b) && !isDraftGradeStale(b, modeChangedAt)
  let gradeWinner: DraftItem | null = null
  if (canGradeA && canGradeB) {
    gradeWinner = compareGradeBundles(buildDraftBundle(b), buildDraftBundle(a)) >= 0 ? b : a
  } else if (canGradeA) {
    gradeWinner = a
  } else if (canGradeB) {
    gradeWinner = b
  }
  const winningRubric = gradeWinner ? cloneRubricScores(gradeWinner.rubricScores) : undefined
  const freshRevealSources = [a, b].filter((item) => item.revealed === true && !isRevealedStale(item, modeChangedAt))
  const revealed = freshRevealSources.length > 0
  const revealedAt =
    revealed && freshRevealSources.some((item) => typeof item.revealedAt === 'number')
      ? Math.max(...freshRevealSources.map((item) => item.revealedAt ?? item.updatedAt))
      : undefined
  // Legacy drafts without explicit note/text timestamps derive them from updatedAt.
  // Persist the derived timestamp only when merging made updatedAt larger than the
  // winning field timestamp, so later merges keep comparing the same values; an
  // untouched legacy draft still merges(idempotently) without gaining new fields.
  const shouldPersistTextTs =
    hasTextAnswer &&
    (a.textAnswerUpdatedAt !== undefined || b.textAnswerUpdatedAt !== undefined || winningTextTs !== mergedUpdatedAt)
  const shouldPersistNoteTs =
    a.noteUpdatedAt !== undefined ||
    b.noteUpdatedAt !== undefined ||
    (winningNote.trim().length > 0 ? winningNoteTs !== mergedUpdatedAt : false)
  const mergedMistakeAnnotation = (() => {
    const annA = a.mistakeAnnotation ? cloneMistakeAnnotation(a.mistakeAnnotation) : undefined
    const annB = b.mistakeAnnotation ? cloneMistakeAnnotation(b.mistakeAnnotation) : undefined
    if (!annA) return annB
    if (!annB) return annA
    if (annB.updatedAt !== annA.updatedAt) {
      return annB.updatedAt > annA.updatedAt ? annB : annA
    }
    return compareStrings(stableJson(annB), stableJson(annA)) >= 0 ? annB : annA
  })()
  return {
    selected: [...selectionWinner.selected],
    excluded: [...selectionWinner.excluded],
    ...(shouldPersistSelectionTs ? { selectionUpdatedAt: selectionTs } : {}),
    ...(hasTextAnswer && winningTextAnswer !== undefined ? { textAnswer: winningTextAnswer } : {}),
    ...(shouldPersistTextTs ? { textAnswerUpdatedAt: winningTextTs } : {}),
    ...(winningRubric ? { rubricScores: winningRubric } : {}),
    ...(gradeWinner?.manualScoreOverride !== undefined ? { manualScoreOverride: gradeWinner.manualScoreOverride } : {}),
    ...(gradeWinner?.gradingStatus !== undefined ? { gradingStatus: gradeWinner.gradingStatus } : {}),
    ...(gradeWinner?.selfGradedAt !== undefined ? { selfGradedAt: gradeWinner.selfGradedAt } : {}),
    ...(gradeWinner?.aiComment !== undefined ? { aiComment: gradeWinner.aiComment } : {}),
    note: winningNote,
    ...(shouldPersistNoteTs ? { noteUpdatedAt: winningNoteTs } : {}),
    ...(mergedMistakeAnnotation ? { mistakeAnnotation: mergedMistakeAnnotation } : {}),
    ...(revealed ? { revealed: true } : {}),
    ...(revealedAt !== undefined ? { revealedAt } : {}),
    ...(shouldPersistFlaggedTs ? { flaggedUpdatedAt: flaggedTs } : {}),
    ...(flagged ? { flagged: true } : {}),
    updatedAt: mergedUpdatedAt,
  }
}

export function mergeActiveRun(a: ActiveRun, b: ActiveRun): ActiveRun {
  let newer: ActiveRun
  let metaTie = 0
  if (b.updatedAt !== a.updatedAt) {
    newer = b.updatedAt > a.updatedAt ? b : a
  } else {
    // Mode is merged independently via modeChangedAt, so metadata tie-breaking
    // deliberately excludes mode/modeChangedAt to keep the operation associative.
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
      questionIds: b.questionIds,
    })
    metaTie = compareStrings(metaB, metaA)
    newer = metaTie >= 0 ? b : a
  }

  const aModeAt = a.modeChangedAt ?? 0
  const bModeAt = b.modeChangedAt ?? 0
  // Mode switches are explicit lifecycle events: an ordinary edit on a peer that
  // never switched modes must not roll back the newer mode via updatedAt.
  let resolvedMode: PracticeMode
  if (aModeAt !== bModeAt) {
    resolvedMode = aModeAt > bModeAt ? a.mode : b.mode
  } else if (a.mode === b.mode) {
    resolvedMode = a.mode
  } else if (aModeAt === 0 && a.updatedAt !== b.updatedAt) {
    resolvedMode = b.updatedAt > a.updatedAt ? b.mode : a.mode
  } else if (aModeAt === 0 && metaTie !== 0) {
    resolvedMode = metaTie > 0 ? b.mode : a.mode
  } else {
    // Equal explicit switch timestamps (or fully tied legacy metadata) resolve by a
    // stable value order so unrelated later edits cannot make merge results order-dependent.
    resolvedMode = compareStrings(a.mode, b.mode) >= 0 ? a.mode : b.mode
  }

  const allowedQuestionIds = new Set(newer.questionIds)
  const allDraftKeys = Array.from(
    new Set<number>([...Object.keys(a.drafts).map(Number), ...Object.keys(b.drafts).map(Number)]),
  )
    .filter((qid) => allowedQuestionIds.has(qid))
    .sort((x, y) => x - y)

  const mergedModeChangedAt = Math.max(aModeAt, bModeAt)
  const draftMergeOpts = mergedModeChangedAt > 0 ? { modeChangedAt: mergedModeChangedAt } : undefined
  const drafts: Record<number, DraftItem> = {}
  for (const qid of allDraftKeys) {
    const rawDa = Object.prototype.hasOwnProperty.call(a.drafts, qid) ? a.drafts[qid] : undefined
    const rawDb = Object.prototype.hasOwnProperty.call(b.drafts, qid) ? b.drafts[qid] : undefined
    // Reveal/grading state belongs to the mode of the snapshot that wrote it. A side
    // left on the losing mode cannot contribute stale mode-bound state even if its
    // draft was later touched by ordinary note/text edits.
    const da = rawDa && a.mode !== resolvedMode ? stripAllModeBoundState(rawDa) : rawDa
    const db = rawDb && b.mode !== resolvedMode ? stripAllModeBoundState(rawDb) : rawDb
    drafts[qid] = mergeDraftItem(da, db, draftMergeOpts)
  }
  const mergedElapsed = Math.max(a.elapsedMs ?? 0, b.elapsedMs ?? 0)
  const mergedRun: ActiveRun = {
    ...newer,
    mode: resolvedMode,
    ...(mergedModeChangedAt > 0 ? { modeChangedAt: mergedModeChangedAt } : {}),
    ...(a.backupRestoreAt || b.backupRestoreAt
      ? { backupRestoreAt: Math.max(a.backupRestoreAt ?? 0, b.backupRestoreAt ?? 0) }
      : {}),
    questionIds: [...newer.questionIds],
    drafts,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
  if (
    a.questionIds.length === b.questionIds.length &&
    a.questionIds.every((id, index) => id === b.questionIds[index])
  ) {
    const aTime = a.currentIndexUpdatedAt ?? a.updatedAt
    const bTime = b.currentIndexUpdatedAt ?? b.updatedAt
    mergedRun.currentIndex =
      aTime === bTime ? Math.max(a.currentIndex, b.currentIndex) : aTime > bTime ? a.currentIndex : b.currentIndex
    if (a.currentIndexUpdatedAt !== undefined || b.currentIndexUpdatedAt !== undefined) {
      mergedRun.currentIndexUpdatedAt = Math.max(aTime, bTime)
    }
  }
  if (mergedElapsed > 0) {
    mergedRun.elapsedMs = mergedElapsed
  } else {
    delete mergedRun.elapsedMs
  }
  return mergedRun
}

const settledRunImmutableKeyCache = new WeakMap<SettledRun, string>()

export function settledRunImmutableKey(run: SettledRun): string {
  const cached = settledRunImmutableKeyCache.get(run)
  if (cached !== undefined) return cached
  const hasSubjective = run.items.some((it) => isSubjectiveSettledItem(it))
  const key = stableJson({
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
    items: [...run.items]
      .sort((a, b) => a.questionId - b.questionId)
      .map((it) => {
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
  settledRunImmutableKeyCache.set(run, key)
  return key
}

function mergeSettledItemMutableFields(
  clonedItem: SettledItem,
  item: SettledItem,
  peer: SettledItem,
  opts: { mergeGrades: boolean },
): void {
  if (isSubjectiveSettledItem(clonedItem) && isSubjectiveSettledItem(peer)) {
    clonedItem.gradingStatus = clonedItem.gradingStatus ?? 'pending'
    const answer = item.textAnswer ?? ''
    const peerAnswer = peer.textAnswer ?? ''
    const alternatives = new Set([...(item.otherAnswers ?? []), ...(peer.otherAnswers ?? []), peerAnswer])
    alternatives.delete(answer)
    if (alternatives.size) clonedItem.otherAnswers = [...alternatives].sort().slice(0, MAX_OTHER_ANSWERS)
    else delete clonedItem.otherAnswers
    // Never attribute a different submission's grade or AI feedback to this one.
    const sameSubmission =
      peerAnswer === answer && peer.canonicalId === item.canonicalId && peer.maxScore === item.maxScore
    if (opts.mergeGrades && sameSubmission) {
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
    const peerAnnotation = cloneMistakeAnnotation(peer.mistakeAnnotation)
    const currentAnnotation = clonedItem.mistakeAnnotation
    if (!currentAnnotation || peerAnnotation.updatedAt > currentAnnotation.updatedAt) {
      clonedItem.mistakeAnnotation = peerAnnotation
    } else if (
      peerAnnotation.updatedAt === currentAnnotation.updatedAt &&
      compareStrings(stableJson(peerAnnotation), stableJson(currentAnnotation)) > 0
    ) {
      clonedItem.mistakeAnnotation = peerAnnotation
    }
  }
}

export interface MergeSettledRunOptions {
  /** Prefer newer updatedAt after subjective/objective priority when immutable identities conflict. */
  preferNewerOnConflict?: boolean
}

function compareSettledRunPriority(
  a: SettledRun,
  b: SettledRun,
  keyA: string,
  keyB: string,
  preferNewerOnConflict: boolean,
): number {
  // Tombstone filtering compares updatedAt first. When protected merges prefer the
  // newer immutable version, that order must also lead here or binary joins become
  // order-dependent across mixed subjective/objective conflict copies.
  if (preferNewerOnConflict && a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1
  const subjA = a.items.some((it) => isSubjectiveSettledItem(it))
  const subjB = b.items.some((it) => isSubjectiveSettledItem(it))
  if (subjA !== subjB) return subjA ? -1 : 1
  if (a.settledAt !== b.settledAt) return a.settledAt < b.settledAt ? -1 : 1
  return compareStrings(keyA, keyB)
}

export function mergeSettledRun(a: SettledRun, b: SettledRun, opts?: MergeSettledRunOptions): SettledRun {
  if (a === b) return cloneSettledRun(a)
  const keyA = settledRunImmutableKey(a)
  const keyB = settledRunImmutableKey(b)
  const sameImmutableIdentity = keyA === keyB
  // Official settled answers and the original submission note are immutable.
  // When two snapshots disagree on that identity (damaged or conflicting imports),
  // converge on one deterministic winner. Only fields excluded from the immutable
  // key (review notes, mistake annotations, alternate answers) merge across them,
  // which keeps the binary operation associative and idempotent.
  const winner = sameImmutableIdentity
    ? a
    : compareSettledRunPriority(a, b, keyA, keyB, opts?.preferNewerOnConflict === true) <= 0
      ? a
      : b
  const other = winner === a ? b : a
  const otherByQid = new Map<number, SettledItem>(other.items.map((it) => [it.questionId, it]))
  const mergedItems: SettledItem[] = winner.items.map((item) => {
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
    if (peer) mergeSettledItemMutableFields(clonedItem, item, peer, { mergeGrades: sameImmutableIdentity })
    return clonedItem
  })

  if (!sameImmutableIdentity) {
    // Keep the winner's official totals and metadata untouched; mutable fields merged
    // above do not affect scores, so the winner's immutable key stays stable.
    return {
      ...winner,
      questionIds: [...winner.questionIds],
      items: mergedItems,
      updatedAt: winner.updatedAt,
    }
  }

  const hasSubjective = mergedItems.some((it) => isSubjectiveSettledItem(it))
  if (!hasSubjective) {
    return {
      ...winner,
      questionIds: [...winner.questionIds],
      items: mergedItems,
      updatedAt: Math.max(a.updatedAt, b.updatedAt),
    }
  }
  const totals = recomputeSettledRunTotals(mergedItems)
  const mergedRun: SettledRun = {
    ...winner,
    questionIds: [...winner.questionIds],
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

export function mergeStarredQuestion(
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

export function mergeStarredTable(
  a: StarredTableRecord | undefined,
  b: StarredTableRecord | undefined,
): StarredTableRecord {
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

export function mergeQuestionNote(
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
