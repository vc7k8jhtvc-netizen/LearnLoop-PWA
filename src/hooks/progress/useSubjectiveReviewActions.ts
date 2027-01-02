import { useCallback } from 'preact/hooks'
import {
  computeAiGradeVersion,
  computeAnswerDigest,
  matchesAiGradeBinding,
  type AiGradeVersionSnapshot,
} from '../../lib/aiGradeBinding'
import type { ParsedAiGradeItem } from '../../lib/aiGradeImport'
import { AI_NOTE_MAX_CHARS } from '../../lib/aiNote'
import { clipAiText } from '../../lib/aiBudget'
import { compareStrings } from '../../lib/merge/fingerprint'
import { MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'
import { mergeActiveRunNoteIntoCanonicalNote, mergeReviewNoteIntoCanonicalNote } from '../../lib/noteMerge'
import { getOwn, sanitizeRubricScores } from '../../lib/progressSanitize'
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
 * Unknown rubric keys (e.g. from an older pack version or stale AI receipt) are dropped
 * against the current rubric whitelist before persistence.
 */
function completeRubricScores(
  rubric: readonly RubricItem[] | undefined,
  raw: Record<string, RubricHitState> | undefined,
): Record<string, RubricHitState> | undefined {
  const clean = sanitizeRubricScores(raw)
  if (!clean || Object.keys(clean).length === 0) return undefined
  if (!rubric || rubric.length === 0) return undefined
  const completed: Record<string, RubricHitState> = {}
  for (const item of rubric) {
    completed[item.id] = Object.prototype.hasOwnProperty.call(clean, item.id) ? clean[item.id] : 0
  }
  return completed
}

/** Strict receipt binding: missing runId/answerDigest or an empty answer never passes. */
function matchesStrictAiGradeBinding(
  parsed: Pick<ParsedAiGradeItem, 'runId' | 'answerDigest'>,
  runId: string,
  currentAnswer: string | undefined,
): boolean {
  if (!currentAnswer || currentAnswer.trim().length === 0) return false
  if (typeof parsed.runId !== 'string' || parsed.runId.trim() !== runId.trim()) return false
  if (typeof parsed.answerDigest !== 'string') return false
  if (parsed.answerDigest.trim() !== computeAnswerDigest(currentAnswer)) return false
  return matchesAiGradeBinding(parsed, runId, currentAnswer)
}

/**
 * Appends an `[AI评语]` block to a note while enforcing the shared 12000-char note cap.
 * Existing note content is never shortened: when no room remains, the append is refused.
 */
type AppendAiCommentResult =
  { status: 'appended'; note: string; truncated: boolean } | { status: 'skipped' } | { status: 'note_full' }

function appendAiCommentToNote(baseRaw: string, comment: string): AppendAiCommentResult {
  const commentText = comment.trim()
  if (!commentText) return { status: 'skipped' }
  const header = '[AI评语] '
  if (baseRaw.includes(`${header}${commentText}`)) return { status: 'skipped' }
  const separator = baseRaw.length > 0 ? '\n' : ''
  const available = AI_NOTE_MAX_CHARS - baseRaw.length - separator.length - header.length
  if (available < 1) return { status: 'note_full' }
  const fitsFully = commentText.length <= available
  const appendedComment = fitsFully ? commentText : clipAiText(commentText, available)
  return {
    status: 'appended',
    note: `${baseRaw}${separator}${header}${appendedComment}`,
    truncated: !fitsFully,
  }
}

function freezeDraftFieldVersions(draft: DraftItem): Pick<DraftItem, 'selectionUpdatedAt' | 'flaggedUpdatedAt'> {
  return {
    selectionUpdatedAt: draft.selectionUpdatedAt ?? draft.updatedAt,
    flaggedUpdatedAt: draft.flaggedUpdatedAt ?? draft.updatedAt,
  }
}

/**
 * Post-answer review and subjective grading handlers: self-grading rubrics,
 * AI grade backfill, settled review notes, and structured mistake annotations.
 */
export function useSubjectiveReviewActions({ packsRef, commitProgress, notify }: SubjectiveReviewDeps) {
  const handleUpdateSubjectiveGrade = useCallback(
    (runId: string, questionId: number, update: SubjectiveGradeUpdate, isSettled = false) => {
      const now = Date.now()
      let missingRubricRejected = false
      commitProgress((prev) => {
        if (isSettled) {
          const existing = getOwnRecord(prev.settledRuns, runId)
          if (!existing) return prev
          const targetItem = existing.items.find((it) => it.questionId === questionId)
          if (!targetItem || !isSubjectiveSettledItem(targetItem)) return prev
          const pack = getOwn(packsRef.current, existing.subjectCode)
          const question = pack?.questions.find((q) => q.id === questionId)
          const maxScore = question ? getQuestionMaxScore(question) : targetItem.maxScore
          const override =
            typeof update.manualScoreOverride === 'number' && Number.isFinite(update.manualScoreOverride)
              ? Math.min(maxScore, Math.max(0, roundToHalf(update.manualScoreOverride)))
              : undefined
          const hasRubric = Boolean(question?.rubric && question.rubric.length > 0)
          if (!hasRubric && override === undefined) {
            // Never silently score a rubric-less/missing subjective item as zero.
            missingRubricRejected = true
            return prev
          }
          const cleanRubric = completeRubricScores(question?.rubric, update.rubricScores)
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
        const pack = getOwn(packsRef.current, existingRun.subjectCode)
        const question = pack?.questions.find((q) => q.id === questionId)
        const maxScore = question ? getQuestionMaxScore(question) : 4
        const override =
          typeof update.manualScoreOverride === 'number' && Number.isFinite(update.manualScoreOverride)
            ? Math.min(maxScore, Math.max(0, roundToHalf(update.manualScoreOverride)))
            : undefined
        const hasRubric = Boolean(question?.rubric && question.rubric.length > 0)
        if (!hasRubric && override === undefined) {
          missingRubricRejected = true
          return prev
        }
        const cleanRubric = completeRubricScores(question?.rubric, update.rubricScores)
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
          ...freezeDraftFieldVersions(oldDraft),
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
      if (missingRubricRejected) {
        notify('题库缺少该题评分细则，无法按要点计分；请填写总分覆盖或稍后重试', 'error')
      }
    },
    [commitProgress, notify, packsRef],
  )

  const handleApplyAiGrades = useCallback(
    (
      runId: string,
      parsedItems: readonly ParsedAiGradeItem[],
      isSettled: boolean,
      opts?: { appendCommentToNote?: boolean; gradingVersionSnapshot?: AiGradeVersionSnapshot },
    ) => {
      if (parsedItems.length === 0) return
      const now = Date.now()
      let appliedCount = 0
      let rejectedBindingCount = 0
      let ignoredOutOfScopeCount = 0
      let missingRubricCount = 0
      let truncatedNoteCount = 0
      let fullNoteCount = 0
      let changedGradingCount = 0
      const byQid = new Map(parsedItems.map((it) => [it.questionId, it]))
      const appendComment = Boolean(opts?.appendCommentToNote)
      const gradingVersionSnapshot = opts?.gradingVersionSnapshot

      commitProgress(
        (prev) => {
          if (isSettled) {
            const existing = getOwnRecord(prev.settledRuns, runId)
            if (!existing) return prev
            const pack = getOwn(packsRef.current, existing.subjectCode)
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
            const restrictToPending = !gradingVersionSnapshot && pendingSubjectiveIds.size > 0
            let latestTs = existing.updatedAt
            const nextNotes = { ...prev.questionNotes }

            const nextItems = existing.items.map((it) => {
              const parsed = byQid.get(it.questionId)
              if (!parsed || !isSubjectiveSettledItem(it)) return it
              if (gradingVersionSnapshot) {
                if (gradingVersionSnapshot.runId !== runId) {
                  changedGradingCount += 1
                  return it
                }
                if (!gradingVersionSnapshot.versionsByQuestionId.has(it.questionId)) {
                  ignoredOutOfScopeCount += 1
                  return it
                }
              }
              if ((it.textAnswer ?? '').trim().length === 0) {
                ignoredOutOfScopeCount += 1
                return it
              }
              if (restrictToPending && !pendingSubjectiveIds.has(it.questionId)) {
                ignoredOutOfScopeCount += 1
                return it
              }
              if (!matchesStrictAiGradeBinding(parsed, runId, it.textAnswer)) {
                rejectedBindingCount += 1
                return it
              }
              if (
                gradingVersionSnapshot &&
                gradingVersionSnapshot.versionsByQuestionId.get(it.questionId) !== computeAiGradeVersion(it)
              ) {
                changedGradingCount += 1
                return it
              }
              const question = qById.get(it.questionId)
              const maxScore = question ? getQuestionMaxScore(question) : it.maxScore
              const override =
                parsed.manualScoreOverride !== undefined && Number.isFinite(parsed.manualScoreOverride)
                  ? Math.min(maxScore, Math.max(0, roundToHalf(parsed.manualScoreOverride)))
                  : undefined
              const hasRubric = Boolean(question?.rubric && question.rubric.length > 0)
              if (!hasRubric && override === undefined) {
                missingRubricCount += 1
                return it
              }
              const cleanRubric = completeRubricScores(question?.rubric, parsed.rubricScores)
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
                const appended = appendAiCommentToNote(it.reviewNote ?? '', parsed.comment)
                if (appended.status === 'note_full') {
                  fullNoteCount += 1
                } else if (appended.status === 'appended') {
                  if (appended.truncated) truncatedNoteCount += 1
                  nextReviewNote = appended.note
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
          const pack = getOwn(packsRef.current, existingRun.subjectCode)
          const qById = new Map((pack?.questions ?? []).map((q) => [q.id, q]))
          const nextDrafts = { ...existingRun.drafts }
          const nextNotes = { ...prev.questionNotes }
          let latestTs = existingRun.updatedAt

          for (const qid of existingRun.questionIds) {
            const parsed = byQid.get(qid)
            if (!parsed) continue
            const question = qById.get(qid)
            if (!question || question.type !== 'short_answer') {
              ignoredOutOfScopeCount += 1
              continue
            }
            const oldDraft = nextDrafts[qid] ?? {
              selected: [],
              excluded: [],
              note: '',
              updatedAt: 0,
            }
            if (gradingVersionSnapshot) {
              if (gradingVersionSnapshot.runId !== runId) {
                changedGradingCount += 1
                continue
              }
              if (!gradingVersionSnapshot.versionsByQuestionId.has(qid)) {
                ignoredOutOfScopeCount += 1
                continue
              }
            }
            if ((oldDraft.textAnswer ?? '').trim().length === 0) {
              ignoredOutOfScopeCount += 1
              continue
            }
            if (!matchesStrictAiGradeBinding(parsed, runId, oldDraft.textAnswer)) {
              rejectedBindingCount += 1
              continue
            }
            if (
              gradingVersionSnapshot &&
              gradingVersionSnapshot.versionsByQuestionId.get(qid) !== computeAiGradeVersion(oldDraft)
            ) {
              changedGradingCount += 1
              continue
            }
            const hasRubric = Boolean(question.rubric && question.rubric.length > 0)
            const override =
              parsed.manualScoreOverride !== undefined && Number.isFinite(parsed.manualScoreOverride)
                ? Math.min(getQuestionMaxScore(question), Math.max(0, roundToHalf(parsed.manualScoreOverride)))
                : undefined
            if (!hasRubric && override === undefined) {
              missingRubricCount += 1
              continue
            }
            const cleanRubric = completeRubricScores(question.rubric, parsed.rubricScores)
            const gradedAt = Math.max(now, (oldDraft.selfGradedAt ?? 0) + 1, oldDraft.updatedAt + 1)
            latestTs = Math.max(latestTs, gradedAt)
            appliedCount += 1

            let nextNote = oldDraft.note
            let nextNoteUpdatedAt = oldDraft.noteUpdatedAt
            if (appendComment && parsed.comment) {
              const cid = question.canonicalId
              const existingCanonical = getOwnRecord(nextNotes, String(cid))
              const currentRunNote = oldDraft.note
              // Keep the draft note scoped to the current run; the canonical note
              // stores it as a separate `[本轮笔记]` section alongside history.
              const appended = appendAiCommentToNote(currentRunNote, parsed.comment)
              if (appended.status === 'note_full') {
                fullNoteCount += 1
              } else if (appended.status === 'appended') {
                if (appended.truncated) truncatedNoteCount += 1
                nextNote = appended.note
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
              ...freezeDraftFieldVersions(oldDraft),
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
        const hints: string[] = []
        if (rejectedBindingCount > 0) hints.push(`已跳过 ${rejectedBindingCount} 道轮次或作答摘要不匹配的题`)
        if (ignoredOutOfScopeCount > 0) hints.push(`已忽略 ${ignoredOutOfScopeCount} 道非待评题`)
        if (missingRubricCount > 0) hints.push(`已跳过 ${missingRubricCount} 道缺少评分细则题`)
        if (changedGradingCount > 0) hints.push(`已跳过 ${changedGradingCount} 道评分已变化的主观题`)
        if (truncatedNoteCount > 0) hints.push(`${truncatedNoteCount} 条 AI 评语超过 ${AI_NOTE_MAX_CHARS} 字已截断`)
        if (fullNoteCount > 0) hints.push(`${fullNoteCount} 条因笔记已满未追加`)
        const hint = hints.length > 0 ? `，${hints.join('，')}` : ''
        notify(`已成功回填 ${appliedCount} 道主观题 AI 评分${hint}`, 'success')
      } else if (rejectedBindingCount > 0) {
        notify('AI 评分回执与当前练习轮次或作答摘要不匹配，未回填任何评分', 'error')
      } else if (changedGradingCount > 0) {
        notify(`AI 批改期间有 ${changedGradingCount} 道题的评分已变化，已保留最新评分，未回填任何结果`, 'info')
      } else if (missingRubricCount > 0) {
        notify(`已跳过 ${missingRubricCount} 道缺少评分细则的主观题，未回填任何评分`, 'error')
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
        const resolvedCanonicalId =
          Number.isFinite(targetItem.canonicalId) && targetItem.canonicalId > 0 ? targetItem.canonicalId : canonicalId
        const existingCanonical = getOwnRecord(prev.questionNotes, String(resolvedCanonicalId))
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
                [String(resolvedCanonicalId)]: {
                  canonicalId: resolvedCanonicalId,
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
                      ...freezeDraftFieldVersions(oldDraft),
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
