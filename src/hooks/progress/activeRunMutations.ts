import { MAX_OTHER_ANSWERS, getOwn } from '../../lib/progressSanitize'
import { MAX_TEXT_ANSWER_LEN } from '../../lib/sanitize/validateRuns'
import {
  extractCurrentRunNote,
  mergeActiveRunNoteIntoCanonicalNote,
  mergeReviewNoteIntoCanonicalNote,
} from '../../lib/noteMerge'
import { isMultiSelectQuestionType, isSubjectiveSettledItem, normalizeOptionIds } from '../../lib/scoring'
import type { DraftItem, QuestionType, SubjectPack, SyncableProgress } from '../../types'
import { type OptionTap, getOwnRecord, resolveSchemaVersion } from './shared'

const EMPTY_DRAFT: DraftItem = {
  selected: [],
  excluded: [],
  note: '',
  updatedAt: 0,
}

function clampTextAnswer(text: string): string {
  return text.length > MAX_TEXT_ANSWER_LEN ? text.slice(0, MAX_TEXT_ANSWER_LEN) : text
}

function hasModeBoundDraftFields(draft: DraftItem): boolean {
  return (
    draft.revealed !== undefined ||
    draft.revealedAt !== undefined ||
    draft.gradingStatus !== undefined ||
    draft.rubricScores !== undefined ||
    draft.manualScoreOverride !== undefined ||
    draft.selfGradedAt !== undefined ||
    draft.aiComment !== undefined
  )
}

function stripModeBoundDraftFields(draft: DraftItem): DraftItem {
  const {
    revealed: _revealed,
    revealedAt: _revealedAt,
    rubricScores: _rubricScores,
    manualScoreOverride: _manualScoreOverride,
    gradingStatus: _gradingStatus,
    selfGradedAt: _selfGradedAt,
    aiComment: _aiComment,
    ...rest
  } = draft
  return rest
}

export function applyDraftPatch(
  prev: SyncableProgress,
  packs: Readonly<Record<string, SubjectPack>>,
  runId: string,
  questionId: number,
  patch: Partial<DraftItem>,
  now: number,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) {
    // Preserve debounced note edits if the run was just settled remotely during editing
    const settledTarget = getOwnRecord(prev.settledRuns, runId)
    if (settledTarget && patch.note !== undefined) {
      const settledItem = settledTarget.items.find((item) => item.questionId === questionId)
      if (!settledItem) return prev
      const pack = getOwn(packs, settledTarget.subjectCode)
      const q = pack?.questions.find((item) => item.id === questionId)
      // The settled item always carries the authoritative canonical id; never fall
      // back to the per-run questionId when the pack is missing or outdated.
      const cidCandidate = settledItem.canonicalId > 0 ? settledItem.canonicalId : q?.canonicalId
      if (typeof cidCandidate !== 'number' || !Number.isInteger(cidCandidate) || cidCandidate <= 0) return prev
      const cid = cidCandidate
      const editedAt = Math.max(
        now,
        (prev.questionNotes[String(cid)]?.updatedAt ?? 0) + 1,
        (settledItem.reviewNoteUpdatedAt ?? 0) + 1,
      )
      const mergedCanonicalText = mergeReviewNoteIntoCanonicalNote({
        existingCanonicalText: prev.questionNotes[String(cid)]?.text,
        originalNote: settledItem.note,
        prevReviewNote: settledItem.reviewNote,
        nextReviewNote: patch.note!,
      })
      return {
        ...prev,
        updatedAt: Math.max(prev.updatedAt, editedAt),
        questionNotes: {
          ...prev.questionNotes,
          [String(cid)]: { canonicalId: cid, text: mergedCanonicalText, updatedAt: editedAt },
        },
        settledRuns: {
          ...prev.settledRuns,
          [runId]: {
            ...settledTarget,
            updatedAt: Math.max(settledTarget.updatedAt, editedAt),
            items: settledTarget.items.map((it) =>
              it.questionId === questionId
                ? {
                    ...it,
                    reviewNote: patch.note!,
                    reviewNoteUpdatedAt: editedAt,
                  }
                : it,
            ),
          },
        },
      }
    }
    return prev
  }

  const normalizedPatch: Partial<DraftItem> =
    patch.textAnswer !== undefined ? { ...patch, textAnswer: clampTextAnswer(patch.textAnswer) } : patch
  const oldDraft = existingRun.drafts[questionId] ?? EMPTY_DRAFT
  const textAnswerChanged =
    normalizedPatch.textAnswer !== undefined && normalizedPatch.textAnswer !== (oldDraft.textAnswer ?? '')
  if (textAnswerChanged && existingRun.mode === 'study' && oldDraft.revealed) return prev
  const baseDraft = textAnswerChanged ? stripModeBoundDraftFields(oldDraft) : oldDraft
  const answerChanged =
    normalizedPatch.selected !== undefined ||
    normalizedPatch.excluded !== undefined ||
    normalizedPatch.flagged !== undefined ||
    normalizedPatch.textAnswer !== undefined ||
    normalizedPatch.rubricScores !== undefined ||
    normalizedPatch.manualScoreOverride !== undefined ||
    normalizedPatch.gradingStatus !== undefined ||
    normalizedPatch.aiComment !== undefined
  const isNoopEmptyNote = normalizedPatch.note === '' && !oldDraft.note
  const effectiveNoteChanged =
    normalizedPatch.note !== undefined && normalizedPatch.note !== oldDraft.note && !isNoopEmptyNote
  if (
    !answerChanged &&
    normalizedPatch.revealed === undefined &&
    normalizedPatch.note !== undefined &&
    !effectiveNoteChanged
  ) {
    return prev
  }
  const textAnswerTs =
    normalizedPatch.textAnswer !== undefined
      ? Math.max(now, (oldDraft.textAnswerUpdatedAt ?? oldDraft.updatedAt) + 1)
      : oldDraft.textAnswerUpdatedAt
  const draftUpdatedAt =
    answerChanged || normalizedPatch.revealed !== undefined
      ? Math.max(now, oldDraft.updatedAt + 1, textAnswerTs ?? 0)
      : oldDraft.updatedAt
  const selectionChanged = normalizedPatch.selected !== undefined || normalizedPatch.excluded !== undefined
  const flaggedChanged = normalizedPatch.flagged !== undefined
  const nextSelectionUpdatedAt = selectionChanged
    ? Math.max(draftUpdatedAt, (oldDraft.selectionUpdatedAt ?? oldDraft.updatedAt) + 1)
    : (oldDraft.selectionUpdatedAt ?? oldDraft.updatedAt)
  const nextFlaggedUpdatedAt = flaggedChanged
    ? Math.max(draftUpdatedAt, (oldDraft.flaggedUpdatedAt ?? oldDraft.updatedAt) + 1)
    : (oldDraft.flaggedUpdatedAt ?? oldDraft.updatedAt)
  const shouldPersistSelectionTs =
    selectionChanged || oldDraft.selectionUpdatedAt !== undefined || draftUpdatedAt !== oldDraft.updatedAt
  const shouldPersistFlaggedTs =
    flaggedChanged || oldDraft.flaggedUpdatedAt !== undefined || draftUpdatedAt !== oldDraft.updatedAt
  const nextDraft: DraftItem = {
    ...baseDraft,
    ...normalizedPatch,
    ...(shouldPersistSelectionTs ? { selectionUpdatedAt: nextSelectionUpdatedAt } : {}),
    ...(shouldPersistFlaggedTs ? { flaggedUpdatedAt: nextFlaggedUpdatedAt } : {}),
    ...(textAnswerTs !== undefined && (normalizedPatch.textAnswer !== undefined || oldDraft.textAnswer !== undefined)
      ? { textAnswerUpdatedAt: textAnswerTs }
      : {}),
    noteUpdatedAt: effectiveNoteChanged ? now : oldDraft.noteUpdatedAt,
    updatedAt: draftUpdatedAt,
  }
  if (normalizedPatch.revealed === true) nextDraft.revealedAt = draftUpdatedAt
  else if (normalizedPatch.revealed === false) delete nextDraft.revealedAt
  const nextNotes = { ...prev.questionNotes }
  let editedAt = Math.max(now, draftUpdatedAt)
  if (effectiveNoteChanged) {
    const pack = getOwn(packs, existingRun.subjectCode)
    const q = pack?.questions.find((item) => item.id === questionId)
    const cid = q?.canonicalId ?? questionId
    editedAt = Math.max(
      editedAt,
      (oldDraft.noteUpdatedAt ?? oldDraft.updatedAt) + 1,
      (nextNotes[String(cid)]?.updatedAt ?? 0) + 1,
    )
    nextDraft.noteUpdatedAt = editedAt
    const existingCanonical = nextNotes[String(cid)]
    nextNotes[String(cid)] = {
      canonicalId: cid,
      text: mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: existingCanonical?.text,
        prevRunNote: extractCurrentRunNote(oldDraft.note, existingCanonical?.text),
        nextRunNote: normalizedPatch.note!,
      }),
      updatedAt: editedAt,
    }
  }
  const nextActiveRuns = {
    ...prev.activeRuns,
    [runId]: {
      ...existingRun,
      currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
      updatedAt: Math.max(existingRun.updatedAt, editedAt),
      drafts: {
        ...existingRun.drafts,
        [questionId]: nextDraft,
      },
    },
  }
  return {
    ...prev,
    schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActiveRuns, prev.settledRuns),
    updatedAt: Math.max(prev.updatedAt, editedAt),
    questionNotes: nextNotes,
    activeRuns: nextActiveRuns,
  }
}

export function applyToggleOption(
  prev: SyncableProgress,
  runId: string,
  questionId: number,
  questionType: QuestionType,
  optionId: string,
  now: number,
): { next: SyncableProgress; tap?: OptionTap } {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) return { next: prev }
  const oldDraft = existingRun.drafts[questionId] ?? EMPTY_DRAFT
  if (existingRun.mode === 'study' && oldDraft.revealed) return { next: prev }

  const nextExcluded = oldDraft.excluded.filter((id) => id !== optionId)
  const nextSelected = !isMultiSelectQuestionType(questionType)
    ? oldDraft.selected.includes(optionId)
      ? []
      : [optionId]
    : oldDraft.selected.includes(optionId)
      ? oldDraft.selected.filter((id) => id !== optionId)
      : normalizeOptionIds([...oldDraft.selected, optionId])
  const updatedAt = Math.max(now, oldDraft.updatedAt + 1, (oldDraft.selectionUpdatedAt ?? 0) + 1)
  const resultingDraft = { selected: nextSelected, excluded: nextExcluded, updatedAt }
  const tap: OptionTap = {
    previousSelected: oldDraft.selected,
    wasExcluded: oldDraft.excluded.includes(optionId),
    resultingDraft,
  }

  return {
    tap,
    next: {
      ...prev,
      updatedAt: Math.max(prev.updatedAt, updatedAt),
      activeRuns: {
        ...prev.activeRuns,
        [runId]: {
          ...existingRun,
          currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
          updatedAt: Math.max(existingRun.updatedAt, updatedAt),
          drafts: {
            ...existingRun.drafts,
            [questionId]: {
              ...oldDraft,
              ...resultingDraft,
              selectionUpdatedAt: updatedAt,
              flaggedUpdatedAt: oldDraft.flaggedUpdatedAt ?? oldDraft.updatedAt,
            },
          },
        },
      },
    },
  }
}

export function applyToggleExclude(
  prev: SyncableProgress,
  runId: string,
  questionId: number,
  optionId: string,
  now: number,
  tap?: OptionTap,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) return prev
  const oldDraft = existingRun.drafts[questionId] ?? EMPTY_DRAFT
  if (existingRun.mode === 'study' && oldDraft.revealed) return prev

  const shouldExclude = tap ? !tap.wasExcluded : !oldDraft.excluded.includes(optionId)
  const nextExcluded = shouldExclude
    ? normalizeOptionIds([...oldDraft.excluded, optionId])
    : oldDraft.excluded.filter((id) => id !== optionId)
  const untouchedSinceTap =
    tap &&
    oldDraft.updatedAt === tap.resultingDraft.updatedAt &&
    oldDraft.selected.length === tap.resultingDraft.selected.length &&
    oldDraft.excluded.length === tap.resultingDraft.excluded.length &&
    oldDraft.selected.every((id) => tap.resultingDraft.selected.includes(id)) &&
    oldDraft.excluded.every((id) => tap.resultingDraft.excluded.includes(id))
  const nextSelected = (untouchedSinceTap ? tap.previousSelected : oldDraft.selected).filter(
    (id) => !nextExcluded.includes(id),
  )
  const updatedAt = Math.max(now, oldDraft.updatedAt + 1, (oldDraft.selectionUpdatedAt ?? 0) + 1)

  return {
    ...prev,
    updatedAt: Math.max(prev.updatedAt, updatedAt),
    activeRuns: {
      ...prev.activeRuns,
      [runId]: {
        ...existingRun,
        currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
        updatedAt: Math.max(existingRun.updatedAt, updatedAt),
        drafts: {
          ...existingRun.drafts,
          [questionId]: {
            ...oldDraft,
            selected: nextSelected,
            excluded: nextExcluded,
            selectionUpdatedAt: updatedAt,
            flaggedUpdatedAt: oldDraft.flaggedUpdatedAt ?? oldDraft.updatedAt,
            updatedAt,
          },
        },
      },
    },
  }
}

export function applyChangeIndex(prev: SyncableProgress, runId: string, index: number, now: number): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (
    !existingRun ||
    !Number.isInteger(index) ||
    !existingRun.questionIds[index] ||
    existingRun.currentIndex === index
  ) {
    return prev
  }
  const currentIndexUpdatedAt = Math.max(now, (existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt) + 1)
  return {
    ...prev,
    updatedAt: Math.max(prev.updatedAt, currentIndexUpdatedAt),
    activeRuns: {
      ...prev.activeRuns,
      [runId]: {
        ...existingRun,
        currentIndex: index,
        currentIndexUpdatedAt,
        updatedAt: Math.max(existingRun.updatedAt, currentIndexUpdatedAt),
      },
    },
  }
}

export function applyToggleFlag(
  prev: SyncableProgress,
  runId: string,
  questionId: number,
  now: number,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) return prev
  const oldDraft = existingRun.drafts[questionId] ?? EMPTY_DRAFT
  const nextFlagged = !oldDraft.flagged
  const { flagged: _oldFlagged, ...restDraft } = oldDraft
  const updatedAt = Math.max(now, oldDraft.updatedAt + 1, (oldDraft.flaggedUpdatedAt ?? 0) + 1)
  const nextDraft: DraftItem = {
    ...restDraft,
    selected: [...oldDraft.selected],
    excluded: [...oldDraft.excluded],
    selectionUpdatedAt: oldDraft.selectionUpdatedAt ?? oldDraft.updatedAt,
    flaggedUpdatedAt: updatedAt,
    ...(nextFlagged ? { flagged: true } : {}),
    updatedAt,
  }
  return {
    ...prev,
    updatedAt: Math.max(prev.updatedAt, updatedAt),
    activeRuns: {
      ...prev.activeRuns,
      [runId]: {
        ...existingRun,
        currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
        updatedAt: Math.max(existingRun.updatedAt, updatedAt),
        drafts: {
          ...existingRun.drafts,
          [questionId]: nextDraft,
        },
      },
    },
  }
}

export function applyUpdateRunTimer(
  prev: SyncableProgress,
  runId: string,
  patch: { elapsedMs?: number; timerLimitSec?: number },
  now: number,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) return prev
  const nextElapsed =
    patch.elapsedMs !== undefined && Number.isFinite(patch.elapsedMs) && patch.elapsedMs >= 0
      ? Math.max(existingRun.elapsedMs ?? 0, Math.round(patch.elapsedMs))
      : existingRun.elapsedMs
  const nextLimit =
    patch.timerLimitSec !== undefined && Number.isFinite(patch.timerLimitSec) && patch.timerLimitSec >= 0
      ? patch.timerLimitSec > 0
        ? patch.timerLimitSec
        : undefined
      : existingRun.timerLimitSec
  if (nextElapsed === existingRun.elapsedMs && nextLimit === existingRun.timerLimitSec) {
    return prev
  }
  const limitChanged = nextLimit !== existingRun.timerLimitSec
  // Elapsed-time ticks never advance the run version, so peers cannot mistake a
  // timer heartbeat for newer content and resurrect an abandoned draft.
  const updatedAt = limitChanged ? Math.max(now, existingRun.updatedAt + 1) : existingRun.updatedAt
  const { timerLimitSec: _oldTimerLimitSec, ...restRun } = existingRun
  return {
    ...prev,
    updatedAt: Math.max(prev.updatedAt, updatedAt),
    activeRuns: {
      ...prev.activeRuns,
      [runId]: {
        ...restRun,
        currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
        ...(nextElapsed !== undefined && nextElapsed > 0 ? { elapsedMs: nextElapsed } : {}),
        ...(nextLimit !== undefined && nextLimit > 0 ? { timerLimitSec: nextLimit } : {}),
        updatedAt,
      },
    },
  }
}

export function applyChangeTextAnswer(
  prev: SyncableProgress,
  runId: string,
  questionId: number,
  textAnswer: string,
  now: number,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun) {
    const settledTarget = getOwnRecord(prev.settledRuns, runId)
    const settledItem = settledTarget?.items.find((item) => item.questionId === questionId)
    if (!settledTarget || !settledItem || !isSubjectiveSettledItem(settledItem)) return prev

    const clamped = clampTextAnswer(textAnswer)
    const submittedAnswer = settledItem.textAnswer ?? ''
    if (clamped === submittedAnswer || settledItem.otherAnswers?.includes(clamped)) return prev

    const otherAnswers = [...new Set([...(settledItem.otherAnswers ?? []), clamped])]
      .filter((answer) => answer !== submittedAnswer)
      .sort()
      .slice(0, MAX_OTHER_ANSWERS)
    const editedAt = Math.max(now, settledTarget.updatedAt + 1)
    const nextSettledRuns = {
      ...prev.settledRuns,
      [runId]: {
        ...settledTarget,
        updatedAt: editedAt,
        items: settledTarget.items.map((item) => (item.questionId === questionId ? { ...item, otherAnswers } : item)),
      },
    }
    return {
      ...prev,
      schemaVersion: resolveSchemaVersion(prev.schemaVersion, prev.activeRuns, nextSettledRuns),
      updatedAt: Math.max(prev.updatedAt, editedAt),
      settledRuns: nextSettledRuns,
    }
  }
  const oldDraft = existingRun.drafts[questionId] ?? EMPTY_DRAFT
  if (existingRun.mode === 'study' && oldDraft.revealed) return prev
  const clamped = clampTextAnswer(textAnswer)
  if ((oldDraft.textAnswer ?? '') === clamped) return prev
  const textAnswerUpdatedAt = Math.max(now, (oldDraft.textAnswerUpdatedAt ?? oldDraft.updatedAt) + 1)
  const updatedAt = Math.max(textAnswerUpdatedAt, oldDraft.updatedAt + 1)
  const selectionUpdatedAt = oldDraft.selectionUpdatedAt ?? oldDraft.updatedAt
  const flaggedUpdatedAt = oldDraft.flaggedUpdatedAt ?? oldDraft.updatedAt
  const {
    rubricScores: _oldRubric,
    manualScoreOverride: _oldOverride,
    gradingStatus: _oldGrading,
    selfGradedAt: _oldSelfGradedAt,
    aiComment: _oldAiComment,
    revealed: _oldRevealed,
    revealedAt: _oldRevealedAt,
    ...restDraft
  } = oldDraft
  const nextActiveRuns = {
    ...prev.activeRuns,
    [runId]: {
      ...existingRun,
      currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
      updatedAt: Math.max(existingRun.updatedAt, updatedAt),
      drafts: {
        ...existingRun.drafts,
        [questionId]: {
          ...restDraft,
          textAnswer: clamped,
          textAnswerUpdatedAt,
          selectionUpdatedAt,
          flaggedUpdatedAt,
          updatedAt,
        },
      },
    },
  }
  return {
    ...prev,
    schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActiveRuns, prev.settledRuns),
    updatedAt: Math.max(prev.updatedAt, updatedAt),
    activeRuns: nextActiveRuns,
  }
}

export function applyChangeRunMode(
  prev: SyncableProgress,
  runId: string,
  mode: import('../../types').PracticeMode,
  now: number,
): SyncableProgress {
  const existingRun = getOwnRecord(prev.activeRuns, runId)
  if (!existingRun || existingRun.scopeKind === 'mock' || existingRun.mode === mode) {
    return prev
  }
  let draftsChanged = false
  const nextDrafts: Record<number, DraftItem> = {}
  for (const key of Object.keys(existingRun.drafts)) {
    const qid = Number(key)
    const draft = existingRun.drafts[qid]
    if (!draft) continue
    if (hasModeBoundDraftFields(draft)) {
      nextDrafts[qid] = stripModeBoundDraftFields(draft)
      draftsChanged = true
    } else {
      nextDrafts[qid] = draft
    }
  }
  const updatedAt = Math.max(now, existingRun.updatedAt + 1, (existingRun.modeChangedAt ?? 0) + 1)
  return {
    ...prev,
    updatedAt: Math.max(prev.updatedAt, updatedAt),
    activeRuns: {
      ...prev.activeRuns,
      [runId]: {
        ...existingRun,
        currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
        mode,
        modeChangedAt: updatedAt,
        ...(draftsChanged ? { drafts: nextDrafts } : {}),
        updatedAt,
      },
    },
  }
}

export function isPristineActiveRun(run: import('../../types').ActiveRun): boolean {
  for (const draft of Object.values(run.drafts)) {
    if (!draft) continue
    if (draft.selected.length > 0) return false
    if (draft.excluded.length > 0) return false
    if (draft.textAnswer && draft.textAnswer.trim().length > 0) return false
    if (draft.note.trim().length > 0) return false
    if (draft.flagged) return false
    if (draft.revealed) return false
    if (draft.gradingStatus === 'self' || draft.gradingStatus === 'ai_assisted') return false
    if (
      draft.mistakeAnnotation &&
      (draft.mistakeAnnotation.reasons.length > 0 || draft.mistakeAnnotation.note.trim().length > 0)
    ) {
      return false
    }
  }
  return true
}
