import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { pruneSettledRuns, restoreHistoryArchive } from '../lib/historyArchive'
import { MISTAKE_REASON_OPTIONS } from '../lib/mistakeAnnotations'
import {
  type ClearProgressOptions,
  type ClearProgressResult,
  type RestoreProgressReport,
  clearProgressRecords,
  restoreProgressFromBackup,
} from '../lib/merge'

import {
  type StartRunOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
} from '../lib/runBuilder'
import { normalizeOptionIds } from '../lib/scoring'
import { shuffleWithSeed } from '../lib/shuffle'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  MistakeReason,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'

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
          ? shuffleWithSeed(rawQuestionIds, `q:${runId}`)
          : rawQuestionIds

      const defaultTimerLimit =
        opts.timerLimitSec !== undefined
          ? opts.timerLimitSec
          : settingsRef.current.defaultMode === 'exam' && (opts.isFullPaper || opts.scopeKind === 'mock')
            ? 9000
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
            return {
              ...prev,
              updatedAt: now,
              questionNotes: {
                ...prev.questionNotes,
                [String(cid)]: { canonicalId: cid, text: patch.note, updatedAt: now },
              },
              settledRuns: {
                ...prev.settledRuns,
                [runId]: {
                  ...settledTarget,
                  updatedAt: now,
                  items: settledTarget.items.map((it) =>
                    it.questionId === questionId
                      ? {
                          ...it,
                          reviewNote: patch.note!,
                          reviewNoteUpdatedAt: now,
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
          patch.selected !== undefined || patch.excluded !== undefined || patch.flagged !== undefined
        const nextDraft: DraftItem = {
          ...oldDraft,
          ...patch,
          noteUpdatedAt: patch.note !== undefined ? now : oldDraft.noteUpdatedAt,
          updatedAt: answerChanged ? now : oldDraft.updatedAt,
        }
        const nextNotes = { ...prev.questionNotes }
        if (patch.note !== undefined) {
          const pack = packsRef.current[existingRun.subjectCode]
          const q = pack?.questions.find((item) => item.id === questionId)
          const cid = q?.canonicalId ?? questionId
          nextNotes[String(cid)] = { canonicalId: cid, text: patch.note, updatedAt: now }
        }
        return {
          ...prev,
          updatedAt: now,
          questionNotes: nextNotes,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: {
              ...existingRun,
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
    [commitProgress, packsRef],
  )

  const handleToggleOption = useCallback(
    (runId: string, questionId: number, questionType: 'single_choice' | 'multiple_choice', optionId: string) => {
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
        const nextExcluded = oldDraft.excluded.filter((id) => id !== optionId)
        const nextSelected =
          questionType === 'single_choice'
            ? oldDraft.selected.includes(optionId)
              ? []
              : [optionId]
            : oldDraft.selected.includes(optionId)
              ? oldDraft.selected.filter((id) => id !== optionId)
              : normalizeOptionIds([...oldDraft.selected, optionId])
        return {
          ...prev,
          updatedAt: now,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: {
              ...existingRun,
              updatedAt: now,
              drafts: {
                ...existingRun.drafts,
                [questionId]: {
                  ...oldDraft,
                  selected: nextSelected,
                  excluded: nextExcluded,
                  updatedAt: now,
                },
              },
            },
          },
        }
      })
    },
    [commitProgress],
  )

  const handleToggleExclude = useCallback(
    (
      runId: string,
      questionId: number,
      optionId: string,
      override?: { restoreSelected: string[]; targetExcluded: boolean },
    ) => {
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

        let nextExcluded: string[]
        let nextSelected: string[]
        if (override) {
          nextExcluded = override.targetExcluded
            ? oldDraft.excluded.includes(optionId)
              ? oldDraft.excluded
              : [...oldDraft.excluded, optionId]
            : oldDraft.excluded.filter((id) => id !== optionId)
          nextSelected = override.targetExcluded
            ? override.restoreSelected.filter((id) => id !== optionId)
            : [...override.restoreSelected]
        } else {
          const alreadyExcluded = oldDraft.excluded.includes(optionId)
          nextExcluded = alreadyExcluded
            ? oldDraft.excluded.filter((id) => id !== optionId)
            : [...oldDraft.excluded, optionId]
          nextSelected = alreadyExcluded ? oldDraft.selected : oldDraft.selected.filter((id) => id !== optionId)
        }

        return {
          ...prev,
          updatedAt: now,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: {
              ...existingRun,
              updatedAt: now,
              drafts: {
                ...existingRun.drafts,
                [questionId]: {
                  ...oldDraft,
                  selected: nextSelected,
                  excluded: nextExcluded,
                  updatedAt: now,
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
        if (!existingRun || existingRun.currentIndex === index) return prev
        return {
          ...prev,
          updatedAt: now,
          activeRuns: {
            ...prev.activeRuns,
            [runId]: { ...existingRun, currentIndex: index, updatedAt: now },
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
        const nextDraft: DraftItem = {
          selected: [...oldDraft.selected],
          excluded: [...oldDraft.excluded],
          note: oldDraft.note,
          ...(oldDraft.noteUpdatedAt !== undefined ? { noteUpdatedAt: oldDraft.noteUpdatedAt } : {}),
          ...(oldDraft.revealed !== undefined ? { revealed: oldDraft.revealed } : {}),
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
        const current = getOwnRecord(prev.starredQuestions, key)?.starred ?? false
        nextStarred = !current
        return {
          ...prev,
          updatedAt: now,
          starredQuestions: {
            ...(prev.starredQuestions ?? {}),
            [key]: { canonicalId, starred: nextStarred, updatedAt: now },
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
          return {
            ...prev,
            updatedAt: now,
            activeRuns: nextActive,
            settledRuns: { ...prev.settledRuns, [runId]: settled },
          }
        },
        { urgentSync: true, reason: 'submit' },
      )

      onNavigateToPractice(runId, true)
      if (missingQuestionIds.length > 0) {
        notify(
          `交卷完成：${settled.totalScore} / ${settled.maxScore} 分（已自动排除 ${missingQuestionIds.length} 道当前题库缺失题，实计 ${settled.items.length} 题）`,
          'info',
          5000,
        )
      } else {
        notify(`交卷完成：${settled.totalScore} / ${settled.maxScore} 分`, 'success')
      }
    },
    [commitProgress, notify, onNavigateToPractice, packsRef, progressRef],
  )

  const handleUpdateSettledReviewNote = useCallback(
    (runId: string, questionId: number, canonicalId: number, note: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existing = getOwnRecord(prev.settledRuns, runId)
        if (!existing) return prev
        const targetItem = existing.items.find((item) => item.questionId === questionId)
        const originalNote = targetItem?.note.trim() ?? ''
        const reviewNote = note.trim()
        const questionNoteText = originalNote || reviewNote
        return {
          ...prev,
          updatedAt: now,
          questionNotes: {
            ...prev.questionNotes,
            [String(canonicalId)]: {
              canonicalId,
              text: questionNoteText,
              updatedAt: now,
            },
          },
          settledRuns: {
            ...prev.settledRuns,
            [runId]: {
              ...existing,
              updatedAt: now,
              items: existing.items.map((it) =>
                it.questionId === questionId ? { ...it, reviewNote: note, reviewNoteUpdatedAt: now } : it,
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
        const mistakeAnnotation = { reasons: uniqueReasons, note: trimmedNote, updatedAt: now }
        return {
          ...prev,
          updatedAt: now,
          settledRuns: {
            ...prev.settledRuns,
            [runId]: {
              ...existing,
              updatedAt: now,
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
      const now = Date.now()
      commitProgress((prev) => {
        const nextActive = { ...prev.activeRuns }
        delete nextActive[runId]
        return {
          ...prev,
          updatedAt: now,
          activeRuns: nextActive,
          deletedRunIds: { ...prev.deletedRunIds, [runId]: now },
        }
      })
      notify('已清除该未完成练习', 'info')
    },
    [commitProgress, notify],
  )

  const handleDeleteSettledRun = useCallback(
    (runId: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const nextSettled = { ...prev.settledRuns }
        delete nextSettled[runId]
        return {
          ...prev,
          updatedAt: now,
          settledRuns: nextSettled,
          deletedRunIds: { ...prev.deletedRunIds, [runId]: now },
        }
      })
      notify('已删除该条练习记录', 'info')
    },
    [commitProgress, notify],
  )

  const handleRetestWrongFromRun = useCallback(
    (run: SettledRun) => {
      const wrongIds = run.items.filter((it) => it.outcome !== 'correct').map((it) => it.questionId)
      if (wrongIds.length === 0) {
        notify('本轮已全部答对', 'info')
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
