import { useCallback } from 'preact/hooks'
import {
  type StartRunOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
} from '../../lib/runBuilder'
import { isMultiSelectQuestionType, normalizeOptionIds } from '../../lib/scoring'
import { shuffleQuestionsPreservingCases, shuffleWithSeed } from '../../lib/shuffle'
import type { ActiveRun, DraftItem, QuestionType } from '../../types'
import {
  type OptionTap,
  type UseProgressActionsOptions,
  generateRunId,
  getOwnRecord,
  resolveSchemaVersion,
} from './shared'

/**
 * Practice session lifecycle and active-run interaction handlers: starting runs,
 * draft updates, option selection/exclusion, navigation, flags, timer updates,
 * question/table starring, text answers, and submission.
 */
export function usePracticeRunActions({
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
        updatedAt: Math.max(prev.updatedAt, now),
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
        const updatedAt = Math.max(now, oldDraft.updatedAt + 1)
        const nextDraft: DraftItem = {
          ...restDraft,
          selected: [...oldDraft.selected],
          excluded: [...oldDraft.excluded],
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
        const limitChanged = nextLimit !== existingRun.timerLimitSec
        const updatedAt = limitChanged ? Math.max(now, existingRun.updatedAt + 1) : Math.max(now, existingRun.updatedAt)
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

  const handleToggleStarTable = useCallback(
    (tableId: string) => {
      const trimmed = tableId.trim()
      if (!trimmed) return
      const now = Date.now()
      let nextStarred = true
      commitProgress((prev) => {
        const current = getOwnRecord(prev.starredTables, trimmed)
        const editedAt = Math.max(now, (current?.updatedAt ?? 0) + 1)
        nextStarred = !current?.starred
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          starredTables: {
            ...(prev.starredTables ?? {}),
            [trimmed]: { tableId: trimmed, starred: nextStarred, updatedAt: editedAt },
          },
        }
      })
      notify(nextStarred ? '已收藏规范条文表' : '已取消收藏规范条文表', 'info')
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
            updatedAt: Math.max(prev.updatedAt, now),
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

  return {
    handleStartRun,
    handleUpdateDraft,
    handleToggleOption,
    handleToggleExclude,
    handleChangeIndex,
    handleToggleFlag,
    handleUpdateRunTimer,
    handleToggleStar,
    handleToggleStarTable,
    handleSubmitRun,
    handleChangeTextAnswer,
  }
}
