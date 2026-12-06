import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { pruneSettledRuns, restoreHistoryArchive } from '../lib/historyArchive'
import { MISTAKE_REASON_OPTIONS } from '../lib/mistakeAnnotations'
import {
  type ClearProgressOptions,
  type ClearProgressResult,
  type RestoreProgressReport,
  abandonActiveRun,
  clearProgressRecords,
  restoreProgressFromBackup,
} from '../lib/merge'

import type { ParsedAiGradeItem } from '../lib/aiGradeImport'
import { hasSubjectiveProgressData, sanitizeRubricScores } from '../lib/progressSanitize'
import {
  type StartRunOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
  recomputeSettledRunTotals,
} from '../lib/runBuilder'
import {
  getQuestionMaxScore,
  isMultiSelectQuestionType,
  normalizeOptionIds,
  roundToHalf,
  scoreSubjectiveQuestion,
} from '../lib/scoring'
import { shuffleQuestionsPreservingCases, shuffleWithSeed } from '../lib/shuffle'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  MistakeReason,
  QuestionType,
  RubricHitState,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'

export interface OptionTap {
  previousSelected: string[]
  wasExcluded: boolean
  resultingDraft: Pick<DraftItem, 'selected' | 'excluded' | 'updatedAt'>
}

export interface SubjectiveGradeUpdate {
  rubricScores: Record<string, RubricHitState>
  manualScoreOverride?: number
  gradingStatus: 'self' | 'ai_assisted'
  aiComment?: string
}

export { type StartRunOptions, buildSettledRunFromActive, filterEligibleQuestionIds, normalizeSubtitleQuestionCount }

export interface UseProgressActionsOptions {
  currentSubjectCode: string
  packsRef: MutableRef<Record<string, SubjectPack>>
  progressRef: MutableRef<SyncableProgress>
  settingsRef: MutableRef<LocalSettings>
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

function generateRunId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `run_${Date.now().toString(36)}_${rand}`
}

function getOwnRecord<T>(rec: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!rec) return undefined
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
}

function resolveSchemaVersion(
  prevVersion: 1 | 2,
  activeRuns: Record<string, ActiveRun>,
  settledRuns: Record<string, SettledRun>,
): 1 | 2 {
  if (prevVersion === 2) return 2
  return hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1
}

/**
 * Encapsulates all user practice/progress mutation handlers (starting runs, drafts,
 * option selection/exclusion, submission, notes, deletions, and backup imports).
 */
export function useProgressActions({
  currentSubjectCode,
  packsRef,
  progressRef,
  settingsRef,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  notify,
}: UseProgressActionsOptions) {
  const handleStartRun = useCallback(
    (opts: StartRunOptions) => {
      const subjectCode = opts.subjectCode ?? currentSubjectCode
      const pack = packsRef.current[subjectCode]
      let rawQuestionIds = [...opts.questionIds]
      let subtitle = opts.subtitle

      if (pack) {
        const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, opts.questionIds)
        if (eligibleIds.length === 0) {
          if (isolatedIds.length > 0 && missingIds.length === 0) {
            notify('所选题目均已被隔离，当前无法创建练习', 'info')
          } else if (missingIds.length > 0 && isolatedIds.length === 0) {
            notify('所选题目在当前题库中已缺失，无法创建练习', 'error')
          } else if (isolatedIds.length > 0 || missingIds.length > 0) {
            notify('所选题目均已隔离或缺失，当前没有可练习题目', 'info')
          } else {
            notify('暂无可练习题目', 'info')
          }
          return
        }
        if (isolatedIds.length > 0 || missingIds.length > 0) {
          rawQuestionIds = eligibleIds
          subtitle = normalizeSubtitleQuestionCount(opts.subtitle, eligibleIds.length)
          if (!opts.suppressValidationNotice) {
            notify(
              formatSkippedQuestionsNotice(isolatedIds.length, missingIds.length, eligibleIds.length, '本次实练'),
              'info',
              4500,
            )
          }
        }
      } else if (rawQuestionIds.length === 0) {
        notify('暂无可练习题目', 'info')
        return
      }

      const now = Date.now()
      const runId = generateRunId()
      const useShuffleQuestions = opts.shuffleQuestions ?? Boolean(settingsRef.current.shuffleQuestions)
      const useShuffleOptions = opts.shuffleOptions ?? Boolean(settingsRef.current.shuffleOptions)
      const questionIds =
        useShuffleQuestions && rawQuestionIds.length > 1
          ? pack?.caseMaterials && pack.caseMaterials.length > 0
            ? shuffleQuestionsPreservingCases(
                rawQuestionIds,
                new Map(pack.questions.map((q) => [q.id, q])),
                `q:${runId}`,
              )
            : shuffleWithSeed(rawQuestionIds, `q:${runId}`)
          : rawQuestionIds

      const defaultTimerLimit =
        opts.timerLimitSec !== undefined
          ? opts.timerLimitSec
          : settingsRef.current.defaultMode === 'exam' && (opts.isFullPaper || opts.scopeKind === 'mock')
            ? (pack?.examConfig?.durationSec ?? 9000)
            : undefined

      const newRun: ActiveRun = {
        id: runId,
        subjectCode,
        title: opts.title,
        subtitle,
        scopeKind: opts.scopeKind,
        ...(opts.paperYear ? { paperYear: opts.paperYear } : {}),
        ...(opts.isFullPaper !== undefined ? { isFullPaper: opts.isFullPaper } : {}),
        ...(useShuffleQuestions ? { shuffleQuestions: true } : {}),
        ...(useShuffleOptions ? { shuffleOptions: true } : {}),
        ...(defaultTimerLimit && defaultTimerLimit > 0 ? { timerLimitSec: defaultTimerLimit } : {}),
        mode: settingsRef.current.defaultMode,
        questionIds,
        currentIndex: 0,
        currentIndexUpdatedAt: now,
        drafts: {},
        createdAt: now,
        updatedAt: now,
      }
      commitProgress((prev) => ({
        ...prev,
        updatedAt: now,
        activeRuns: { ...prev.activeRuns, [runId]: newRun },
      }))
      setCurrentSubjectCode(subjectCode)
      onNavigateToPractice(runId, false)
    },
    [commitProgress, currentSubjectCode, notify, onNavigateToPractice, packsRef, setCurrentSubjectCode, settingsRef],
  )

  const handleUpdateDraft = useCallback(
    (runId: string, questionId: number, patch: Partial<DraftItem>) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) {
          // Preserve debounced note edits if the run was just settled remotely during editing
          const settledTarget = getOwnRecord(prev.settledRuns, runId)
          if (settledTarget && patch.note !== undefined) {
            const pack = packsRef.current[settledTarget.subjectCode]
            const q = pack?.questions.find((item) => item.id === questionId)
            const cid = q?.canonicalId ?? questionId
            const settledItem = settledTarget.items.find((item) => item.questionId === questionId)
            if (!settledItem) return prev
            const editedAt = Math.max(
              now,
              (prev.questionNotes[String(cid)]?.updatedAt ?? 0) + 1,
              (settledItem.reviewNoteUpdatedAt ?? 0) + 1,
            )
            return {
              ...prev,
              updatedAt: Math.max(prev.updatedAt, editedAt),
              questionNotes: {
                ...prev.questionNotes,
                [String(cid)]: { canonicalId: cid, text: patch.note, updatedAt: editedAt },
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
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
        const answerChanged =
          patch.selected !== undefined ||
          patch.excluded !== undefined ||
          patch.flagged !== undefined ||
          patch.textAnswer !== undefined ||
          patch.rubricScores !== undefined ||
          patch.manualScoreOverride !== undefined ||
          patch.gradingStatus !== undefined ||
          patch.aiComment !== undefined
        const isNoopEmptyNote = patch.note === '' && !oldDraft.note
        const effectiveNoteChanged = patch.note !== undefined && patch.note !== oldDraft.note && !isNoopEmptyNote
        if (!answerChanged && patch.revealed === undefined && patch.note !== undefined && !effectiveNoteChanged) {
          return prev
        }
        const textAnswerTs =
          patch.textAnswer !== undefined
            ? Math.max(now, (oldDraft.textAnswerUpdatedAt ?? oldDraft.updatedAt) + 1)
            : oldDraft.textAnswerUpdatedAt
        const draftUpdatedAt = answerChanged
          ? Math.max(now, oldDraft.updatedAt + 1, textAnswerTs ?? 0)
          : oldDraft.updatedAt
        const nextDraft: DraftItem = {
          ...oldDraft,
          ...patch,
          ...(textAnswerTs !== undefined && (patch.textAnswer !== undefined || oldDraft.textAnswer !== undefined)
            ? { textAnswerUpdatedAt: textAnswerTs }
            : {}),
          noteUpdatedAt: effectiveNoteChanged ? now : oldDraft.noteUpdatedAt,
          updatedAt: draftUpdatedAt,
        }
        const nextNotes = { ...prev.questionNotes }
        let editedAt = Math.max(now, draftUpdatedAt)
        if (effectiveNoteChanged) {
          const pack = packsRef.current[existingRun.subjectCode]
          const q = pack?.questions.find((item) => item.id === questionId)
          const cid = q?.canonicalId ?? questionId
          editedAt = Math.max(
            editedAt,
            (oldDraft.noteUpdatedAt ?? oldDraft.updatedAt) + 1,
            (nextNotes[String(cid)]?.updatedAt ?? 0) + 1,
          )
          nextDraft.noteUpdatedAt = editedAt
          nextNotes[String(cid)] = { canonicalId: cid, text: patch.note!, updatedAt: editedAt }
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
      })
    },
    [commitProgress, packsRef],
  )

  const handleToggleOption = useCallback(
    (runId: string, questionId: number, questionType: QuestionType, optionId: string): OptionTap | undefined => {
      if (questionType === 'short_answer') return undefined
      const now = Date.now()
      let tap: OptionTap | undefined
      commitProgress((prev) => {
        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) return prev
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
        if (existingRun.mode === 'study' && oldDraft.revealed) return prev
        const nextExcluded = oldDraft.excluded.filter((id) => id !== optionId)
        const nextSelected = !isMultiSelectQuestionType(questionType)
          ? oldDraft.selected.includes(optionId)
            ? []
            : [optionId]
          : oldDraft.selected.includes(optionId)
            ? oldDraft.selected.filter((id) => id !== optionId)
            : normalizeOptionIds([...oldDraft.selected, optionId])
        const updatedAt = Math.max(now, oldDraft.updatedAt + 1)
        const resultingDraft = { selected: nextSelected, excluded: nextExcluded, updatedAt }
        tap = {
          previousSelected: oldDraft.selected,
          wasExcluded: oldDraft.excluded.includes(optionId),
          resultingDraft,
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
                [questionId]: {
                  ...oldDraft,
                  ...resultingDraft,
                },
              },
            },
          },
        }
      })
      return tap
    },
    [commitProgress],
  )

  const handleToggleExclude = useCallback(
    (runId: string, questionId: number, optionId: string, tap?: OptionTap) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) return prev
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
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
        const updatedAt = Math.max(now, oldDraft.updatedAt + 1)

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
                  updatedAt,
                },
              },
            },
          },
        }
      })
    },
    [commitProgress],
  )

  const handleChangeIndex = useCallback(
    (runId: string, index: number) => {
      const now = Date.now()
      commitProgress((prev) => {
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
      })
    },
    [commitProgress],
  )

  const handleToggleFlag = useCallback(
    (runId: string, questionId: number) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) return prev
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
        const nextFlagged = !oldDraft.flagged
        const { flagged: _oldFlagged, ...restDraft } = oldDraft
        const nextDraft: DraftItem = {
          ...restDraft,
          selected: [...oldDraft.selected],
          excluded: [...oldDraft.excluded],
          ...(nextFlagged ? { flagged: true } : {}),
          updatedAt: now,
        }
        return {
          ...prev,
          updatedAt: now,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: {
              ...existingRun,
              currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
              updatedAt: now,
              drafts: {
                ...existingRun.drafts,
                [questionId]: nextDraft,
              },
            },
          },
        }
      })
    },
    [commitProgress],
  )

  const handleUpdateRunTimer = useCallback(
    (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => {
      const now = Date.now()
      commitProgress((prev) => {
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
        const { timerLimitSec: _oldTimerLimitSec, ...restRun } = existingRun
        return {
          ...prev,
          updatedAt: now,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: {
              ...restRun,
              currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
              ...(nextElapsed !== undefined && nextElapsed > 0 ? { elapsedMs: nextElapsed } : {}),
              ...(nextLimit !== undefined && nextLimit > 0 ? { timerLimitSec: nextLimit } : {}),
              updatedAt: now,
            },
          },
        }
      })
    },
    [commitProgress],
  )

  const handleToggleStar = useCallback(
    (canonicalId: number) => {
      const now = Date.now()
      let nextStarred = true
      commitProgress((prev) => {
        const key = String(canonicalId)
        const current = getOwnRecord(prev.starredQuestions, key)
        const editedAt = Math.max(now, (current?.updatedAt ?? 0) + 1)
        nextStarred = !current?.starred
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          starredQuestions: {
            ...(prev.starredQuestions ?? {}),
            [key]: { canonicalId, starred: nextStarred, updatedAt: editedAt },
          },
        }
      })
      notify(nextStarred ? '已收藏到题库收藏夹' : '已取消收藏', 'info')
    },
    [commitProgress, notify],
  )

  const handleSubmitRun = useCallback(
    (runId: string, finalElapsedMs?: number) => {
      const active = getOwnRecord(progressRef.current.activeRuns, runId)
      if (!active) return
      const pack = packsRef.current[active.subjectCode]
      if (!pack) return
      const now = Date.now()
      const { settled, missingQuestionIds } = buildSettledRunFromActive(
        active,
        pack,
        progressRef.current.questionNotes,
        { now, finalElapsedMs },
      )

      if (!settled) {
        notify('未找到有效题目数据，无法交卷', 'error')
        return
      }

      commitProgress(
        (prev) => {
          const nextActive = { ...prev.activeRuns }
          delete nextActive[runId]
          const nextSettled = { ...prev.settledRuns, [runId]: settled }
          return {
            ...prev,
            schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActive, nextSettled),
            updatedAt: now,
            activeRuns: nextActive,
            settledRuns: nextSettled,
          }
        },
        { urgentSync: true, reason: 'submit' },
      )

      onNavigateToPractice(runId, true)
      const pendingSuffix =
        settled.pendingCount && settled.pendingCount > 0 ? `（另有 ${settled.pendingCount} 道主观题待自评）` : ''
      if (missingQuestionIds.length > 0) {
        notify(
          `交卷完成：${settled.totalScore} / ${settled.maxScore} 分${pendingSuffix}（已自动排除 ${missingQuestionIds.length} 道当前题库缺失题，实计 ${settled.items.length} 题）`,
          'info',
          5000,
        )
      } else {
        notify(`交卷完成：${settled.totalScore} / ${settled.maxScore} 分${pendingSuffix}`, 'success')
      }
    },
    [commitProgress, notify, onNavigateToPractice, packsRef, progressRef],
  )

  const handleChangeTextAnswer = useCallback(
    (runId: string, questionId: number, textAnswer: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existingRun = getOwnRecord(prev.activeRuns, runId)
        if (!existingRun) return prev
        const oldDraft = existingRun.drafts[questionId] ?? {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 0,
        }
        if (existingRun.mode === 'study' && oldDraft.revealed) return prev
        if ((oldDraft.textAnswer ?? '') === textAnswer) return prev
        const textAnswerUpdatedAt = Math.max(now, (oldDraft.textAnswerUpdatedAt ?? oldDraft.updatedAt) + 1)
        const updatedAt = Math.max(textAnswerUpdatedAt, oldDraft.updatedAt + 1)
        const nextActiveRuns = {
          ...prev.activeRuns,
          [runId]: {
            ...existingRun,
            currentIndexUpdatedAt: existingRun.currentIndexUpdatedAt ?? existingRun.updatedAt,
            updatedAt: Math.max(existingRun.updatedAt, updatedAt),
            drafts: {
              ...existingRun.drafts,
              [questionId]: {
                ...oldDraft,
                textAnswer,
                textAnswerUpdatedAt,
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
      })
    },
    [commitProgress],
  )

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
                  nextReviewNote = base
                    ? `${base}
${tag}`
                    : tag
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
                nextNote = base
                  ? `${base}
${tag}`
                  : tag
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

  const handleAbandonRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => abandonActiveRun(prev, runId))
      notify('已清除该未完成练习', 'info')
    },
    [commitProgress, notify],
  )

  const handleDeleteSettledRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => pruneSettledRuns(prev, [runId]).progress)
      notify('已删除该条练习记录', 'info')
    },
    [commitProgress, notify],
  )

  const handleRetestWrongFromRun = useCallback(
    (run: SettledRun) => {
      const wrongIds = run.items
        .filter((it) => it.outcome !== 'correct' && it.gradingStatus !== 'pending')
        .map((it) => it.questionId)
      if (wrongIds.length === 0) {
        const hasPending = run.items.some((it) => it.gradingStatus === 'pending')
        notify(hasPending ? '请先完成待评主观题自评后再重练错题' : '本轮已全部答对', 'info')
        return
      }
      const pack = packsRef.current[run.subjectCode]
      if (!pack) {
        notify('该科目题库尚未加载，请先返回学习页重试加载后再重练', 'error')
        return
      }
      const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, wrongIds)
      if (eligibleIds.length === 0) {
        notify('本轮错题均已被隔离或从当前题库移除，暂无可重练题目', 'info')
        return
      }
      if (isolatedIds.length > 0 || missingIds.length > 0) {
        notify(
          formatSkippedQuestionsNotice(isolatedIds.length, missingIds.length, eligibleIds.length, '将重练其余'),
          'info',
          4500,
        )
      }
      handleStartRun({
        subjectCode: run.subjectCode,
        title: `错题重练 · ${run.title}`,
        subtitle: `${pack.subject.shortName} · 共 ${eligibleIds.length} 题`,
        scopeKind: 'retest',
        questionIds: eligibleIds,
        suppressValidationNotice: true,
      })
    },
    [handleStartRun, notify, packsRef],
  )

  const handleUpdatePromptTemplate = useCallback(
    (text: string) => {
      const now = Date.now()
      commitProgress((prev) => ({
        ...prev,
        updatedAt: now,
        promptTemplate: { text, updatedAt: now },
      }))
    },
    [commitProgress],
  )

  const handleImportProgress = useCallback(
    (imported: SyncableProgress): RestoreProgressReport => {
      let report: RestoreProgressReport | null = null
      commitProgress((prev) => {
        report = restoreProgressFromBackup(prev, imported)
        return report.progress
      })
      if (!report) {
        throw new Error('导入进度失败，请重试')
      }
      return report
    },
    [commitProgress],
  )

  const handleRestoreHistoryArchive = useCallback(
    (imported: SyncableProgress): number => {
      let restoredCount = 0
      commitProgress((prev) => {
        const restored = restoreHistoryArchive(prev, imported)
        restoredCount = restored.restoredCount
        return restoredCount > 0 ? restored.progress : prev
      })
      notify(
        restoredCount > 0
          ? `已从历史归档恢复 ${restoredCount} 轮记录，并将恢复状态同步到云端合并逻辑`
          : '归档中没有可恢复的历史轮次',
        restoredCount > 0 ? 'success' : 'info',
      )
      return restoredCount
    },
    [commitProgress, notify],
  )

  const handleClearLearningRecords = useCallback(
    (options: ClearProgressOptions = {}, now = Date.now()): ClearProgressResult => {
      let result: ClearProgressResult = {
        progress: progressRef.current,
        clearedSettledCount: 0,
        clearedActiveCount: 0,
        clearedNoteCount: 0,
        clearedStarredCount: 0,
        changed: false,
      }
      commitProgress((prev) => {
        result = clearProgressRecords(prev, options, now)
        return result.changed ? result.progress : prev
      })
      return result
    },
    [commitProgress, progressRef],
  )

  const handleArchiveSettledRuns = useCallback(
    (runFingerprints: Readonly<Record<string, string>>, now = Date.now()): number => {
      let prunedCount = 0
      commitProgress((prev) => {
        const res = pruneSettledRuns(prev, Object.keys(runFingerprints), now, runFingerprints)
        prunedCount = res.prunedCount
        return prunedCount > 0 ? res.progress : prev
      })
      return prunedCount
    },
    [commitProgress],
  )

  return {
    handleStartRun,
    handleUpdateDraft,
    handleToggleOption,
    handleToggleExclude,
    handleToggleFlag,
    handleUpdateRunTimer,
    handleToggleStar,
    handleChangeIndex,
    handleSubmitRun,
    handleChangeTextAnswer,
    handleUpdateSubjectiveGrade,
    handleApplyAiGrades,
    handleUpdateSettledReviewNote,
    handleUpdateMistakeAnnotation,
    handleAbandonRun,
    handleDeleteSettledRun,
    handleRetestWrongFromRun,
    handleUpdatePromptTemplate,
    handleImportProgress,
    handleRestoreHistoryArchive,
    handleClearLearningRecords,
    handleArchiveSettledRuns,
  }
}
