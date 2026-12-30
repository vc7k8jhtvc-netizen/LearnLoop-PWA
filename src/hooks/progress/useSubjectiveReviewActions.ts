import { useCallback } from 'preact/hooks'
import { matchesAiGradeBinding } from '../../lib/aiGradeBinding'
import type { ParsedAiGradeItem } from '../../lib/aiGradeImport'
import { compareStrings } from '../../lib/merge/fingerprint'
import { MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'
import { mergeActiveRunNoteIntoCanonicalNote, mergeReviewNoteIntoCanonicalNote } from '../../lib/noteMerge'
import { sanitizeRubricScores } from '../../lib/progressSanitize'
import { recomputeSettledRunTotals } from '../../lib/runBuilder'
import { getQuestionMaxScore, isSubjectiveSettledItem, roundToHalf, scoreSubjectiveQuestion } from '../../lib/scoring'
import type { DraftItem, MistakeReason, RubricHitState, RubricItem } from '../../types'
import {
  type SubjectiveGradeUpdate,
  type UseProgressActionsOptions,
  getOwnRecord,
  resolveSchemaVersion,
} from './shared'

type SubjectiveReviewDeps = Pick<UseProgressActionsOptions, 'packsRef' | 'commitProgress' | 'notify'>

/**
 * Completes partially-provided rubric hits with explicit 0 values so persisted
 * snapshots always carry the full rubric shape and stay readable by strict sanitizers.
 */
function completeRubricScores(
  rubric: readonly RubricItem[] | undefined,
  raw: Record<string, RubricHitState> | undefined,
): Record<string, RubricHitState> | undefined {
  const clean = sanitizeRubricScores(raw)
  if (!clean || Object.keys(clean).length === 0) return undefined
  if (!rubric || rubric.length === 0) return clean
  const completed: Record<string, RubricHitState> = {}
  for (const item of rubric) {
    completed[item.id] = Object.prototype.hasOwnProperty.call(clean, item.id) ? clean[item.id] : 0
  }
  for (const [key, value] of Object.entries(clean)) {
    if (!Object.prototype.hasOwnProperty.call(completed, key)) completed[key] = value
  }
  return completed
}

/**
 * Post-answer review and subjective grading handlers: self-grading rubrics,
 * AI grade backfill, settled review notes, and structured mistake annotations.
 */
export function useSubjectiveReviewActions({ packsRef, commitProgress, notify }: SubjectiveReviewDeps) {
  const handleUpdateSubjectiveGrade = useCallback(
    (runId: string, questionId: number, update: SubjectiveGradeUpdate, isSettled = false) => {
      const now = Date.now()
      commitProgress((prev) => {
        if (isSettled) {
          const existing = getOwnRecord(prev.settledRuns, runId)
          if (!existing) return prev
          const targetItem = existing.items.find((it) => it.questionId === questionId)
          if (!targetItem || !isSubjectiveSettledItem(targetItem)) return prev
          const pack = packsRef.current[existing.subjectCode]
          const question = pack?.questions.find((q) => q.id === questionId)
          const maxScore = question ? getQuestionMaxScore(question) : targetItem.maxScore
          const cleanRubric = completeRubricScores(question?.rubric, update.rubricScores)
          const override =
            typeof update.manualScoreOverride === 'number' && Number.isFinite(update.manualScoreOverride)
              ? Math.min(maxScore, Math.max(0, roundToHalf(update.manualScoreOverride)))
              : undefined
          const scored = scoreSubjectiveQuestion({
            rubric: question?.rubric,
            maxScore,
            rubricScores: cleanRubric,
            manualScoreOverride: override,
            gradingStatus: update.gradingStatus,
          })
          const gradedAt = Math.max(now, (targetItem.selfGradedAt ?? 0) + 1)
          const nextAiComment = update.aiComment?.trim() || undefined
          const nextItems = existing.items.map((it) => {
            if (it.questionId !== questionId) return it
            const { manualScoreOverride: _oldOv, aiComment: _oldAiComment, rubricScores: _oldRubric, ...restItem } = it
            return {
              ...restItem,
              questionType: 'short_answer' as const,
              earnedScore: scored.earnedScore,
              maxScore,
              outcome: scored.outcome,
              gradingStatus: update.gradingStatus,
              ...(cleanRubric ? { rubricScores: cleanRubric } : {}),
              ...(override !== undefined ? { manualScoreOverride: override } : {}),
              selfGradedAt: gradedAt,
              ...(nextAiComment ? { aiComment: nextAiComment } : {}),
            }
          })
          const totals = recomputeSettledRunTotals(nextItems)
          const { pendingCount: _oldPending, ...restRun } = existing
          const nextSettledRuns = {
            ...prev.settledRuns,
            [runId]: {
              ...restRun,
              items: nextItems,
              totalScore: totals.totalScore,
              maxScore: totals.maxScore,
              correctCount: totals.correctCount,
              omissionCount: totals.omissionCount,
              wrongCount: totals.wrongCount,
              skippedCount: totals.skippedCount,
              ...(totals.pendingCount > 0 ? { pendingCount: totals.pendingCount } : {}),
              updatedAt: Math.max(existing.updatedAt, gradedAt),
            },
          }
          return {
            ...prev,
            schemaVersion: resolveSchemaVersion(prev.schemaVersion, prev.activeRuns, nextSettledRuns),
            updatedAt: Math.max(prev.updatedAt, gradedAt),
            settledRuns: nextSettledRuns,
          }
        }

        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) return prev
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
        const pack = packsRef.current[existingRun.subjectCode]
        const question = pack?.questions.find((q) => q.id === questionId)
        const maxScore = question ? getQuestionMaxScore(question) : 4
        const cleanRubric = completeRubricScores(question?.rubric, update.rubricScores)
        const override =
          typeof update.manualScoreOverride === 'number' && Number.isFinite(update.manualScoreOverride)
            ? Math.min(maxScore, Math.max(0, roundToHalf(update.manualScoreOverride)))
            : undefined
        const gradedAt = Math.max(now, (oldDraft.selfGradedAt ?? 0) + 1, oldDraft.updatedAt + 1)
        const {
          manualScoreOverride: _oldOv,
          aiComment: _oldAiComment,
          rubricScores: _oldRubric,
          ...restDraft
        } = oldDraft
        const nextAiComment = update.aiComment?.trim() || undefined
        const nextDraft: DraftItem = {
          ...restDraft,
          revealed: true,
          revealedAt: gradedAt,
          gradingStatus: update.gradingStatus,
          ...(cleanRubric ? { rubricScores: cleanRubric } : {}),
          ...(override !== undefined ? { manualScoreOverride: override } : {}),
          selfGradedAt: gradedAt,
          ...(nextAiComment ? { aiComment: nextAiComment } : {}),
          updatedAt: gradedAt,
        }
        const nextActiveRuns = {
          ...prev.activeRuns,
          [runId]: {
            ...existingRun,
            currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
            updatedAt: Math.max(existingRun.updatedAt, gradedAt),
            drafts: {
              ...existingRun.drafts,
              [questionId]: nextDraft,
            },
          },
        }
        return {
          ...prev,
          schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActiveRuns, prev.settledRuns),
          updatedAt: Math.max(prev.updatedAt, gradedAt),
          activeRuns: nextActiveRuns,
        }
      })
    },
    [commitProgress, packsRef],
  )

  const handleApplyAiGrades = useCallback(
    (
      runId: string,
      parsedItems: readonly ParsedAiGradeItem[],
      isSettled: boolean,
      opts?: { appendCommentToNote?: boolean },
    ) => {
      if (parsedItems.length === 0) return
      const now = Date.now()
      let appliedCount = 0
      let rejectedBindingCount = 0
      let ignoredOutOfScopeCount = 0
      const byQid = new Map(parsedItems.map((it) => [it.questionId, it]))
      const appendComment = Boolean(opts?.appendCommentToNote)

      commitProgress(
        (prev) => {
          if (isSettled) {
            const existing = getOwnRecord(prev.settledRuns, runId)
            if (!existing) return prev
            const pack = packsRef.current[existing.subjectCode]
            const qById = new Map((pack?.questions ?? []).map((q) => [q.id, q]))
            const pendingSubjectiveIds = new Set(
              existing.items
                .filter(
                  (item) =>
                    item.gradingStatus === 'pending' &&
                    qById.get(item.questionId)?.type === 'short_answer' &&
                    (item.textAnswer ?? '').trim().length > 0,
                )
                .map((item) => item.questionId),
            )
            const restrictToPending = pendingSubjectiveIds.size > 0
            let latestTs = existing.updatedAt
            const nextNotes = { ...prev.questionNotes }

            const nextItems = existing.items.map((it) => {
              const parsed = byQid.get(it.questionId)
              if (!parsed || !isSubjectiveSettledItem(it)) return it
              if (restrictToPending && !pendingSubjectiveIds.has(it.questionId)) {
                ignoredOutOfScopeCount += 1
                return it
              }
              if (!matchesAiGradeBinding(parsed, runId, it.textAnswer)) {
                rejectedBindingCount += 1
                return it
              }
              const question = qById.get(it.questionId)
              const maxScore = question ? getQuestionMaxScore(question) : it.maxScore
              const cleanRubric = completeRubricScores(question?.rubric, parsed.rubricScores)
              const override =
                parsed.manualScoreOverride !== undefined
                  ? Math.min(maxScore, Math.max(0, roundToHalf(parsed.manualScoreOverride)))
                  : undefined
              const scored = scoreSubjectiveQuestion({
                rubric: question?.rubric,
                maxScore,
                rubricScores: cleanRubric,
                manualScoreOverride: override,
                gradingStatus: 'ai_assisted',
              })
              const gradedAt = Math.max(now, (it.selfGradedAt ?? 0) + 1)
              latestTs = Math.max(latestTs, gradedAt)
              appliedCount += 1

              const {
                manualScoreOverride: _oldOv,
                aiComment: _oldAiComment,
                rubricScores: _oldRubric,
                ...restItem
              } = it
              let nextReviewNote = it.reviewNote
              let nextReviewNoteUpdatedAt = it.reviewNoteUpdatedAt
              if (appendComment && parsed.comment) {
                const tag = `[AI评语] ${parsed.comment}`
                const base = (it.reviewNote ?? '').trim()
                if (!base.includes(tag)) {
                  nextReviewNote = base ? `${base}\n${tag}` : tag
                  nextReviewNoteUpdatedAt = Math.max(gradedAt, (it.reviewNoteUpdatedAt ?? 0) + 1)
                  latestTs = Math.max(latestTs, nextReviewNoteUpdatedAt)
                  const existingCanonical = getOwnRecord(nextNotes, String(it.canonicalId))
                  const mergedNoteText = mergeReviewNoteIntoCanonicalNote({
                    existingCanonicalText: existingCanonical?.text,
                    originalNote: it.note,
                    prevReviewNote: it.reviewNote,
                    nextReviewNote,
                  })
                  if (mergedNoteText) {
                    const noteUpdatedAt = Math.max(nextReviewNoteUpdatedAt, (existingCanonical?.updatedAt ?? 0) + 1)
                    latestTs = Math.max(latestTs, noteUpdatedAt)
                    nextNotes[String(it.canonicalId)] = {
                      canonicalId: it.canonicalId,
                      text: mergedNoteText,
                      updatedAt: noteUpdatedAt,
                    }
                  }
                }
              }

              return {
                ...restItem,
                questionType: 'short_answer' as const,
                earnedScore: scored.earnedScore,
                maxScore,
                outcome: scored.outcome,
                gradingStatus: 'ai_assisted' as const,
                ...(cleanRubric ? { rubricScores: cleanRubric } : {}),
                ...(override !== undefined ? { manualScoreOverride: override } : {}),
                selfGradedAt: gradedAt,
                ...(parsed.comment ? { aiComment: parsed.comment } : {}),
                ...(nextReviewNote !== undefined ? { reviewNote: nextReviewNote } : {}),
                ...(nextReviewNoteUpdatedAt !== undefined ? { reviewNoteUpdatedAt: nextReviewNoteUpdatedAt } : {}),
              }
            })

            if (appliedCount === 0) return prev
            const totals = recomputeSettledRunTotals(nextItems)
            const { pendingCount: _oldPending, ...restRun } = existing
            const nextSettledRuns = {
              ...prev.settledRuns,
              [runId]: {
                ...restRun,
                items: nextItems,
                totalScore: totals.totalScore,
                maxScore: totals.maxScore,
                correctCount: totals.correctCount,
                omissionCount: totals.omissionCount,
                wrongCount: totals.wrongCount,
                skippedCount: totals.skippedCount,
                ...(totals.pendingCount > 0 ? { pendingCount: totals.pendingCount } : {}),
                updatedAt: latestTs,
              },
            }
            return {
              ...prev,
              schemaVersion: resolveSchemaVersion(prev.schemaVersion, prev.activeRuns, nextSettledRuns),
              updatedAt: Math.max(prev.updatedAt, latestTs),
              questionNotes: nextNotes,
              settledRuns: nextSettledRuns,
            }
          }

          const existingRun = getOwnRecord(prev.activeRuns, runId)
          if (!existingRun) return prev
          const pack = packsRef.current[existingRun.subjectCode]
          const qById = new Map((pack?.questions ?? []).map((q) => [q.id, q]))
          const nextDrafts = { ...existingRun.drafts }
          const nextNotes = { ...prev.questionNotes }
          let latestTs = existingRun.updatedAt

          for (const qid of existingRun.questionIds) {
            const parsed = byQid.get(qid)
            if (!parsed) continue
            const question = qById.get(qid)
            if (question && question.type !== 'short_answer') continue
            const oldDraft = nextDrafts[qid] ?? {
              selected: [],
              excluded: [],
              note: '',
              updatedAt: 0,
            }
            if (!matchesAiGradeBinding(parsed, runId, oldDraft.textAnswer)) {
              rejectedBindingCount += 1
              continue
            }
            const cleanRubric = completeRubricScores(question?.rubric, parsed.rubricScores)
            const maxScore = question ? getQuestionMaxScore(question) : parsed.maxScore
            const override =
              parsed.manualScoreOverride !== undefined
                ? Math.min(maxScore, Math.max(0, roundToHalf(parsed.manualScoreOverride)))
                : undefined
            const gradedAt = Math.max(now, (oldDraft.selfGradedAt ?? 0) + 1, oldDraft.updatedAt + 1)
            latestTs = Math.max(latestTs, gradedAt)
            appliedCount += 1

            let nextNote = oldDraft.note
            let nextNoteUpdatedAt = oldDraft.noteUpdatedAt
            if (appendComment && parsed.comment) {
              const tag = `[AI评语] ${parsed.comment}`
              const cid = question?.canonicalId ?? qid
              const existingCanonical = getOwnRecord(nextNotes, String(cid))
              const currentRunNote = oldDraft.note
              // Keep the draft note scoped to the current run; the canonical note
              // stores it as a separate `[本轮笔记]` section alongside history.
              const base = currentRunNote.trim()
              if (!currentRunNote.includes(tag)) {
                nextNote = base ? `${base}\n${tag}` : tag
                nextNoteUpdatedAt = Math.max(
                  gradedAt,
                  (oldDraft.noteUpdatedAt ?? oldDraft.updatedAt ?? 0) + 1,
                  (existingCanonical?.updatedAt ?? 0) + 1,
                )
                latestTs = Math.max(latestTs, nextNoteUpdatedAt)
                nextNotes[String(cid)] = {
                  canonicalId: cid,
                  text: mergeActiveRunNoteIntoCanonicalNote({
                    existingCanonicalText: existingCanonical?.text,
                    prevRunNote: currentRunNote,
                    nextRunNote: nextNote,
                  }),
                  updatedAt: nextNoteUpdatedAt,
                }
              }
            }

            const {
              manualScoreOverride: _oldOv,
              aiComment: _oldAiComment,
              rubricScores: _oldRubric,
              ...restDraft
            } = oldDraft
            nextDrafts[qid] = {
              ...restDraft,
              note: nextNote,
              ...(nextNoteUpdatedAt !== undefined ? { noteUpdatedAt: nextNoteUpdatedAt } : {}),
              revealed: true,
              revealedAt: gradedAt,
              gradingStatus: 'ai_assisted',
              ...(cleanRubric ? { rubricScores: cleanRubric } : {}),
              ...(override !== undefined ? { manualScoreOverride: override } : {}),
              selfGradedAt: gradedAt,
              ...(parsed.comment ? { aiComment: parsed.comment } : {}),
              updatedAt: gradedAt,
            }
          }

          if (appliedCount === 0) return prev
          const nextActiveRuns = {
            ...prev.activeRuns,
            [runId]: {
              ...existingRun,
              currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
              updatedAt: latestTs,
              drafts: nextDrafts,
            },
          }
          return {
            ...prev,
            schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActiveRuns, prev.settledRuns),
            updatedAt: Math.max(prev.updatedAt, latestTs),
            questionNotes: nextNotes,
            activeRuns: nextActiveRuns,
          }
        },
        isSettled ? { urgentSync: true } : undefined,
      )

      if (appliedCount > 0) {
        const ignoredHint = ignoredOutOfScopeCount > 0 ? `，已忽略 ${ignoredOutOfScopeCount} 道非待评题` : ''
        notify(`已成功回填 ${appliedCount} 道主观题 AI 评分${ignoredHint}`, 'success')
      } else if (rejectedBindingCount > 0) {
        notify('AI 评分回执与当前练习轮次或作答摘要不匹配，未回填任何评分', 'error')
      } else if (ignoredOutOfScopeCount > 0) {
        notify('该回执仅包含本轮已评分题；待评题存在时仅允许回填待评主观题', 'info')
      } else {
        notify('未匹配到可更新的主观题', 'info')
      }
    },
    [commitProgress, notify, packsRef],
  )

  const handleUpdateSettledReviewNote = useCallback(
    (runId: string, questionId: number, canonicalId: number, note: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existing = getOwnRecord(prev.settledRuns, runId)
        if (!existing) return prev
        const targetItem = existing.items.find((item) => item.questionId === questionId)
        if (!targetItem) return prev
        if ((targetItem.reviewNote ?? '') === note) return prev
        const existingCanonical = getOwnRecord(prev.questionNotes, String(canonicalId))
        const editedAt = Math.max(now, (targetItem.reviewNoteUpdatedAt ?? 0) + 1)
        const nextCanonicalText = mergeReviewNoteIntoCanonicalNote({
          existingCanonicalText: existingCanonical?.text,
          originalNote: targetItem.note,
          prevReviewNote: targetItem.reviewNote,
          nextReviewNote: note,
        })
        const nextCanonicalAt = Math.max(editedAt, (existingCanonical?.updatedAt ?? 0) + 1)
        const shouldUpdateCanonical =
          nextCanonicalText !== (existingCanonical?.text?.trim() ?? '') &&
          (Boolean(nextCanonicalText) || Boolean(existingCanonical))
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, shouldUpdateCanonical ? nextCanonicalAt : editedAt),
          questionNotes: shouldUpdateCanonical
            ? {
                ...prev.questionNotes,
                [String(canonicalId)]: {
                  canonicalId,
                  text: nextCanonicalText,
                  updatedAt: nextCanonicalAt,
                },
              }
            : prev.questionNotes,
          settledRuns: {
            ...prev.settledRuns,
            [runId]: {
              ...existing,
              updatedAt: Math.max(existing.updatedAt, editedAt),
              items: existing.items.map((it) =>
                it.questionId === questionId ? { ...it, reviewNote: note, reviewNoteUpdatedAt: editedAt } : it,
              ),
            },
          },
        }
      })
    },
    [commitProgress],
  )

  const handleUpdateMistakeAnnotation = useCallback(
    (runId: string, questionId: number, reasons: MistakeReason[], note: string, isSettled = true) => {
      const now = Date.now()
      commitProgress((prev) => {
        const selectedReasons = new Set(reasons)
        const uniqueReasons = MISTAKE_REASON_OPTIONS.filter((option) => selectedReasons.has(option.value))
          .map((option) => option.value)
          .sort(compareStrings)
        const trimmedNote = note.trim()

        if (!isSettled) {
          const existingRun = getOwnRecord(prev.activeRuns, runId)
          if (existingRun) {
            const oldDraft = existingRun.drafts[questionId] ?? {
              selected: [],
              excluded: [],
              note: '',
              updatedAt: 0,
            }
            const previousAnnotation = oldDraft.mistakeAnnotation
            if (!previousAnnotation && uniqueReasons.length === 0 && !trimmedNote) return prev
            const previousSortedReasons = previousAnnotation
              ? Array.from(new Set(previousAnnotation.reasons)).sort(compareStrings)
              : []
            if (
              previousAnnotation &&
              previousAnnotation.note === trimmedNote &&
              previousSortedReasons.length === uniqueReasons.length &&
              previousSortedReasons.every((reason, index) => reason === uniqueReasons[index])
            ) {
              return prev
            }
            const editedAt = Math.max(now, (previousAnnotation?.updatedAt ?? 0) + 1, oldDraft.updatedAt + 1)
            const mistakeAnnotation = { reasons: uniqueReasons, note: trimmedNote, updatedAt: editedAt }
            return {
              ...prev,
              updatedAt: Math.max(prev.updatedAt, editedAt),
              activeRuns: {
                ...prev.activeRuns,
                [runId]: {
                  ...existingRun,
                  currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
                  updatedAt: Math.max(existingRun.updatedAt, editedAt),
                  drafts: {
                    ...existingRun.drafts,
                    [questionId]: {
                      ...oldDraft,
                      mistakeAnnotation,
                      updatedAt: editedAt,
                    },
                  },
                },
              },
            }
          }
          // The active run was settled just before a debounced annotation flush ran
          // (e.g. submitting within the autosave window). Fall through and persist the
          // annotation on the matching settled item instead of silently dropping it.
        }

        const existing = getOwnRecord(prev.settledRuns, runId)
        if (!existing) return prev
        const previousAnnotation = existing.items.find((item) => item.questionId === questionId)?.mistakeAnnotation
        if (!previousAnnotation && uniqueReasons.length === 0 && !trimmedNote) return prev
        const previousSortedReasons = previousAnnotation
          ? Array.from(new Set(previousAnnotation.reasons)).sort(compareStrings)
          : []
        if (
          previousAnnotation &&
          previousAnnotation.note === trimmedNote &&
          previousSortedReasons.length === uniqueReasons.length &&
          previousSortedReasons.every((reason, index) => reason === uniqueReasons[index])
        ) {
          return prev
        }
        const editedAt = Math.max(now, (previousAnnotation?.updatedAt ?? 0) + 1)
        const mistakeAnnotation = { reasons: uniqueReasons, note: trimmedNote, updatedAt: editedAt }
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          settledRuns: {
            ...prev.settledRuns,
            [runId]: {
              ...existing,
              updatedAt: Math.max(existing.updatedAt, editedAt),
              items: existing.items.map((it) =>
                it.questionId === questionId
                  ? {
                      ...it,
                      mistakeAnnotation,
                    }
                  : it,
              ),
            },
          },
        }
      })
    },
    [commitProgress],
  )

  return {
    handleUpdateSubjectiveGrade,
    handleApplyAiGrades,
    handleUpdateSettledReviewNote,
    handleUpdateMistakeAnnotation,
  }
}
