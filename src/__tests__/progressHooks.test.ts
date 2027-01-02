import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHomeRunActions } from '../hooks/progress/useHomeRunActions'
import { usePracticeRunActions } from '../hooks/progress/usePracticeRunActions'
import type { UseProgressActionsOptions } from '../hooks/progress/shared'
import { useStarActions } from '../hooks/progress/useStarActions'
import { useSubjectiveReviewActions } from '../hooks/progress/useSubjectiveReviewActions'
import { captureAiGradeVersionSnapshot, computeAnswerDigest } from '../lib/aiGradeBinding'
import { AI_NOTE_MAX_CHARS } from '../lib/aiNote'
import { parseAiGradePayload } from '../lib/aiGradeImport'
import {
  applyArchiveSettledRuns,
  applyHistoryArchiveRestore,
  applyImportedProgress,
  pruneSettledRun,
  retestWrongFromRun,
} from '../lib/historyMaintenance'
import {
  abandonActiveRun,
  clearProgressRecords,
  createEmptyProgress,
  mergeProgress,
  sanitizeProgressWithReport,
  stableJson,
} from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { ActiveRun, LocalSettings, SubjectPack, SyncableProgress } from '../types'
import { type MiniDomHandle, installMiniDom, renderHook } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

/** Mirrors the production composition of practice-run, star, and subjective-review hooks. */
function useComposedProgressActions(options: UseProgressActionsOptions) {
  const runActions = usePracticeRunActions(options)
  const starActions = useStarActions({ commitProgress: options.commitProgress, notify: options.notify })
  const subjectiveReviewActions = useSubjectiveReviewActions({
    packsRef: options.packsRef,
    commitProgress: options.commitProgress,
    notify: options.notify,
  })
  return { ...runActions, ...starActions, ...subjectiveReviewActions }
}

function renderComposedActions(dom: MiniDomHandle, pack: SubjectPack, progress: SyncableProgress, notify = vi.fn()) {
  const packsRef = { current: { [pack.subject.code]: pack } as Record<string, SubjectPack> }
  const progressRef = { current: progress }
  const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
  const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
    progressRef.current = updater(progressRef.current)
  })
  const setCurrentSubjectCode = vi.fn()
  const onNavigateToPractice = vi.fn()
  const hook = renderHook(
    (props) => useComposedProgressActions(props),
    {
      currentSubjectCode: pack.subject.code,
      packsRef,
      progressRef,
      settingsRef,
      commitProgress,
      setCurrentSubjectCode,
      onNavigateToPractice,
      notify,
    },
    dom,
  )
  return {
    ...hook,
    pack,
    progressRef,
    packsRef,
    commitProgress,
    setCurrentSubjectCode,
    onNavigateToPractice,
    notify,
  }
}

describe('Progress action hooks with MiniDOM', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('starts a validated run and applies draft, timer, subjective, and AI interactions', () => {
    const { pack, result, progressRef, notify, onNavigateToPractice, unmount } = renderComposedActions(
      dom,
      makeSampleSubjectPack(),
      createEmptyProgress(),
    )

    result.current.handleStartRun({
      title: '全隔离',
      subtitle: '共 1 题',
      scopeKind: 'kp',
      questionIds: [4],
    })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已被隔离'), 'info')

    result.current.handleStartRun({
      title: '2025练习',
      subtitle: '共 4 题',
      scopeKind: 'mock',
      questionIds: [1, 2, 3, 4],
    })
    expect(onNavigateToPractice).toHaveBeenCalledTimes(1)
    const runId = onNavigateToPractice.mock.calls[0][0] as string
    expect(progressRef.current.activeRuns[runId].questionIds).toEqual([1, 2, 3])
    expect(progressRef.current.activeRuns[runId].timerLimitSec).toBe(9000)

    const tap = result.current.handleToggleOption(runId, 1, 'single_choice', 'B')
    expect(tap?.resultingDraft.selected).toEqual(['B'])
    result.current.handleToggleExclude(runId, 1, 'B', tap)
    expect(progressRef.current.activeRuns[runId].drafts[1].excluded).toEqual(['B'])
    expect(progressRef.current.activeRuns[runId].drafts[1].selected).toEqual([])
    expect(result.current.handleToggleOption(runId, 3, 'short_answer', 'A')).toBeUndefined()
    result.current.handleToggleOption(runId, 2, 'multiple_choice', 'A')
    result.current.handleToggleOption(runId, 2, 'multiple_choice', 'B')
    result.current.handleChangeIndex(runId, 1)
    expect(progressRef.current.activeRuns[runId].currentIndex).toBe(1)

    result.current.handleToggleFlag(runId, 1)
    expect(progressRef.current.activeRuns[runId].drafts[1].flagged).toBe(true)
    result.current.handleToggleFlag(runId, 1)
    expect(progressRef.current.activeRuns[runId].drafts[1].flagged).toBeUndefined()
    result.current.handleUpdateRunTimer(runId, { elapsedMs: 12_500, timerLimitSec: 3600 })
    expect(progressRef.current.activeRuns[runId]).toMatchObject({ elapsedMs: 12_500, timerLimitSec: 3600 })

    result.current.handleUpdateDraft(runId, 1, { note: '' })
    result.current.handleUpdateDraft(runId, 1, { note: '笔记1' })
    expect(progressRef.current.questionNotes['1']?.text).toBe('笔记1')
    result.current.handleChangeTextAnswer(runId, 3, '主观作答内容')
    expect(progressRef.current.activeRuns[runId].drafts[3].textAnswer).toBe('主观作答内容')
    expect(progressRef.current.schemaVersion).toBe(2)
    result.current.handleUpdateSubjectiveGrade(runId, 3, {
      rubricScores: { r1: 1, r2: 0 },
      gradingStatus: 'self',
    })
    expect(progressRef.current.activeRuns[runId].drafts[3].gradingStatus).toBe('self')

    const parsedAi = parseAiGradePayload(
      JSON.stringify({
        runId,
        grades: [
          {
            questionId: 3,
            answerDigest: computeAnswerDigest('主观作答内容'),
            rubricScores: { r1: 1, r2: 0.5 },
            manualScoreOverride: 3.5,
            comment: '不错',
          },
        ],
      }),
      pack.questions,
      { runId, answerDigests: new Map([[3, computeAnswerDigest('主观作答内容')]]) },
    )
    result.current.handleApplyAiGrades(runId, parsedAi.items, false, { appendCommentToNote: true })
    expect(progressRef.current.activeRuns[runId].drafts[3].aiComment).toBe('不错')
    result.current.handleApplyAiGrades(
      runId,
      [{ ...parsedAi.items[0], runId: 'run-old', answerDigest: '0000000000000000', comment: '旧轮次回执' }],
      false,
    )
    result.current.handleApplyAiGrades(
      runId,
      [{ ...parsedAi.items[0], runId, answerDigest: 'ffffffffffffffff', comment: '旧作答回执' }],
      false,
    )
    expect(progressRef.current.activeRuns[runId].drafts[3].aiComment).toBe('不错')
    unmount()
  })

  it('toggles stars, settles a run, and applies review and retest operations', () => {
    const { pack, result, packsRef, progressRef, notify, onNavigateToPractice, unmount } = renderComposedActions(
      dom,
      makeSampleSubjectPack(),
      createEmptyProgress(),
    )
    result.current.handleStartRun({
      title: '复盘练习',
      subtitle: '共 3 题',
      scopeKind: 'kp',
      questionIds: [1, 2, 3],
    })
    const runId = onNavigateToPractice.mock.calls[0][0] as string
    result.current.handleChangeTextAnswer(runId, 3, '主观作答内容')
    const parsedAi = parseAiGradePayload(
      JSON.stringify({
        runId,
        grades: [
          {
            questionId: 3,
            answerDigest: computeAnswerDigest('主观作答内容'),
            rubricScores: { r1: 1, r2: 0.5 },
            manualScoreOverride: 3.5,
            comment: '不错',
          },
        ],
      }),
      pack.questions,
      { runId, answerDigests: new Map([[3, computeAnswerDigest('主观作答内容')]]) },
    )

    result.current.handleToggleStar(1)
    expect(progressRef.current.starredQuestions?.['1']?.starred).toBe(true)
    result.current.handleToggleStar(1)
    expect(progressRef.current.starredQuestions?.['1']?.starred).toBe(false)
    result.current.handleToggleStarTable('  fire_technical:kp1:t0 ')
    expect(progressRef.current.starredTables?.['fire_technical:kp1:t0']?.starred).toBe(true)
    result.current.handleToggleStarTable('fire_technical:kp1:t0')
    expect(progressRef.current.starredTables?.['fire_technical:kp1:t0']?.starred).toBe(false)

    result.current.handleSubmitRun(runId, 15_000)
    expect(progressRef.current.activeRuns[runId]).toBeUndefined()
    expect(progressRef.current.settledRuns[runId]).toBeDefined()
    result.current.handleUpdateDraft(runId, 2, { note: '迟到笔记' })
    expect(progressRef.current.settledRuns[runId].items.find((i) => i.questionId === 2)?.reviewNote).toBe('迟到笔记')
    result.current.handleUpdateSettledReviewNote(runId, 1, 1, '复盘笔记')
    result.current.handleUpdateMistakeAnnotation(runId, 1, ['concept_confused'], '区分概念')
    result.current.handleUpdateSubjectiveGrade(
      runId,
      3,
      { rubricScores: { r1: 1, r2: 1 }, manualScoreOverride: 4, gradingStatus: 'self' },
      true,
    )
    result.current.handleApplyAiGrades(runId, parsedAi.items, true, { appendCommentToNote: true })

    retestWrongFromRun(progressRef.current.settledRuns[runId], packsRef.current, {
      notify,
      startRun: (opts) => result.current.handleStartRun(opts),
    })
    expect(onNavigateToPractice).toHaveBeenCalledTimes(3)
    const retestRunId = onNavigateToPractice.mock.calls[2][0] as string
    progressRef.current = abandonActiveRun(progressRef.current, retestRunId)
    expect(progressRef.current.activeRuns[retestRunId]).toBeUndefined()
    unmount()
  })

  it('imports, archives, prunes, and clears progress records through maintenance and hook actions', () => {
    const { result, progressRef, commitProgress, unmount } = renderComposedActions(
      dom,
      makeSampleSubjectPack(),
      createEmptyProgress(),
    )
    const importedSnap = createEmptyProgress()
    importedSnap.questionNotes['99'] = { canonicalId: 99, text: '导入笔记', updatedAt: 123 }
    const restoreReport = applyImportedProgress(commitProgress, importedSnap)
    expect(restoreReport.importedNoteCount).toBe(1)

    const archiveSnap = createEmptyProgress()
    archiveSnap.settledRuns['arch_1'] = {
      id: 'arch_1',
      subjectCode: 'fire_technical',
      title: '归档练习',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [1],
      items: [],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 500,
      updatedAt: 500,
    }
    expect(applyHistoryArchiveRestore(commitProgress, archiveSnap, { silent: true })).toBe(1)
    expect(applyArchiveSettledRuns(commitProgress, { arch_1: stableJson(archiveSnap.settledRuns.arch_1) }, 9999)).toBe(
      1,
    )
    pruneSettledRun(commitProgress, 'arch_1')
    expect(progressRef.current.settledRuns['arch_1']).toBeUndefined()

    result.current.handleToggleStar(2)
    result.current.handleToggleStarTable('fire_technical:t9')
    let cleared: ReturnType<typeof clearProgressRecords> | null = null
    commitProgress((prev) => {
      cleared = clearProgressRecords(prev, { includeNotes: true, includeStarred: true }, 99_999)
      return cleared.changed ? cleared.progress : prev
    })
    expect(cleared!.changed).toBe(true)
    expect(progressRef.current.starredTables?.['fire_technical:t9']?.starred).toBe(false)
    unmount()
  })
  it('clamps flag, timer, start, and submit timestamps monotonically against fast-clock remote state', () => {
    const pack = makeSampleSubjectPack()
    const future = Date.now() + 3_600_000
    const remoteFastClock: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: future + 50,
      activeRuns: {
        run_fast: {
          id: 'run_fast',
          subjectCode: 'fire_technical',
          title: '跨端测试',
          subtitle: '共 2 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [1, 2],
          currentIndex: 0,
          currentIndexUpdatedAt: future,
          drafts: {
            1: {
              selected: ['A'],
              excluded: [],
              note: '',
              flagged: false,
              updatedAt: future + 10,
            },
          },
          createdAt: future - 1000,
          updatedAt: future + 20,
        },
      },
    }
    const progressRef = { current: remoteFastClock }
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })

    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )

    // Flagging a draft advances draft.updatedAt monotonically and beats fast-clock draft
    result.current.handleToggleFlag('run_fast', 1)
    expect(progressRef.current.activeRuns.run_fast.drafts[1].flagged).toBe(true)
    expect(progressRef.current.activeRuns.run_fast.drafts[1].updatedAt).toBe(future + 11)
    expect(mergeProgress(progressRef.current, remoteFastClock).activeRuns.run_fast.drafts[1].flagged).toBe(true)

    // Timer elapsed update never rewinds run.updatedAt; changing timerLimitSec strictly increments it
    result.current.handleUpdateRunTimer('run_fast', { elapsedMs: 5000 })
    expect(progressRef.current.activeRuns.run_fast.updatedAt).toBe(future + 20)
    result.current.handleUpdateRunTimer('run_fast', { timerLimitSec: 1800 })
    expect(progressRef.current.activeRuns.run_fast.updatedAt).toBe(future + 21)
    expect(mergeProgress(progressRef.current, remoteFastClock).activeRuns.run_fast.timerLimitSec).toBe(1800)

    // Starting and submitting a run never rewind top-level progress.updatedAt
    result.current.handleStartRun({
      title: '第二轮',
      subtitle: '共 1 题',
      scopeKind: 'kp',
      questionIds: [1],
    })
    expect(progressRef.current.updatedAt).toBe(future + 50)
    result.current.handleSubmitRun('run_fast', 6000)
    expect(progressRef.current.updatedAt).toBe(future + 50)
    expect(progressRef.current.settledRuns.run_fast).toBeDefined()

    unmount()
  })

  it('forces exam mode for mock runs, keeps settled review notes/AI comments synced in questionNotes, and sorts mistake reasons', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = {
      current: { ...DEFAULT_LOCAL_SETTINGS, practiceMode: 'study' } as LocalSettings,
    }
    const onNavigateToPractice = vi.fn()
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })

    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice,
        notify: vi.fn(),
      },
      dom,
    )

    result.current.handleStartRun({
      title: '全真模考',
      subtitle: '共 1 题',
      scopeKind: 'mock',
      questionIds: [3],
    })
    const runId = onNavigateToPractice.mock.calls[0][0] as string
    expect(progressRef.current.activeRuns[runId].mode).toBe('exam')
    result.current.handleChangeTextAnswer(runId, 3, '主观作答内容')

    result.current.handleSubmitRun(runId, 1000)
    result.current.handleUpdateSettledReviewNote(runId, 3, 3, '复盘第一版')
    expect(progressRef.current.questionNotes['3']?.text).toContain('复盘第一版')

    result.current.handleUpdateSettledReviewNote(runId, 3, 3, '复盘第二版')
    expect(progressRef.current.questionNotes['3']?.text).toContain('复盘第二版')
    expect(progressRef.current.questionNotes['3']?.text).not.toContain('复盘第一版')

    const parsed = parseAiGradePayload(
      JSON.stringify({
        runId,
        grades: [
          {
            questionId: 3,
            answerDigest: computeAnswerDigest('主观作答内容'),
            manualScoreOverride: 2,
            rubricScores: {},
            comment: '补充耐火极限数值',
          },
        ],
      }),
      pack.questions,
      { runId, answerDigests: new Map([[3, computeAnswerDigest('主观作答内容')]]) },
    )
    expect(parsed.items).toHaveLength(1)
    result.current.handleApplyAiGrades(runId, parsed.items, true, { appendCommentToNote: true })
    const item = progressRef.current.settledRuns[runId].items[0]
    expect(item.rubricScores).toBeUndefined()
    expect(item.aiComment).toBe('补充耐火极限数值')
    expect(progressRef.current.questionNotes['3']?.text).toContain('[AI评语] 补充耐火极限数值')

    result.current.handleUpdateMistakeAnnotation(runId, 3, ['concept_unclear', 'careless_reading'], '混淆要点')
    expect(progressRef.current.settledRuns[runId].items[0].mistakeAnnotation?.reasons).toEqual([
      'careless_reading',
      'concept_unclear',
    ])

    unmount()
  })

  it('persists an active-run mistake annotation onto the settled run when the active run already settled', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )
    result.current.handleStartRun({
      title: '错因迟到测试',
      subtitle: '共 2 题',
      scopeKind: 'kp',
      questionIds: [1, 2],
    })
    const runId = (progressRef.current.activeRuns && Object.keys(progressRef.current.activeRuns)[0]) as string
    result.current.handleSubmitRun(runId, 1000)
    expect(progressRef.current.activeRuns[runId]).toBeUndefined()
    result.current.handleUpdateMistakeAnnotation(runId, 1, ['careless_reading'], '交卷瞬间补录', false)
    expect(
      progressRef.current.settledRuns[runId]?.items.find((item) => item.questionId === 1)?.mistakeAnnotation,
    ).toMatchObject({
      reasons: ['careless_reading'],
      note: '交卷瞬间补录',
    })
  })

  it('never overwrites reviewed settled items when a mixed run backfill receipt includes extra questions', () => {
    const pack = makeSampleSubjectPack()
    const first = pack.questions.find((question) => question.id === 3)!
    const second = {
      ...first,
      id: 5,
      canonicalId: 5,
      sourceKey: '2025-5',
      questionNo: 5,
      sourceLabel: '2025年·第5题',
      stem: '已自评简答题',
    }
    pack.questions = [...pack.questions, second]
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const notify = vi.fn()
    const progress = createEmptyProgress()
    progress.settledRuns.mixed = {
      id: 'mixed',
      subjectCode: pack.subject.code,
      title: '混合评分',
      subtitle: '共 2 题',
      scopeKind: 'mock',
      mode: 'exam',
      questionIds: [3, 5],
      items: [
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '待评作答',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 1,
        },
        {
          questionId: 5,
          canonicalId: 5,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '已评作答',
          gradingStatus: 'self',
          rubricScores: { r1: 1, r2: 1 },
          selfGradedAt: 123,
          outcome: 'correct',
          earnedScore: 4,
          maxScore: 4,
          note: '原笔记',
          reviewNote: '手动复盘结论',
          reviewNoteUpdatedAt: 124,
          noteUpdatedAt: 2,
        },
      ],
      totalScore: 4,
      maxScore: 8,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      pendingCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 3,
    }
    const progressRef = { current: progress }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify,
      },
      dom,
    )

    const answers = new Map([
      [3, '待评作答'],
      [5, '已评作答'],
    ])
    const binding = {
      runId: 'mixed',
      answerDigests: new Map(Array.from(answers, ([id, text]) => [id, computeAnswerDigest(text)])),
    }
    const grade = (id: number, r1: number, comment: string) => ({
      questionId: id,
      answerDigest: computeAnswerDigest(answers.get(id)),
      rubricScores: { r1, r2: r1 },
      comment,
    })
    const parsed = parseAiGradePayload(
      JSON.stringify({ runId: 'mixed', grades: [grade(3, 1, '待评题新评语'), grade(5, 0, '不应覆盖')] }),
      pack.questions,
      binding,
    )
    expect(parsed.errors).toEqual([])
    result.current.handleApplyAiGrades('mixed', parsed.items, true, { appendCommentToNote: true })

    const run = progressRef.current.settledRuns.mixed
    const pending = run.items.find((item) => item.questionId === 3)!
    const reviewed = run.items.find((item) => item.questionId === 5)!
    expect(pending.gradingStatus).toBe('ai_assisted')
    expect(pending.earnedScore).toBe(4)
    expect(pending.aiComment).toBe('待评题新评语')
    expect(reviewed.gradingStatus).toBe('self')
    expect(reviewed.earnedScore).toBe(4)
    expect(reviewed.rubricScores).toEqual({ r1: 1, r2: 1 })
    expect(reviewed.aiComment).toBeUndefined()
    expect(reviewed.reviewNote).toBe('手动复盘结论')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已忽略 1 道非待评题'), 'success')
    unmount()
  })

  it('merges in-progress AI comments into canonical notes and clears stale AI comments on manual or empty AI updates', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: {
        '3': { canonicalId: 3, text: '旧笔记\n其他标签页更新', updatedAt: 200 },
      },
      activeRuns: {
        'run-note-merge': {
          id: 'run-note-merge',
          subjectCode: pack.subject.code,
          title: '主观评语测试',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: '旧笔记',
              noteUpdatedAt: 100,
              textAnswer: '我的作答',
              textAnswerUpdatedAt: 100,
              gradingStatus: 'self',
              rubricScores: { r1: 1, r2: 0 },
              aiComment: '旧AI评语',
              updatedAt: 120,
            },
          },
          createdAt: 10,
          updatedAt: 120,
        },
      },
    }
    const progressRef = { current: progress }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const notify = vi.fn()
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify,
      },
      dom,
    )
    const parsed = (comment?: string) => ({
      questionId: 3,
      runId: 'run-note-merge',
      answerDigest: computeAnswerDigest('我的作答'),
      sourceLabel: '2025年·第3题',
      maxScore: 4,
      rubricScores: comment ? { r1: 1 as const, r2: 1 as const } : { r1: 0 as const, r2: 0 as const },
      computedScore: comment ? 4 : 0,
      ...(comment ? { comment } : {}),
      warnings: [],
    })

    result.current.handleApplyAiGrades('run-note-merge', [parsed('新评语')], false, {
      appendCommentToNote: true,
    })
    const afterAi = progressRef.current.activeRuns['run-note-merge'].drafts[3]
    expect(afterAi.note).toContain('旧笔记')
    expect(afterAi.note).toContain('[AI评语] 新评语')
    expect(afterAi.note).not.toContain('其他标签页更新')
    const canonicalNote = progressRef.current.questionNotes['3']?.text ?? ''
    expect(canonicalNote).toContain('旧笔记\n其他标签页更新')
    expect(canonicalNote).toContain('[本轮笔记] 旧笔记\n[AI评语] 新评语')
    expect(afterAi.aiComment).toBe('新评语')

    // Manual grading (no aiComment passed) must not keep the stale AI comment.
    result.current.handleUpdateSubjectiveGrade('run-note-merge', 3, {
      rubricScores: { r1: 0, r2: 0 },
      manualScoreOverride: 0,
      gradingStatus: 'self',
    })
    const afterManual = progressRef.current.activeRuns['run-note-merge'].drafts[3]
    expect(afterManual.gradingStatus).toBe('self')
    expect(afterManual.aiComment).toBeUndefined()

    // A fresh AI backfill without a comment must also clear the previous AI comment.
    result.current.handleApplyAiGrades('run-note-merge', [parsed('再次评语')], false)
    expect(progressRef.current.activeRuns['run-note-merge'].drafts[3].aiComment).toBe('再次评语')
    result.current.handleApplyAiGrades('run-note-merge', [parsed()], false)
    expect(progressRef.current.activeRuns['run-note-merge'].drafts[3].aiComment).toBeUndefined()
    unmount()
  })

  it('clears stale AI comments on settled manual grading and comment-less AI re-backfill', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        'settled-ai': {
          id: 'settled-ai',
          subjectCode: pack.subject.code,
          title: '已交卷主观',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '作答',
              gradingStatus: 'self',
              rubricScores: { r1: 1, r2: 1 },
              manualScoreOverride: 4,
              selfGradedAt: 100,
              aiComment: '旧评语',
              outcome: 'correct',
              earnedScore: 4,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 4,
          maxScore: 4,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 1,
          settledAt: 2,
          updatedAt: 3,
        },
      },
    }
    const progressRef = { current: progress }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )
    const parsed = (comment?: string) => ({
      questionId: 3,
      runId: 'settled-ai',
      answerDigest: computeAnswerDigest('作答'),
      sourceLabel: '2025年·第3题',
      maxScore: 4,
      rubricScores: comment ? { r1: 1 as const, r2: 0.5 as const } : { r1: 1 as const, r2: 0 as const },
      computedScore: comment ? 3 : 2,
      ...(comment ? { comment } : {}),
      warnings: [],
    })

    result.current.handleUpdateSubjectiveGrade(
      'settled-ai',
      3,
      { rubricScores: { r1: 0, r2: 0 }, manualScoreOverride: 0, gradingStatus: 'self' },
      true,
    )
    expect(progressRef.current.settledRuns['settled-ai'].items[0].aiComment).toBeUndefined()
    expect(progressRef.current.settledRuns['settled-ai'].items[0].earnedScore).toBe(0)

    result.current.handleApplyAiGrades('settled-ai', [parsed('新评语')], true)
    expect(progressRef.current.settledRuns['settled-ai'].items[0].aiComment).toBe('新评语')
    result.current.handleApplyAiGrades('settled-ai', [parsed()], true)
    expect(progressRef.current.settledRuns['settled-ai'].items[0].aiComment).toBeUndefined()
    unmount()
  })

  it('resumes unfinished runs only when shuffle and timer configuration match', () => {
    const pack = makeSampleSubjectPack()
    const qIds = [1, 2]
    const makeRun = (id: string, overrides: Partial<ActiveRun> = {}): ActiveRun => ({
      id,
      subjectCode: pack.subject.code,
      title: '续接专项',
      subtitle: '共 2 题',
      scopeKind: 'kp',
      mode: 'exam',
      questionIds: qIds,
      currentIndex: 0,
      drafts: {},
      createdAt: 1,
      updatedAt: 100,
      ...overrides,
    })
    const candidates = {
      plain: makeRun('plain', { updatedAt: 100 }),
      shuffledQ: makeRun('shuffled-q', { questionIds: [2, 1], shuffleQuestions: true, updatedAt: 900 }),
      shuffledOpt: makeRun('shuffled-opt', { shuffleOptions: true, updatedAt: 800 }),
      timed: makeRun('timed', { timerLimitSec: 600, updatedAt: 700 }),
    }
    const progressRef: { current: SyncableProgress } = {
      current: { ...createEmptyProgress(), activeRuns: candidates },
    }
    const settingsRef = {
      current: {
        ...DEFAULT_LOCAL_SETTINGS,
        defaultMode: 'exam' as const,
        shuffleQuestions: false,
        shuffleOptions: false,
      } as LocalSettings,
    }
    const onNavigateToPractice = vi.fn()
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      () =>
        useHomeRunActions({
          currentSubjectCode: pack.subject.code,
          packsRef: { current: { [pack.subject.code]: pack } },
          progressRef,
          settingsRef,
          commitProgress,
          setCurrentSubjectCode: vi.fn(),
          onNavigateToPractice,
          notify: vi.fn(),
        }),
      {},
      dom,
    )
    const start = (opts: { timerLimitSec?: number } = {}) =>
      result.current.handleStartRun({
        title: '续接专项',
        subtitle: '共 2 题',
        scopeKind: 'kp',
        questionIds: qIds,
        ...opts,
      })

    start()
    expect(onNavigateToPractice).toHaveBeenLastCalledWith('plain', false)

    settingsRef.current = { ...settingsRef.current, shuffleQuestions: true }
    start()
    expect(onNavigateToPractice).toHaveBeenLastCalledWith('shuffled-q', false)

    settingsRef.current = { ...settingsRef.current, shuffleQuestions: false, shuffleOptions: true }
    start()
    expect(onNavigateToPractice).toHaveBeenLastCalledWith('shuffled-opt', false)

    settingsRef.current = { ...settingsRef.current, shuffleOptions: false }
    start({ timerLimitSec: 600 })
    expect(onNavigateToPractice).toHaveBeenLastCalledWith('timed', false)

    // Mismatched shuffle/timer combination must create a new run rather than cross-resume.
    settingsRef.current = { ...settingsRef.current, shuffleOptions: true }
    start({ timerLimitSec: 600 })
    const lastNavigatedId = onNavigateToPractice.mock.calls.at(-1)?.[0]
    expect(Object.keys(candidates)).not.toContain(lastNavigatedId)
    unmount()
  })

  it('does not let unanswered pending subjective items block backfilling answered items', () => {
    const pack = makeSampleSubjectPack()
    const first = pack.questions.find((question) => question.id === 3)!
    const second = {
      ...first,
      id: 5,
      canonicalId: 5,
      sourceKey: '2025-5',
      questionNo: 5,
      sourceLabel: '2025年·第5题',
      stem: '已自评简答题',
    }
    pack.questions = [...pack.questions, second]
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const notify = vi.fn()
    const progress = createEmptyProgress()
    progress.settledRuns.unansweredPending = {
      id: 'unansweredPending',
      subjectCode: pack.subject.code,
      title: '仅剩未作答待评题',
      subtitle: '共 2 题',
      scopeKind: 'mock',
      mode: 'exam',
      questionIds: [3, 5],
      items: [
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 1,
        },
        {
          questionId: 5,
          canonicalId: 5,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '已评作答',
          gradingStatus: 'self',
          rubricScores: { r1: 1, r2: 1 },
          selfGradedAt: 123,
          outcome: 'correct',
          earnedScore: 4,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 2,
        },
      ],
      totalScore: 4,
      maxScore: 8,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      pendingCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 3,
    }
    const progressRef = { current: progress }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify,
      },
      dom,
    )

    const answer = '已评作答'
    const parsed = parseAiGradePayload(
      JSON.stringify({
        runId: 'unansweredPending',
        grades: [
          {
            questionId: 5,
            answerDigest: computeAnswerDigest(answer),
            rubricScores: { r1: 0, r2: 0 },
            comment: '重新批改',
          },
        ],
      }),
      pack.questions,
      { runId: 'unansweredPending', answerDigests: new Map([[5, computeAnswerDigest(answer)]]) },
    )
    expect(parsed.errors).toEqual([])
    result.current.handleApplyAiGrades('unansweredPending', parsed.items, true)

    const run = progressRef.current.settledRuns.unansweredPending
    const unanswered = run.items.find((item) => item.questionId === 3)!
    const regraded = run.items.find((item) => item.questionId === 5)!
    expect(unanswered.gradingStatus).toBe('pending')
    expect(unanswered.textAnswer).toBe('')
    expect(regraded.gradingStatus).toBe('ai_assisted')
    expect(regraded.earnedScore).toBe(0)
    expect(regraded.aiComment).toBe('重新批改')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已成功回填 1 道主观题 AI 评分'), 'success')
    unmount()
  })

  it('preserves historical notes while editing or clearing the active run note section', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const runId = 'note-history-run'
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: { '3': { canonicalId: 3, text: '历史笔记', updatedAt: 100 } },
      activeRuns: {
        [runId]: {
          id: runId,
          subjectCode: pack.subject.code,
          title: '历史笔记保护',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'exam',
          questionIds: [3],
          currentIndex: 0,
          drafts: {},
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const progressRef = { current: progress }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )

    result.current.handleUpdateDraft(runId, 3, { note: '本轮思路' })
    expect(progressRef.current.activeRuns[runId].drafts[3].note).toBe('本轮思路')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 本轮思路')

    result.current.handleUpdateDraft(runId, 3, { note: '本轮修改' })
    expect(progressRef.current.activeRuns[runId].drafts[3].note).toBe('本轮修改')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 本轮修改')

    result.current.handleUpdateDraft(runId, 3, { note: '' })
    expect(progressRef.current.activeRuns[runId].drafts[3].note).toBe('')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记')

    result.current.handleUpdateDraft(runId, 3, { note: '第二轮' })
    result.current.handleSubmitRun(runId, 1000)
    expect(progressRef.current.settledRuns[runId].items[0].note).toBe('第二轮')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 第二轮')

    result.current.handleUpdateSettledReviewNote(runId, 3, 3, '复盘A')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 第二轮\n[复盘补记] 复盘A')
    result.current.handleUpdateSettledReviewNote(runId, 3, 3, '复盘B')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 第二轮\n[复盘补记] 复盘B')
    result.current.handleUpdateSettledReviewNote(runId, 3, 3, '')
    expect(progressRef.current.questionNotes['3']?.text).toBe('历史笔记\n[本轮笔记] 第二轮')
    unmount()
  })

  it('completes missing rubric points on self-grade, AI backfill, and settlement', () => {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
    const runId = 'rubric-fill-run'
    const progressRef = {
      current: {
        ...createEmptyProgress(),
        schemaVersion: 2,
        activeRuns: {
          [runId]: {
            id: runId,
            subjectCode: pack.subject.code,
            title: '要点补零',
            subtitle: '共 1 题',
            scopeKind: 'kp',
            mode: 'study',
            questionIds: [3],
            currentIndex: 0,
            drafts: {
              3: {
                selected: [],
                excluded: [],
                note: '',
                textAnswer: '仅答第一要点',
                textAnswerUpdatedAt: 100,
                updatedAt: 100,
              },
            },
            createdAt: 10,
            updatedAt: 100,
          },
        },
      } as SyncableProgress,
    }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progressRef.current = updater(progressRef.current)
    })
    const { result, unmount } = renderHook(
      (props) => useComposedProgressActions(props),
      {
        currentSubjectCode: 'fire_technical',
        packsRef,
        progressRef,
        settingsRef,
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )

    result.current.handleUpdateSubjectiveGrade(runId, 3, {
      rubricScores: { r1: 1 },
      gradingStatus: 'self',
    })
    expect(progressRef.current.activeRuns[runId].drafts[3].rubricScores).toEqual({ r1: 1, r2: 0 })

    result.current.handleApplyAiGrades(
      runId,
      [
        {
          questionId: 3,
          runId,
          answerDigest: computeAnswerDigest('仅答第一要点'),
          sourceLabel: '2025年·第3题',
          maxScore: 4,
          rubricScores: { r1: 1 },
          computedScore: 2,
          warnings: [],
        },
      ],
      false,
    )
    expect(progressRef.current.activeRuns[runId].drafts[3].rubricScores).toEqual({ r1: 1, r2: 0 })

    result.current.handleSubmitRun(runId, 1000)
    const settledItem = progressRef.current.settledRuns[runId].items[0]
    expect(settledItem.rubricScores).toEqual({ r1: 1, r2: 0 })
    expect(settledItem.earnedScore).toBe(2)
    expect(sanitizeProgressWithReport(progressRef.current).progress.settledRuns[runId]).toBeDefined()
    unmount()
  })

  it('filters unknown rubric keys on manual and AI grading and keeps settled runs sanitizable', () => {
    const pack = makeSampleSubjectPack()
    const runId = 'rubric-whitelist-hook'
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [runId]: {
          id: runId,
          subjectCode: pack.subject.code,
          title: '白名单过滤',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: '',
              textAnswer: '作答',
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const { result, progressRef, notify, unmount } = renderComposedActions(dom, pack, progress)

    result.current.handleUpdateSubjectiveGrade(runId, 3, {
      rubricScores: { r1: 1, ghost: 1 },
      gradingStatus: 'self',
    })
    expect(progressRef.current.activeRuns[runId].drafts[3].rubricScores).toEqual({ r1: 1, r2: 0 })

    result.current.handleApplyAiGrades(
      runId,
      [
        {
          questionId: 3,
          runId,
          answerDigest: computeAnswerDigest('作答'),
          sourceLabel: '2025年·第3题',
          maxScore: 4,
          rubricScores: { r2: 1, ghost: 1 },
          computedScore: 2,
          warnings: [],
        },
      ],
      false,
    )
    expect(progressRef.current.activeRuns[runId].drafts[3].rubricScores).toEqual({ r1: 0, r2: 1 })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已成功回填 1 道'), 'success')

    result.current.handleSubmitRun(runId, 1000)
    const settledItem = progressRef.current.settledRuns[runId].items[0]
    expect(settledItem.rubricScores).toEqual({ r1: 0, r2: 1 })
    const report = sanitizeProgressWithReport(progressRef.current)
    expect(report.droppedSettledRuns).toBe(0)
    expect(report.progress.settledRuns[runId]?.items[0].rubricScores).toEqual({ r1: 0, r2: 1 })

    result.current.handleUpdateSubjectiveGrade(
      runId,
      3,
      { rubricScores: { r1: 1, ghost: 1 }, gradingStatus: 'self' },
      true,
    )
    expect(progressRef.current.settledRuns[runId].items[0].rubricScores).toEqual({ r1: 1, r2: 0 })
    unmount()
  })

  it('rejects rubric-less or definition-less subjective grading without override and preserves original score', () => {
    const pack = makeSampleSubjectPack()
    pack.questions = pack.questions.map((q) => (q.id === 3 ? { ...q, rubric: [] } : q))
    const activeRunId = 'missing-rubric-active'
    const activeProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [activeRunId]: {
          id: activeRunId,
          subjectCode: pack.subject.code,
          title: '缺评分细则',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: '',
              textAnswer: '作答',
              textAnswerUpdatedAt: 100,
              gradingStatus: 'self',
              rubricScores: { r1: 1 },
              manualScoreOverride: 3,
              selfGradedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const active = renderComposedActions(dom, pack, activeProgress)
    active.result.current.handleUpdateSubjectiveGrade(activeRunId, 3, {
      rubricScores: { r1: 1 },
      gradingStatus: 'self',
    })
    expect(active.notify).toHaveBeenCalledWith(expect.stringContaining('评分细则'), 'error')
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3]).toMatchObject({
      rubricScores: { r1: 1 },
      manualScoreOverride: 3,
      selfGradedAt: 100,
    })
    active.result.current.handleUpdateSubjectiveGrade(activeRunId, 3, {
      rubricScores: { r1: 1 },
      manualScoreOverride: 2,
      gradingStatus: 'self',
    })
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3]).toMatchObject({
      manualScoreOverride: 2,
    })
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].rubricScores).toBeUndefined()
    active.unmount()

    // Missing question definition on a settled item also retains its original score.
    const packWithoutQuestion = makeSampleSubjectPack()
    packWithoutQuestion.questions = packWithoutQuestion.questions.filter((q) => q.id !== 3)
    const settledRunId = 'missing-definition-settled'
    const settledProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        [settledRunId]: {
          id: settledRunId,
          subjectCode: packWithoutQuestion.subject.code,
          title: '缺定义',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '作答',
              gradingStatus: 'self',
              rubricScores: { r1: 1 },
              selfGradedAt: 123,
              outcome: 'omission',
              earnedScore: 3,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 3,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 1,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, packWithoutQuestion, settledProgress)
    settled.result.current.handleUpdateSubjectiveGrade(
      settledRunId,
      3,
      { rubricScores: { r1: 1 }, gradingStatus: 'self' },
      true,
    )
    expect(settled.notify).toHaveBeenCalledWith(expect.stringContaining('评分细则'), 'error')
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0]).toMatchObject({
      earnedScore: 3,
      outcome: 'omission',
      selfGradedAt: 123,
    })
    settled.result.current.handleUpdateSubjectiveGrade(
      settledRunId,
      3,
      { rubricScores: {}, manualScoreOverride: 2.5, gradingStatus: 'self' },
      true,
    )
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0]).toMatchObject({
      earnedScore: 2.5,
      outcome: 'omission',
      manualScoreOverride: 2.5,
    })
    settled.unmount()
  })

  it('enforces the 12000-char cap and truncation notice when appending AI comments to notes', () => {
    const pack = makeSampleSubjectPack()
    const longComment = '新'.repeat(500)
    const activeRunId = 'ai-note-cap-active'
    const baseNote = '旧'.repeat(AI_NOTE_MAX_CHARS - 50)
    const activeProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [activeRunId]: {
          id: activeRunId,
          subjectCode: pack.subject.code,
          title: 'AI 评语上限',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: baseNote,
              noteUpdatedAt: 100,
              textAnswer: '作答',
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const active = renderComposedActions(dom, pack, activeProgress)
    const activeItem = {
      questionId: 3,
      runId: activeRunId,
      answerDigest: computeAnswerDigest('作答'),
      sourceLabel: '2025年·第3题',
      maxScore: 4,
      rubricScores: { r1: 1 as const, r2: 1 as const },
      computedScore: 4,
      comment: longComment,
      warnings: [],
    }
    active.result.current.handleApplyAiGrades(activeRunId, [activeItem], false, { appendCommentToNote: true })
    const activeDraft = active.progressRef.current.activeRuns[activeRunId].drafts[3]
    expect(activeDraft.note.length).toBeLessThanOrEqual(AI_NOTE_MAX_CHARS)
    expect(activeDraft.note.startsWith(`${baseNote}\n[AI评语] `)).toBe(true)
    expect(active.progressRef.current.questionNotes['3']?.text.length ?? 0).toBeLessThanOrEqual(AI_NOTE_MAX_CHARS)
    expect(active.notify).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`超过 ${AI_NOTE_MAX_CHARS} 字已截断`)),
      'success',
    )
    active.unmount()

    const settledRunId = 'ai-note-cap-settled'
    const settledProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        [settledRunId]: {
          id: settledRunId,
          subjectCode: pack.subject.code,
          title: 'AI 评语上限已交卷',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '作答',
              gradingStatus: 'pending',
              outcome: 'skipped',
              earnedScore: 0,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
              reviewNote: baseNote,
              reviewNoteUpdatedAt: 100,
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
          pendingCount: 1,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, pack, settledProgress)
    settled.result.current.handleApplyAiGrades(
      settledRunId,
      [
        {
          ...activeItem,
          runId: settledRunId,
          rubricScores: { r1: 1, r2: 1 },
        },
      ],
      true,
      { appendCommentToNote: true },
    )
    const settledItem = settled.progressRef.current.settledRuns[settledRunId].items[0]
    expect(settledItem.reviewNote?.length ?? 0).toBeLessThanOrEqual(AI_NOTE_MAX_CHARS)
    expect(settledItem.reviewNote?.startsWith(`${baseNote}\n[AI评语] `)).toBe(true)
    expect(settled.progressRef.current.questionNotes['3']?.text.length ?? 0).toBeLessThanOrEqual(AI_NOTE_MAX_CHARS)
    expect(settled.notify).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`超过 ${AI_NOTE_MAX_CHARS} 字已截断`)),
      'success',
    )
    settled.unmount()
  })

  it('applies AI grades only to answered subjective items with strict binding fields', () => {
    const pack = makeSampleSubjectPack()
    const activeRunId = 'ai-answered-active'
    const activeProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [activeRunId]: {
          id: activeRunId,
          subjectCode: pack.subject.code,
          title: '仅已作答',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: { 3: { selected: [], excluded: [], note: '', updatedAt: 100 } },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const active = renderComposedActions(dom, pack, activeProgress)
    const baseItem = {
      questionId: 3,
      sourceLabel: '2025年·第3题',
      maxScore: 4,
      rubricScores: { r1: 1 as const, r2: 0 as const },
      computedScore: 2,
      comment: 'AI 评语',
      warnings: [],
    }
    active.result.current.handleApplyAiGrades(
      activeRunId,
      [{ ...baseItem, runId: activeRunId, answerDigest: computeAnswerDigest('') }],
      false,
    )
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].gradingStatus).toBeUndefined()
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].aiComment).toBeUndefined()

    active.result.current.handleChangeTextAnswer(activeRunId, 3, '作答')
    active.result.current.handleApplyAiGrades(activeRunId, [baseItem], false)
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].aiComment).toBeUndefined()
    expect(active.notify).toHaveBeenCalledWith(expect.stringContaining('不匹配'), 'error')

    active.result.current.handleApplyAiGrades(activeRunId, [{ ...baseItem, runId: activeRunId }], false)
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].aiComment).toBeUndefined()

    active.result.current.handleApplyAiGrades(
      activeRunId,
      [{ ...baseItem, runId: activeRunId, answerDigest: computeAnswerDigest('作答') }],
      false,
    )
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3]).toMatchObject({
      gradingStatus: 'ai_assisted',
      aiComment: 'AI 评语',
    })
    active.unmount()

    const settledRunId = 'ai-answered-settled'
    const settledProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        [settledRunId]: {
          id: settledRunId,
          subjectCode: pack.subject.code,
          title: '已交卷仅已作答',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '',
              gradingStatus: 'pending',
              outcome: 'skipped',
              earnedScore: 0,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
          pendingCount: 1,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, pack, settledProgress)
    settled.result.current.handleApplyAiGrades(
      settledRunId,
      [{ ...baseItem, runId: settledRunId, answerDigest: computeAnswerDigest('') }],
      true,
    )
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0]).toMatchObject({
      gradingStatus: 'pending',
      earnedScore: 0,
    })
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0].aiComment).toBeUndefined()

    settled.progressRef.current = {
      ...settled.progressRef.current,
      settledRuns: {
        [settledRunId]: {
          ...settled.progressRef.current.settledRuns[settledRunId],
          items: [
            {
              ...settled.progressRef.current.settledRuns[settledRunId].items[0],
              textAnswer: '作答',
            },
          ],
        },
      },
    }
    settled.result.current.handleApplyAiGrades(
      settledRunId,
      [{ ...baseItem, answerDigest: computeAnswerDigest('作答') }],
      true,
    )
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0].gradingStatus).toBe('pending')
    settled.result.current.handleApplyAiGrades(
      settledRunId,
      [{ ...baseItem, runId: settledRunId, answerDigest: computeAnswerDigest('作答') }],
      true,
    )
    expect(settled.progressRef.current.settledRuns[settledRunId].items[0]).toMatchObject({
      gradingStatus: 'ai_assisted',
      aiComment: 'AI 评语',
    })
    settled.unmount()
  })

  it('freezes answer versions when a late active mistake annotation edits the draft', () => {
    vi.useFakeTimers()
    vi.setSystemTime(2000)
    const pack = makeSampleSubjectPack()
    const runId = 'annotation-freeze'
    const baseRun: ActiveRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '标注并发',
      subtitle: '共 1 题',
      scopeKind: 'kp',
      mode: 'exam',
      questionIds: [1],
      currentIndex: 0,
      drafts: { 1: { selected: ['A'], excluded: [], note: '', updatedAt: 1000 } },
      createdAt: 10,
      updatedAt: 1000,
    }
    const progress: SyncableProgress = { ...createEmptyProgress(), updatedAt: 1000, activeRuns: { [runId]: baseRun } }
    const active = renderComposedActions(dom, pack, progress)
    active.result.current.handleUpdateMistakeAnnotation(runId, 1, ['careless_reading'], '标注', false)
    const annotated = active.progressRef.current.activeRuns[runId].drafts[1]
    expect(annotated).toMatchObject({
      selectionUpdatedAt: 1000,
      flaggedUpdatedAt: 1000,
      updatedAt: 2000,
    })
    expect(annotated.mistakeAnnotation?.note).toBe('标注')

    const peer: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1500,
      activeRuns: {
        [runId]: {
          ...baseRun,
          updatedAt: 1500,
          drafts: {
            1: {
              selected: ['B'],
              excluded: [],
              note: '',
              selectionUpdatedAt: 1500,
              flaggedUpdatedAt: 1000,
              updatedAt: 1500,
            },
          },
        },
      },
    }
    for (const merged of [
      mergeProgress(active.progressRef.current, peer),
      mergeProgress(peer, active.progressRef.current),
    ]) {
      expect(merged.activeRuns[runId].drafts[1]).toMatchObject({
        selected: ['B'],
        mistakeAnnotation: { note: '标注' },
      })
    }
    active.unmount()
  })

  it('never shortens existing notes when an AI comment has no remaining space', () => {
    const pack = makeSampleSubjectPack()
    const fullBaseNote = `${'旧'.repeat(AI_NOTE_MAX_CHARS - 1)} `
    expect(fullBaseNote).toHaveLength(AI_NOTE_MAX_CHARS)

    const activeRunId = 'ai-note-full-active'
    const activeProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [activeRunId]: {
          id: activeRunId,
          subjectCode: pack.subject.code,
          title: 'AI 评语已满',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: fullBaseNote,
              noteUpdatedAt: 100,
              textAnswer: '作答',
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const active = renderComposedActions(dom, pack, activeProgress)
    active.result.current.handleApplyAiGrades(
      activeRunId,
      [
        {
          questionId: 3,
          runId: activeRunId,
          answerDigest: computeAnswerDigest('作答'),
          sourceLabel: '2025年·第3题',
          maxScore: 4,
          rubricScores: { r1: 1, r2: 1 },
          computedScore: 4,
          comment: '无法追加的 AI 评语',
          warnings: [],
        },
      ],
      false,
      { appendCommentToNote: true },
    )
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].note).toBe(fullBaseNote)
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].gradingStatus).toBe('ai_assisted')
    expect(active.progressRef.current.questionNotes['3']).toBeUndefined()
    expect(active.notify).toHaveBeenCalledWith(expect.stringContaining('1 条因笔记已满未追加'), 'success')
    active.unmount()

    const settledRunId = 'ai-note-full-settled'
    const settledProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        [settledRunId]: {
          id: settledRunId,
          subjectCode: pack.subject.code,
          title: 'AI 评语已满已交卷',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '作答',
              gradingStatus: 'pending',
              outcome: 'skipped',
              earnedScore: 0,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
              reviewNote: fullBaseNote,
              reviewNoteUpdatedAt: 100,
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
          pendingCount: 1,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, pack, settledProgress)
    settled.result.current.handleApplyAiGrades(
      settledRunId,
      [
        {
          questionId: 3,
          runId: settledRunId,
          answerDigest: computeAnswerDigest('作答'),
          sourceLabel: '2025年·第3题',
          maxScore: 4,
          rubricScores: { r1: 1, r2: 1 },
          computedScore: 4,
          comment: '无法追加的 AI 评语',
          warnings: [],
        },
      ],
      true,
      { appendCommentToNote: true },
    )
    const settledItem = settled.progressRef.current.settledRuns[settledRunId].items[0]
    expect(settledItem.reviewNote).toBe(fullBaseNote)
    expect(settledItem.gradingStatus).toBe('ai_assisted')
    expect(settled.progressRef.current.questionNotes['3']).toBeUndefined()
    expect(settled.notify).toHaveBeenCalledWith(expect.stringContaining('1 条因笔记已满未追加'), 'success')
    settled.unmount()
  })

  it('reports partial AI Grade backfill when some items fail strict binding', () => {
    const pack = makeSampleSubjectPack()
    const baseQuestion = pack.questions[2]
    pack.questions = [
      ...pack.questions,
      {
        ...baseQuestion,
        id: 5,
        canonicalId: 5,
        sourceKey: '2025-5',
        questionNo: 5,
        sourceLabel: '2025年·第5题',
      },
    ]
    const runId = 'partial-ai-binding'
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [runId]: {
          id: runId,
          subjectCode: pack.subject.code,
          title: '部分绑定回填',
          subtitle: '共 2 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3, 5],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: '',
              textAnswer: '作答3',
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
            5: {
              selected: [],
              excluded: [],
              note: '',
              textAnswer: '作答5',
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const { result, progressRef, notify, unmount } = renderComposedActions(dom, pack, progress)
    result.current.handleApplyAiGrades(
      runId,
      [
        {
          questionId: 3,
          runId,
          answerDigest: computeAnswerDigest('作答3'),
          sourceLabel: '2025年·第3题',
          maxScore: 4,
          rubricScores: { r1: 1, r2: 1 },
          computedScore: 4,
          warnings: [],
        },
        {
          questionId: 5,
          runId,
          answerDigest: computeAnswerDigest('过期作答'),
          sourceLabel: '2025年·第5题',
          maxScore: 4,
          rubricScores: { r1: 0, r2: 0 },
          computedScore: 0,
          warnings: [],
        },
      ],
      false,
    )
    expect(progressRef.current.activeRuns[runId].drafts[3].gradingStatus).toBe('ai_assisted')
    expect(progressRef.current.activeRuns[runId].drafts[5].gradingStatus).toBeUndefined()
    expect(notify).toHaveBeenCalledWith(
      expect.stringMatching(/已成功回填 1 道.*已跳过 1 道轮次或作答摘要不匹配/),
      'success',
    )
    unmount()
  })

  it('skips AI grade backfill when the captured grading version changed, while keeping explicit unchanged overrides', () => {
    const pack = makeSampleSubjectPack()
    const runId = 'ai-version-settled'
    const answer = '我的主观题作答'
    const settledProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: {
        [runId]: {
          id: runId,
          subjectCode: pack.subject.code,
          title: '评分版本冲突',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: answer,
              gradingStatus: 'pending',
              outcome: 'skipped',
              earnedScore: 0,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
          pendingCount: 1,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, pack, settledProgress)
    const pendingSnapshot = captureAiGradeVersionSnapshot(runId, [3], new Map([[3, { gradingStatus: 'pending' }]]))

    settled.result.current.handleUpdateSubjectiveGrade(
      runId,
      3,
      { rubricScores: { r1: 1, r2: 1 }, gradingStatus: 'self' },
      true,
    )
    const manualItem = settled.progressRef.current.settledRuns[runId].items[0]
    expect(manualItem).toMatchObject({ gradingStatus: 'self', earnedScore: 4 })

    const parsedItem = {
      questionId: 3,
      runId,
      answerDigest: computeAnswerDigest(answer),
      sourceLabel: '2025年·第3题',
      maxScore: 4,
      rubricScores: { r1: 0 as const, r2: 0 as const },
      computedScore: 0,
      comment: '迟到的 AI 评分',
      warnings: [],
    }
    settled.result.current.handleApplyAiGrades(runId, [parsedItem], true, {
      gradingVersionSnapshot: pendingSnapshot,
    })
    expect(settled.progressRef.current.settledRuns[runId].items[0]).toMatchObject({
      gradingStatus: 'self',
      earnedScore: 4,
      selfGradedAt: manualItem.selfGradedAt,
    })
    expect(settled.progressRef.current.settledRuns[runId].items[0].aiComment).toBeUndefined()
    expect(settled.notify).toHaveBeenCalledWith(expect.stringContaining('评分已变化'), 'info')

    const unchangedSnapshot = captureAiGradeVersionSnapshot(runId, [3], new Map([[3, manualItem]]))
    settled.result.current.handleApplyAiGrades(
      runId,
      [
        {
          ...parsedItem,
          rubricScores: { r1: 1 as const, r2: 1 as const },
          computedScore: 4,
          comment: '显式重评',
        },
      ],
      true,
      { gradingVersionSnapshot: unchangedSnapshot },
    )
    expect(settled.progressRef.current.settledRuns[runId].items[0]).toMatchObject({
      gradingStatus: 'ai_assisted',
      earnedScore: 4,
      aiComment: '显式重评',
    })
    settled.unmount()

    const activeRunId = 'ai-version-active'
    const activeProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [activeRunId]: {
          id: activeRunId,
          subjectCode: pack.subject.code,
          title: '进行中评分版本冲突',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'study',
          questionIds: [3],
          currentIndex: 0,
          drafts: {
            3: {
              selected: [],
              excluded: [],
              note: '',
              textAnswer: answer,
              textAnswerUpdatedAt: 100,
              updatedAt: 100,
            },
          },
          createdAt: 10,
          updatedAt: 100,
        },
      },
    }
    const active = renderComposedActions(dom, pack, activeProgress)
    const activePendingSnapshot = captureAiGradeVersionSnapshot(
      activeRunId,
      [3],
      new Map([[3, { gradingStatus: 'pending' }]]),
    )
    active.result.current.handleUpdateSubjectiveGrade(
      activeRunId,
      3,
      { rubricScores: { r1: 1, r2: 1 }, gradingStatus: 'self' },
      false,
    )
    active.result.current.handleApplyAiGrades(activeRunId, [{ ...parsedItem, runId: activeRunId }], false, {
      gradingVersionSnapshot: activePendingSnapshot,
    })
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].gradingStatus).toBe('self')
    expect(active.progressRef.current.activeRuns[activeRunId].drafts[3].aiComment).toBeUndefined()
    active.unmount()
  })

  it('writes settled review notes to the authoritative settled-item canonical id', () => {
    const pack = makeSampleSubjectPack()
    const remappedPack: SubjectPack = {
      ...pack,
      questions: pack.questions.map((question) => (question.id === 3 ? { ...question, canonicalId: 300 } : question)),
    }
    const runId = 'settled-canonical-mapping'
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: {
        '30': { canonicalId: 30, text: '原题历史笔记', updatedAt: 100 },
        '300': { canonicalId: 300, text: '另一道题历史笔记', updatedAt: 100 },
      },
      settledRuns: {
        [runId]: {
          id: runId,
          subjectCode: pack.subject.code,
          title: '历史映射变化',
          subtitle: '共 1 题',
          scopeKind: 'kp',
          mode: 'exam',
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 30,
              questionType: 'short_answer',
              selected: [],
              correctOptionIds: [],
              textAnswer: '作答',
              gradingStatus: 'pending',
              outcome: 'skipped',
              earnedScore: 0,
              maxScore: 4,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
          pendingCount: 1,
          startedAt: 10,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }
    const settled = renderComposedActions(dom, remappedPack, progress)
    settled.result.current.handleUpdateSettledReviewNote(runId, 3, 300, '复盘结论')

    expect(settled.progressRef.current.questionNotes['30']).toMatchObject({
      canonicalId: 30,
      text: '原题历史笔记\n[复盘补记] 复盘结论',
    })
    expect(settled.progressRef.current.questionNotes['300']).toEqual({
      canonicalId: 300,
      text: '另一道题历史笔记',
      updatedAt: 100,
    })
    expect(settled.progressRef.current.settledRuns[runId].items[0].reviewNote).toBe('复盘结论')
    settled.unmount()
  })
})
