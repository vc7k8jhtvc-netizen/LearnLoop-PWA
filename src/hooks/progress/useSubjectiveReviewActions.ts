import { useCallback } from 'preact/hooks'
import type { ParsedAiGradeItem } from '../../lib/aiGradeImport'
import { MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'
import { sanitizeRubricScores } from '../../lib/progressSanitize'
import { recomputeSettledRunTotals } from '../../lib/runBuilder'
import { getQuestionMaxScore, roundToHalf, scoreSubjectiveQuestion } from '../../lib/scoring'
import type { DraftItem, MistakeReason } from '../../types'
import {
  type SubjectiveGradeUpdate,
  type UseProgressActionsOptions,
  getOwnRecord,
  resolveSchemaVersion,
} from './shared'

type SubjectiveReviewDeps = Pick<UseProgressActionsOptions, 'packsRef' | 'commitProgress' | 'notify'>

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
          if (!targetItem) return prev
          const pack = packsRef.current[existing.subjectCode]
          const question = pack?.questions.find((q) => q.id === questionId)
          const maxScore = question ? getQuestionMaxScore(question) : targetItem.maxScore
          const cleanRubric = sanitizeRubricScores(update.rubricScores) ?? {}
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
          const nextItems = existing.items.map((it) => {
            if (it.questionId !== questionId) return it
            const { manualScoreOverride: _oldOv, aiComment: oldAiComment, ...restItem } = it
            const nextAiComment = update.aiComment !== undefined ? update.aiComment.trim() || undefined : oldAiComment
            return {
              ...restItem,
              questionType: 'short_answer' as const,
              earnedScore: scored.earnedScore,
              maxScore,
              outcome: scored.outcome,
              gradingStatus: update.gradingStatus,
              rubricScores: cleanRubric,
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
        const cleanRubric = sanitizeRubricScores(update.rubricScores) ?? {}
        const override =
          typeof update.manualScoreOverride === 'number' && Number.isFinite(update.manualScoreOverride)
            ? Math.min(maxScore, Math.max(0, roundToHalf(update.manualScoreOverride)))
            : undefined
        const gradedAt = Math.max(now, (oldDraft.selfGradedAt ?? 0) + 1, oldDraft.updatedAt + 1)
        const { manualScoreOverride: _oldOv, aiComment: oldAiComment, ...restDraft } = oldDraft
        const nextAiComment = update.aiComment !== undefined ? update.aiComment.trim() || undefined : oldAiComment
        const nextDraft: DraftItem = {
          ...restDraft,
          revealed: true,
          gradingStatus: update.gradingStatus,
          rubricScores: cleanRubric,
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
      const byQid = new Map(parsedItems.map((it) => [it.questionId, it]))
      const appendComment = Boolean(opts?.appendCommentToNote)

      commitProgress(
        (prev) => {
          if (isSettled) {
            const existing = getOwnRecord(prev.settledRuns, runId)
            if (!existing) return prev
            const pack = packsRef.current[existing.subjectCode]
            const qById = new Map((pack?.questions ?? []).map((q) => [q.id, q]))
            let latestTs = existing.updatedAt
            const nextNotes = { ...prev.questionNotes }

            const nextItems = existing.items.map((it) => {
              const parsed = byQid.get(it.questionId)
              if (!parsed) return it
              const question = qById.get(it.questionId)
              const maxScore = question ? getQuestionMaxScore(question) : it.maxScore
              const cleanRubric = sanitizeRubricScores(parsed.rubricScores) ?? {}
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

              const { manualScoreOverride: _oldOv, ...restItem } = it
              let nextReviewNote = it.reviewNote
              let nextReviewNoteUpdatedAt = it.reviewNoteUpdatedAt
              if (appendComment && parsed.comment) {
                const tag = `[AI评语] ${parsed.comment}`
                const base = (it.reviewNote ?? '').trim()
                if (!base.includes(tag)) {
                  nextReviewNote = base ? `${base}\n${tag}` : tag
                  nextReviewNoteUpdatedAt = Math.max(gradedAt, (it.reviewNoteUpdatedAt ?? 0) + 1)
                  latestTs = Math.max(latestTs, nextReviewNoteUpdatedAt)
                  if (!getOwnRecord(nextNotes, String(it.canonicalId))) {
                    nextNotes[String(it.canonicalId)] = {
                      canonicalId: it.canonicalId,
                      text: nextReviewNote,
                      updatedAt: nextReviewNoteUpdatedAt,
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
                rubricScores: cleanRubric,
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
            const oldDraft = nextDrafts[qid] ?? {
              selected: [],
              excluded: [],
              note: '',
              updatedAt: 0,
            }
            const cleanRubric = sanitizeRubricScores(parsed.rubricScores) ?? {}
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
              const base = oldDraft.note.trim()
              if (!base.includes(tag)) {
                nextNote = base ? `${base}\n${tag}` : tag
                const cid = question?.canonicalId ?? qid
                nextNoteUpdatedAt = Math.max(
                  gradedAt,
                  (oldDraft.noteUpdatedAt ?? 0) + 1,
                  (nextNotes[String(cid)]?.updatedAt ?? 0) + 1,
                )
                latestTs = Math.max(latestTs, nextNoteUpdatedAt)
                nextNotes[String(cid)] = { canonicalId: cid, text: nextNote, updatedAt: nextNoteUpdatedAt }
              }
            }

            const { manualScoreOverride: _oldOv, ...restDraft } = oldDraft
            nextDrafts[qid] = {
              ...restDraft,
              note: nextNote,
              ...(nextNoteUpdatedAt !== undefined ? { noteUpdatedAt: nextNoteUpdatedAt } : {}),
              revealed: true,
              gradingStatus: 'ai_assisted',
              rubricScores: cleanRubric,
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
        notify(`已成功回填 ${appliedCount} 道主观题 AI 评分`, 'success')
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
        const editedAt = Math.max(now, (targetItem.reviewNoteUpdatedAt ?? 0) + 1)
        const originalNote = targetItem.note.trim()
        const reviewNote = note.trim()
        const questionNoteText = originalNote || reviewNote
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          questionNotes:
            questionNoteText && !getOwnRecord(prev.questionNotes, String(canonicalId))
              ? {
                  ...prev.questionNotes,
                  [String(canonicalId)]: { canonicalId, text: questionNoteText, updatedAt: editedAt },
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
    (runId: string, questionId: number, reasons: MistakeReason[], note: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existing = getOwnRecord(prev.settledRuns, runId)
        if (!existing) return prev
        const selectedReasons = new Set(reasons)
        const uniqueReasons = MISTAKE_REASON_OPTIONS.filter((option) => selectedReasons.has(option.value)).map(
          (option) => option.value,
        )
        const trimmedNote = note.trim()
        const previousAnnotation = existing.items.find((item) => item.questionId === questionId)?.mistakeAnnotation
        if (!previousAnnotation && uniqueReasons.length === 0 && !trimmedNote) return prev
        if (
          previousAnnotation &&
          previousAnnotation.note === trimmedNote &&
          previousAnnotation.reasons.length === uniqueReasons.length &&
          previousAnnotation.reasons.every((reason, index) => reason === uniqueReasons[index])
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
