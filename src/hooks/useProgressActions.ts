import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { mergeProgress } from '../lib/merge'
import { normalizeOptionIds, scoreQuestion } from '../lib/scoring'
import { shuffleWithSeed } from '../lib/shuffle'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  MistakeReason,
  RunScopeKind,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'

export interface StartRunOptions {
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  questionIds: number[]
  subjectCode?: string
  paperYear?: string
  isFullPaper?: boolean
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  timerLimitSec?: number
}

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
      const now = Date.now()
      const runId = generateRunId()
      const useShuffleQuestions =
        opts.shuffleQuestions ?? Boolean(settingsRef.current.shuffleQuestions)
      const useShuffleOptions = opts.shuffleOptions ?? Boolean(settingsRef.current.shuffleOptions)
      const questionIds =
        useShuffleQuestions && opts.questionIds.length > 1
          ? shuffleWithSeed(opts.questionIds, `q:${runId}`)
          : [...opts.questionIds]

      const defaultTimerLimit =
        opts.timerLimitSec !== undefined
          ? opts.timerLimitSec
          : settingsRef.current.defaultMode === 'exam' &&
              (opts.isFullPaper || opts.scopeKind === 'mock')
            ? 9000
            : undefined

      const newRun: ActiveRun = {
        id: runId,
        subjectCode,
        title: opts.title,
        subtitle: opts.subtitle,
        scopeKind: opts.scopeKind,
        ...(opts.paperYear ? { paperYear: opts.paperYear } : {}),
        ...(opts.isFullPaper !== undefined ? { isFullPaper: opts.isFullPaper } : {}),
        ...(useShuffleQuestions ? { shuffleQuestions: true } : {}),
        ...(useShuffleOptions ? { shuffleOptions: true } : {}),
        ...(defaultTimerLimit && defaultTimerLimit > 0
          ? { timerLimitSec: defaultTimerLimit }
          : {}),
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
    [commitProgress, currentSubjectCode, onNavigateToPractice, setCurrentSubjectCode, settingsRef],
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
        const nextDraft: DraftItem = {
          ...oldDraft,
          ...patch,
          noteUpdatedAt: patch.note !== undefined ? now : oldDraft.noteUpdatedAt,
          updatedAt: now,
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
    (
      runId: string,
      questionId: number,
      questionType: 'single_choice' | 'multiple_choice',
      optionId: string,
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
          nextSelected = alreadyExcluded
            ? oldDraft.selected
            : oldDraft.selected.filter((id) => id !== optionId)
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
          ...(oldDraft.noteUpdatedAt !== undefined
            ? { noteUpdatedAt: oldDraft.noteUpdatedAt }
            : {}),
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
          patch.timerLimitSec !== undefined &&
          Number.isFinite(patch.timerLimitSec) &&
          patch.timerLimitSec >= 0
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
      const qById = new Map(pack.questions.map((q) => [q.id, q]))
      const now = Date.now()

      let totalScore = 0
      let maxScore = 0
      let correctCount = 0
      let omissionCount = 0
      let wrongCount = 0
      let skippedCount = 0

      const items: SettledItem[] = []
      for (const qid of active.questionIds) {
        const q = qById.get(qid)
        if (!q) continue
        const draft = active.drafts[qid]
        const selected = draft?.selected ?? []
        const res = scoreQuestion(q, selected)
        totalScore += res.earnedScore
        maxScore += res.maxScore
        if (res.outcome === 'correct') correctCount += 1
        else if (res.outcome === 'omission') omissionCount += 1
        else if (res.outcome === 'wrong') wrongCount += 1
        else skippedCount += 1

        const canonicalNoteTs = progressRef.current.questionNotes[String(q.canonicalId)]?.updatedAt
        items.push({
          questionId: q.id,
          canonicalId: q.canonicalId,
          selected: [...selected],
          correctOptionIds: [...q.correctOptionIds],
          ...(q.acceptedAnswerSets ? { acceptedAnswerSets: q.acceptedAnswerSets } : {}),
          outcome: res.outcome,
          earnedScore: res.earnedScore,
          maxScore: res.maxScore,
          note: draft?.note ?? '',
          noteUpdatedAt: draft?.note
            ? (draft.noteUpdatedAt ?? canonicalNoteTs ?? draft.updatedAt ?? now)
            : (draft?.noteUpdatedAt ?? 0),
          ...(draft?.flagged ? { flagged: true } : {}),
        })
      }

      if (items.length === 0) {
        notify('未找到有效题目数据，无法交卷', 'error')
        return
      }

      const resolvedElapsedMs =
        typeof finalElapsedMs === 'number' && Number.isFinite(finalElapsedMs) && finalElapsedMs >= 0
          ? Math.max(active.elapsedMs ?? 0, Math.round(finalElapsedMs))
          : active.elapsedMs

      const settled: SettledRun = {
        id: active.id,
        subjectCode: active.subjectCode,
        title: active.title,
        subtitle: active.subtitle,
        scopeKind: active.scopeKind,
        ...(active.paperYear ? { paperYear: active.paperYear } : {}),
        ...(active.isFullPaper !== undefined ? { isFullPaper: active.isFullPaper } : {}),
        ...(active.shuffleQuestions ? { shuffleQuestions: true } : {}),
        ...(active.shuffleOptions ? { shuffleOptions: true } : {}),
        ...(resolvedElapsedMs !== undefined && resolvedElapsedMs > 0
          ? { elapsedMs: resolvedElapsedMs }
          : {}),
        ...(active.timerLimitSec ? { timerLimitSec: active.timerLimitSec } : {}),
        mode: active.mode,
        questionIds: items.map((it) => it.questionId),
        items,
        totalScore,
        maxScore,
        correctCount,
        omissionCount,
        wrongCount,
        skippedCount,
        startedAt: active.createdAt,
        settledAt: now,
        updatedAt: now,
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
      notify(`交卷完成：${totalScore} / ${maxScore} 分`, 'success')
    },
    [commitProgress, notify, onNavigateToPractice, packsRef, progressRef],
  )

  const handleUpdateSettledReviewNote = useCallback(
    (runId: string, questionId: number, canonicalId: number, note: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const existing = getOwnRecord(prev.settledRuns, runId)
        if (!existing) return prev
        return {
          ...prev,
          updatedAt: now,
          questionNotes: {
            ...prev.questionNotes,
            [String(canonicalId)]: { canonicalId, text: note, updatedAt: now },
          },
          settledRuns: {
            ...prev.settledRuns,
            [runId]: {
              ...existing,
              updatedAt: now,
              items: existing.items.map((it) =>
                it.questionId === questionId
                  ? { ...it, reviewNote: note, reviewNoteUpdatedAt: now }
                  : it,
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
        const uniqueReasons = Array.from(new Set(reasons)).sort()
        const trimmedNote = note.trim()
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
      handleStartRun({
        subjectCode: run.subjectCode,
        title: `错题重练 · ${run.title}`,
        subtitle: `${pack.subject.shortName} · 共 ${wrongIds.length} 题`,
        scopeKind: 'retest',
        questionIds: wrongIds,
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
    (imported: SyncableProgress) => {
      commitProgress((prev) => {
        const merged = mergeProgress(prev, imported)
        return { ...merged, updatedAt: Math.max(merged.updatedAt, Date.now()) }
      })
      notify('已合并导入本地进度备份', 'success')
    },
    [commitProgress, notify],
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
  }
}
