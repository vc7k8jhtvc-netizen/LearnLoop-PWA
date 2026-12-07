import crypto from 'node:crypto'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionDialog } from '../components/ActionDialog'
import {
  AppBottomTabBar,
  AppTopBar,
  AppUpdateBanner,
  handleGlassPointerLeave,
  handleGlassPointerMove,
} from '../components/AppShellChrome'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { HistorySummaryDashboard } from '../components/history/HistorySummaryDashboard'
import { LearningHeroCard, type SubjectOverviewMetrics } from '../components/home/LearningHeroCard'
import { useCloudSync } from '../hooks/useCloudSync'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useHashRoute } from '../hooks/useHashRoute'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import { usePracticeTimer } from '../hooks/usePracticeTimer'
import { useProgressActions } from '../hooks/useProgressActions'
import { useReviewRefreshSchedule } from '../hooks/useReviewRefreshClock'
import { useSubjectPacks } from '../hooks/useSubjectPacks'
import { useThemeMode } from '../hooks/useThemeMode'
import { parseAiGradePayload } from '../lib/aiGradeImport'
import { getSyncVisualMeta } from '../lib/autoSync'
import { buildHistorySummary } from '../lib/historyDiagnostics'
import { createEmptyProgress, mergeProgress, stableJson } from '../lib/merge'
import { clearPackCache } from '../lib/packLoader'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type {
  FontScale,
  LocalSettings,
  ManifestSubject,
  PackManifest,
  ResolvedTheme,
  SubjectPack,
  SyncableProgress,
  ThemeMode,
} from '../types'
import {
  MiniElement,
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'

function shortSha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
}

function makePack(): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-07T00:00:00Z',
    baseline: 'test-pack',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2025'],
    knowledgePoints: [
      {
        id: 10,
        code: 'kp.10',
        title: '建筑耐火等级',
        kind: 'section',
        group: '第二篇 建筑防火',
        sourceTitle: '2026 教材精讲',
        pageStart: 10,
        pageEnd: 15,
      },
      {
        id: 11,
        code: 'kp.11',
        title: '防火分区',
        kind: 'section',
        group: '第二篇 建筑防火',
        sourceTitle: '2026 教材精讲',
        pageStart: 16,
        pageEnd: 20,
      },
    ],
    caseMaterials: [
      {
        id: 'case-1',
        year: '2025',
        caseNo: 1,
        kind: 'objective',
        title: '案例一',
        content: '某高层综合楼',
      },
    ],
    questions: [
      {
        id: 1,
        canonicalId: 1,
        sourceKey: '2025-1',
        year: '2025',
        questionNo: 1,
        type: 'single_choice',
        stem: '单选题题干',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
          { id: 'C', text: '选项C' },
          { id: 'D', text: '选项D' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析',
        kpIds: [10],
        sourceLabel: '2025年·第1题',
        maxScore: 1,
      },
      {
        id: 2,
        canonicalId: 2,
        sourceKey: '2025-2',
        year: '2025',
        questionNo: 2,
        type: 'multiple_choice',
        stem: '多选题题干',
        options: [
          { id: 'A', text: 'A' },
          { id: 'B', text: 'B' },
          { id: 'C', text: 'C' },
          { id: 'D', text: 'D' },
        ],
        correctOptionIds: ['A', 'B'],
        explanation: '解析2',
        kpIds: [11],
        sourceLabel: '2025年·第2题',
        maxScore: 2,
      },
      {
        id: 3,
        canonicalId: 3,
        sourceKey: '2025-3',
        year: '2025',
        questionNo: 3,
        type: 'short_answer',
        stem: '简答题题干',
        options: [],
        correctOptionIds: [],
        explanation: '参考答案',
        referenceAnswer: '参考答案要点：防烟、排烟',
        kpIds: [10],
        sourceLabel: '2025年·第3题',
        caseId: 'case-1',
        maxScore: 4,
        rubric: [
          { id: 'r1', text: '要点1', score: 2, keywords: ['防烟'] },
          { id: 'r2', text: '要点2', score: 2, keywords: ['排烟'] },
        ],
      },
      {
        id: 4,
        canonicalId: 4,
        sourceKey: '2025-4',
        year: '2025',
        questionNo: 4,
        type: 'single_choice',
        stem: '隔离题',
        options: [
          { id: 'A', text: 'A' },
          { id: 'B', text: 'B' },
        ],
        correctOptionIds: ['A'],
        explanation: '隔离',
        kpIds: [10],
        sourceLabel: '2025年·第4题',
        maxScore: 1,
        isolated: true,
        notice: { level: 'substantive_issue', label: '核验中', detail: '题干待校准' },
      },
    ],
  }
}

describe('Preact components & hooks behavior with MiniDOM', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    clearPackCache()
    dom.teardown()
  })

  describe('UI components', () => {
    it('renders AppTopBar, AppBottomTabBar, AppUpdateBanner and throttles Liquid Glass pointer glint with rAF', () => {
      const onNavigate = vi.fn()
      const onToggleTheme = vi.fn()
      const onSyncNow = vi.fn()
      const syncMeta = getSyncVisualMeta('synced')

      renderComponent(
        h('div', null, [
          h(AppTopBar, {
            key: 'top',
            activeView: 'home',
            hydrated: true,
            theme: 'light',
            syncConnected: true,
            syncing: false,
            syncError: false,
            syncVisualState: 'synced',
            syncMeta,
            onNavigate,
            onToggleTheme,
            onSyncNow,
          }),
          h(AppBottomTabBar, {
            key: 'bottom',
            activeView: 'history',
            onNavigate,
          }),
        ]),
        dom.container,
      )

      const navButtons = dom.container.querySelectorAll('.desktopNavItem')
      expect(navButtons).toHaveLength(3)
      expect(navButtons[0].getAttribute('aria-current')).toBe('page')
      navButtons[1].click()
      expect(onNavigate).toHaveBeenCalledWith({ view: 'history' })

      const themeBtn = dom.container.querySelector('button[title="切换为夜间模式"]')
      expect(themeBtn).not.toBeNull()
      themeBtn?.click()
      expect(onToggleTheme).toHaveBeenCalledTimes(1)

      const syncBtn = dom.container.querySelector('.syncIconBtn')
      expect(syncBtn).not.toBeNull()
      syncBtn?.click()
      expect(onSyncNow).toHaveBeenCalledTimes(1)

      const header = dom.container.querySelector('header.topbar') as MiniElement
      let rectCalls = 0
      header.getBoundingClientRect = () => {
        rectCalls += 1
        return { x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 50, width: 200, height: 50 }
      }

      // Touch pointer is ignored
      handleGlassPointerMove({
        pointerType: 'touch',
        clientX: 40,
        clientY: 10,
        currentTarget: header as unknown as HTMLElement,
      } as unknown as Parameters<typeof handleGlassPointerMove>[0])
      dom.flushRaf()
      expect(rectCalls).toBe(0)

      // Rapid mouse pointer moves coalesce into a single rAF using latest coordinates & cached rect
      handleGlassPointerMove({
        pointerType: 'mouse',
        clientX: 20,
        clientY: 10,
        currentTarget: header as unknown as HTMLElement,
      } as unknown as Parameters<typeof handleGlassPointerMove>[0])
      handleGlassPointerMove({
        pointerType: 'mouse',
        clientX: 100,
        clientY: 25,
        currentTarget: header as unknown as HTMLElement,
      } as unknown as Parameters<typeof handleGlassPointerMove>[0])
      expect(rectCalls).toBe(0)
      dom.flushRaf()
      expect(rectCalls).toBe(1)
      expect(header.style.getPropertyValue('--glass-mx')).toBe('50.0%')
      expect(header.style.getPropertyValue('--glass-my')).toBe('50.0%')
      expect(header.style.getPropertyValue('--glass-glint')).toBe('1')

      // Moving within 250ms reuses cached rect; leave cancels pending rAF and hides glint
      handleGlassPointerMove({
        pointerType: 'mouse',
        clientX: 50,
        clientY: 10,
        currentTarget: header as unknown as HTMLElement,
      } as unknown as Parameters<typeof handleGlassPointerMove>[0])
      handleGlassPointerLeave({
        currentTarget: header as unknown as HTMLElement,
      } as unknown as Parameters<typeof handleGlassPointerLeave>[0])
      dom.flushRaf()
      expect(rectCalls).toBe(1)
      expect(header.style.getPropertyValue('--glass-glint')).toBe('0')

      const onApply = vi.fn()
      const onDismiss = vi.fn()
      renderComponent(h(AppUpdateBanner, { onApply, onDismiss }), dom.container)
      dom.container.querySelector('.btn.sm.primary')?.click()
      dom.container.querySelector('.btn.sm.ghost')?.click()
      expect(onApply).toHaveBeenCalledTimes(1)
      expect(onDismiss).toHaveBeenCalledTimes(1)
    })

    it('renders AppBottomTabBar press states and LearningHeroCard interactive actions', () => {
      const onNavigate = vi.fn()
      renderComponent(h(AppBottomTabBar, { activeView: 'settings', onNavigate }), dom.container)
      const tabBtns = dom.container.querySelectorAll('.bottomTabItem')
      expect(tabBtns[2].getAttribute('aria-current')).toBe('page')
      tabBtns[0].dispatchEvent(new MiniEvent('pointerdown', { bubbles: true }))
      expect(dom.container.querySelector('.bottomTabTrack.pressing')).not.toBeNull()
      tabBtns[0].dispatchEvent(new MiniEvent('pointerup', { bubbles: true }))
      expect(dom.container.querySelector('.bottomTabTrack.pressing')).toBeNull()
      tabBtns[1].click()
      expect(onNavigate).toHaveBeenCalledWith({ view: 'history' })

      const subject: ManifestSubject = {
        code: 'fire_technical',
        name: '消防安全技术实务',
        shortName: '技术实务',
        exam: '一级注册消防工程师',
        file: 'data/fire_technical.json',
        sha: 'abc123def456',
        questionCount: 600,
        eligibleCount: 600,
        kpCount: 135,
        years: ['2025'],
      }
      const overview: SubjectOverviewMetrics = {
        total: 600,
        answered: 120,
        correctLatest: 90,
        wrongLatest: 30,
        accuracy: 75,
        pct: 20,
      }
      const onOpenWrongBank = vi.fn()
      const onOpenCatalog = vi.fn()
      const onStartAdaptiveReview = vi.fn()
      const onResumeRun = vi.fn()
      const onAbandonRun = vi.fn()

      renderComponent(
        h(LearningHeroCard, {
          currentSubject: subject,
          subjectOverview: overview,
          adaptiveReviewCount: 8,
          practiceMode: 'study',
          shuffleQuestions: true,
          shuffleOptions: false,
          primaryActiveRun: {
            id: 'run-active',
            subjectCode: 'fire_technical',
            title: '2025年真题',
            subtitle: '技术实务',
            scopeKind: 'annual',
            mode: 'study',
            questionIds: [1, 2],
            currentIndex: 0,
            drafts: { 1: { selected: ['A'], excluded: [], note: '', updatedAt: 100 } },
            createdAt: 100,
            updatedAt: 200,
          },
          onChangePracticeMode: vi.fn(),
          onToggleShuffleQuestions: vi.fn(),
          onToggleShuffleOptions: vi.fn(),
          onOpenWrongBank,
          onOpenCatalog,
          onStartAdaptiveReview,
          onStartMockExam: vi.fn(),
          onResumeRun,
          onAbandonRun,
        }),
        dom.container,
      )

      expect(dom.container.textContent).toContain('2025年真题')
      expect(dom.container.textContent).toContain('今日温故（8 题）')
      dom.container.querySelector('.heroStatBox.wrong.clickable')?.click()
      expect(onOpenWrongBank).toHaveBeenCalledTimes(1)

      const resumeBtn = dom.container.querySelectorAll('button').find((btn) => btn.textContent.includes('继续刷题'))
      resumeBtn?.click()
      expect(onResumeRun).toHaveBeenCalledWith('run-active')
    })

    it('renders HistorySummaryDashboard for empty and populated metrics', () => {
      const emptySummary = buildHistorySummary([])
      renderComponent(h(HistorySummaryDashboard, { summary: emptySummary }), dom.container)
      expect(dom.container.textContent).toContain('暂无')

      const fullSummary = buildHistorySummary([
        {
          id: 's1',
          subjectCode: 'fire_technical',
          title: '第一轮',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1, 2],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 100,
            },
            {
              questionId: 2,
              canonicalId: 2,
              selected: ['B'],
              correctOptionIds: ['A'],
              outcome: 'wrong',
              earnedScore: 0,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 100,
            },
          ],
          totalScore: 80,
          maxScore: 100,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 1,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: 200,
        },
      ])
      renderComponent(h(HistorySummaryDashboard, { summary: fullSummary }), dom.container)
      expect(dom.container.textContent).toContain('50%')
      expect(dom.container.textContent).toContain('1 轮')
    })

    it('catches child errors in ErrorBoundary and supports export->reset and failure->force-reset recovery', async () => {
      const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {})
      function Boom(): null {
        throw new Error('render boom')
      }

      const exportSnapshot = vi.fn(async () => '{"ok":true}')
      const downloadFile = vi.fn()
      const resetStorage = vi.fn(async () => {})
      const reloadPage = vi.fn()

      renderComponent(
        h(ErrorBoundary, { exportSnapshot, downloadFile, resetStorage, reloadPage, children: h(Boom, null) }),
        dom.container,
      )
      expect(dom.container.textContent).toContain('页面渲染遇到意外异常')
      expect(dom.container.textContent).toContain('render boom')

      const exportBtn = dom.container.querySelector('.errorStateActions .btn.primary')
      exportBtn?.click()
      await flushMicrotasks()
      expect(exportSnapshot).toHaveBeenCalledTimes(1)
      expect(downloadFile).toHaveBeenCalledTimes(1)

      const confirmCb = dom.container.querySelector('#recovery-backup-confirmed')!
      confirmCb.checked = true
      confirmCb.dispatchEvent(new MiniEvent('change', { bubbles: true }))

      const resetStepBtn = dom.container.querySelector('.errorStateActions .btn.soft')
      resetStepBtn?.click()
      const confirmResetBtn = dom.container
        .querySelectorAll('.btn.danger')
        .find((b) => b.textContent.includes('确认清空进度并刷新'))
      confirmResetBtn?.click()
      await flushMicrotasks()
      expect(resetStorage).toHaveBeenCalledTimes(1)
      expect(reloadPage).toHaveBeenCalledTimes(1)

      // Export failure -> skip backup force reset branch
      const failBoundaryEl = dom.document.createElement('div')
      dom.document.body.appendChild(failBoundaryEl)
      const failExport = vi.fn(async () => {
        throw new Error('IDB unreadable')
      })
      const forceResetStorage = vi.fn(async () => {})
      const forceReload = vi.fn()
      renderComponent(
        h(ErrorBoundary, {
          exportSnapshot: failExport,
          downloadFile,
          resetStorage: forceResetStorage,
          reloadPage: forceReload,
          children: h(Boom, null),
        }),
        failBoundaryEl,
      )
      failBoundaryEl.querySelector('.errorStateActions .btn.primary')?.click()
      await flushMicrotasks()
      const skipCb = failBoundaryEl.querySelector('#recovery-skip-backup-confirmed')!
      skipCb.checked = true
      skipCb.dispatchEvent(new MiniEvent('change', { bubbles: true }))
      failBoundaryEl
        .querySelectorAll('.btn.danger')
        .find((b) => b.textContent.includes('跳过备份强制重置'))
        ?.click()
      failBoundaryEl
        .querySelectorAll('.btn.danger')
        .find((b) => b.textContent.includes('确认跳过备份并强制清空'))
        ?.click()
      await flushMicrotasks()
      expect(forceResetStorage).toHaveBeenCalledTimes(1)
      expect(forceReload).toHaveBeenCalledTimes(1)
      expect(spyErr).toHaveBeenCalled()
      renderComponent(null, failBoundaryEl)
      dom.document.body.removeChild(failBoundaryEl)
    })
  })

  describe('Preact hooks', () => {
    it('drives full practice lifecycle through useProgressActions and its split sub-hooks', () => {
      const pack = makePack()
      const packsRef = { current: { fire_technical: pack } as Record<string, SubjectPack> }
      const progressRef = { current: createEmptyProgress() }
      const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
      const setCurrentSubjectCode = vi.fn()
      const onNavigateToPractice = vi.fn()
      const notify = vi.fn()
      const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
        progressRef.current = updater(progressRef.current)
      })

      const { result, unmount } = renderHook(
        (props) => useProgressActions(props),
        {
          currentSubjectCode: 'fire_technical',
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

      // Isolated/missing filter rejects when no eligible question remains
      result.current.handleStartRun({
        title: '全隔离',
        subtitle: '共 1 题',
        scopeKind: 'kp',
        questionIds: [4],
      })
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已被隔离'), 'info')

      // Start eligible run (with mixed isolated id filtered out)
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

      // Toggle option, exclude, flag, timer, draft note, text answer, index, star, starTable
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
      expect(progressRef.current.activeRuns[runId].elapsedMs).toBe(12_500)
      expect(progressRef.current.activeRuns[runId].timerLimitSec).toBe(3600)

      result.current.handleUpdateDraft(runId, 1, { note: '' }) // noop empty note
      result.current.handleUpdateDraft(runId, 1, { note: '笔记1' })
      expect(progressRef.current.questionNotes['1']?.text).toBe('笔记1')

      result.current.handleChangeTextAnswer(runId, 3, '主观作答内容')
      expect(progressRef.current.activeRuns[runId].drafts[3].textAnswer).toBe('主观作答内容')
      expect(progressRef.current.schemaVersion).toBe(2)

      // Subjective grading & AI backfill before settle
      result.current.handleUpdateSubjectiveGrade(runId, 3, {
        rubricScores: { r1: 1, r2: 0 },
        gradingStatus: 'self',
      })
      expect(progressRef.current.activeRuns[runId].drafts[3].gradingStatus).toBe('self')

      const parsedAi = parseAiGradePayload(
        JSON.stringify([
          { questionId: 3, rubricScores: { r1: 1, r2: 0.5 }, manualScoreOverride: 3.5, comment: '不错' },
        ]),
        pack.questions,
      )
      result.current.handleApplyAiGrades(runId, parsedAi.items, false, { appendCommentToNote: true })
      expect(progressRef.current.activeRuns[runId].drafts[3].aiComment).toBe('不错')

      // Star question & norm table
      result.current.handleToggleStar(1)
      expect(progressRef.current.starredQuestions?.['1']?.starred).toBe(true)
      result.current.handleToggleStar(1)
      expect(progressRef.current.starredQuestions?.['1']?.starred).toBe(false)

      result.current.handleToggleStarTable('  fire_technical:kp1:t0 ')
      expect(progressRef.current.starredTables?.['fire_technical:kp1:t0']?.starred).toBe(true)
      result.current.handleToggleStarTable('fire_technical:kp1:t0')
      expect(progressRef.current.starredTables?.['fire_technical:kp1:t0']?.starred).toBe(false)

      // Submit active run -> settled run
      result.current.handleSubmitRun(runId, 15_000)
      expect(progressRef.current.activeRuns[runId]).toBeUndefined()
      expect(progressRef.current.settledRuns[runId]).toBeDefined()

      // Debounced note save after remote settle falls back to settled reviewNote
      result.current.handleUpdateDraft(runId, 2, { note: '迟到笔记' })
      expect(progressRef.current.settledRuns[runId].items.find((i) => i.questionId === 2)?.reviewNote).toBe('迟到笔记')

      // Settled review note, mistake annotation, settled AI grade backfill, retest wrong
      result.current.handleUpdateSettledReviewNote(runId, 1, 1, '复盘笔记')
      result.current.handleUpdateMistakeAnnotation(runId, 1, ['concept_confused'], '区分概念')
      result.current.handleUpdateSubjectiveGrade(
        runId,
        3,
        { rubricScores: { r1: 1, r2: 1 }, manualScoreOverride: 4, gradingStatus: 'self' },
        true,
      )
      result.current.handleApplyAiGrades(runId, parsedAi.items, true, { appendCommentToNote: true })
      result.current.handleRetestWrongFromRun(progressRef.current.settledRuns[runId])
      expect(onNavigateToPractice).toHaveBeenCalledTimes(3)
      const retestRunId = onNavigateToPractice.mock.calls[2][0] as string
      result.current.handleAbandonRun(retestRunId)
      expect(progressRef.current.activeRuns[retestRunId]).toBeUndefined()

      // Template, import backup, restore archive, archive settled runs, clear records, delete
      result.current.handleUpdatePromptTemplate('自定义提示词')
      expect(progressRef.current.promptTemplate?.text).toBe('自定义提示词')

      const importedSnap = createEmptyProgress()
      importedSnap.questionNotes['99'] = { canonicalId: 99, text: '导入笔记', updatedAt: 123 }
      const restoreReport = result.current.handleImportProgress(importedSnap)
      expect(restoreReport.importedNoteCount).toBe(1)

      const archiveSnap = createEmptyProgress()
      archiveSnap.settledRuns['arch_1'] = {
        ...progressRef.current.settledRuns[runId],
        id: 'arch_1',
        settledAt: 500,
        updatedAt: 500,
      }
      expect(result.current.handleRestoreHistoryArchive(archiveSnap)).toBe(1)
      expect(
        result.current.handleArchiveSettledRuns({ [runId]: stableJson(progressRef.current.settledRuns[runId]) }, 9999),
      ).toBe(1)

      result.current.handleDeleteSettledRun('arch_1')
      expect(progressRef.current.settledRuns['arch_1']).toBeUndefined()

      result.current.handleToggleStar(2)
      result.current.handleToggleStarTable('fire_technical:t9')
      const cleared = result.current.handleClearLearningRecords({ includeNotes: true, includeStarred: true }, 99_999)
      expect(cleared.changed).toBe(true)
      expect(progressRef.current.starredTables?.['fire_technical:t9']?.starred).toBe(false)

      unmount()
    })

    it('clamps prompt template, flag, timer, start, and submit timestamps monotonically against fast-clock remote state', () => {
      const pack = makePack()
      const future = Date.now() + 3_600_000
      const remoteFastClock: SyncableProgress = {
        ...createEmptyProgress(),
        updatedAt: future + 50,
        promptTemplate: { text: '快时钟旧模板', updatedAt: future },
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
        (props) => useProgressActions(props),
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

      // Prompt template edit beats remote fast-clock timestamp on subsequent CRDT merge
      result.current.handleUpdatePromptTemplate('本地后写新模板')
      expect(progressRef.current.promptTemplate?.updatedAt).toBe(future + 1)
      expect(progressRef.current.updatedAt).toBe(future + 50)
      expect(mergeProgress(progressRef.current, remoteFastClock).promptTemplate?.text).toBe('本地后写新模板')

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

    it('synchronizes theme, meta tags, and OS color scheme via useThemeMode', () => {
      const onUpdateTheme = vi.fn()
      const { result, rerender, unmount } = renderHook(
        (props: {
          themeSetting: ThemeMode
          fontScale: FontScale | undefined
          onUpdateTheme: (t: ResolvedTheme) => void
        }) => useThemeMode(props),
        { themeSetting: 'system', fontScale: 'large', onUpdateTheme },
        dom,
      )
      expect(result.current.theme).toBe('light')
      expect(dom.document.documentElement.dataset.theme).toBe('light')
      expect(dom.document.documentElement.dataset.fontScale).toBe('large')

      dom.setMatchMediaDark(true)
      dom.flushRaf()
      expect(result.current.theme).toBe('dark')
      expect(dom.document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#070a10')
      expect(
        dom.document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute('content'),
      ).toBe('black-translucent')

      result.current.toggleTheme()
      expect(onUpdateTheme).toHaveBeenCalledWith('light')
      rerender({ themeSetting: 'light', fontScale: undefined, onUpdateTheme })
      expect(dom.document.documentElement.dataset.fontScale).toBe('normal')
      unmount()
    })

    it('manages hash route push/replace/popstate via useHashRoute', () => {
      ;(dom.window.location as { hash: string }).hash = '#/home?tab=bank'
      const { result, unmount } = renderHook(() => useHashRoute(), undefined, dom)
      expect(result.current.route).toEqual({ view: 'home', tab: 'bank' })

      result.current.navigateRoute({ view: 'settings' })
      expect((dom.window.location as { hash: string }).hash).toBe('#/settings')
      expect(result.current.route).toEqual({ view: 'settings' })

      result.current.navigateRoute({ view: 'practice', runId: 'r 1', settled: true }, { replace: true })
      expect((dom.window.location as { hash: string }).hash).toBe('#/practice/r%201/settled')

      ;(dom.window.location as { hash: string }).hash = '#/history'
      dom.document.windowTarget.dispatchEvent(new MiniEvent('hashchange'))
      expect(result.current.route).toEqual({ view: 'history' })
      unmount()
    })

    it('loads manifest and subject packs and retries failures via useSubjectPacks', async () => {
      const pack = makePack()
      const packJson = JSON.stringify(pack)
      const manifest: PackManifest = {
        schemaVersion: 1,
        updatedAt: '2026-12-07',
        subjects: [
          {
            code: 'fire_technical',
            name: pack.subject.name,
            shortName: pack.subject.shortName,
            exam: pack.subject.exam,
            file: 'data/fire_technical.json',
            sha: shortSha256(packJson),
            questionCount: pack.questions.length,
            eligibleCount: 3,
            kpCount: pack.knowledgePoints.length,
            years: pack.years,
          },
        ],
      }

      let manifestAttempts = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input)
          if (url.includes('manifest.json') && manifestAttempts < 2) {
            manifestAttempts += 1
            return new Response('server error', { status: 500 })
          }
          if (url.includes('manifest.json')) {
            return new Response(JSON.stringify(manifest), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (url.includes('fire_technical.json')) {
            return new Response(packJson, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response('not found', { status: 404 })
        }),
      )

      const notify = vi.fn()
      const setCurrentSubjectCode = vi.fn()
      const currentSubjectCodeRef = { current: 'fire_technical' }

      const { result, unmount } = renderHook(
        (props) => useSubjectPacks(props),
        { currentSubjectCodeRef, setCurrentSubjectCode, notify },
        dom,
      )

      await flushMicrotasks()
      await flushMicrotasks()
      expect(result.current.initError).toBeTruthy()

      result.current.handleRetryBootstrap()
      await flushMicrotasks()
      await flushMicrotasks()
      await flushMicrotasks()
      expect(result.current.initError).toBeNull()
      expect(result.current.packs.fire_technical?.questions).toHaveLength(4)

      result.current.handleRetrySubject('unknown_subject')
      unmount()
    })

    it('falls back unknown active subject, preloads remaining subjects via idle/delay timers, dedupes loads, and retries failed subject packs', async () => {
      const realSetTimeout = globalThis.setTimeout
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const waitUntil = async (predicate: () => boolean, timeoutMs = 1500) => {
        const start = Date.now()
        while (!predicate()) {
          if (Date.now() - start > timeoutMs) {
            throw new Error('Timed out waiting for async condition in useSubjectPacks test')
          }
          await new Promise<void>((resolve) => realSetTimeout(resolve, 2))
        }
      }

      const pack1 = makePack()
      const pack2: SubjectPack = {
        ...pack1,
        subject: {
          code: 'fire_comprehensive',
          name: '消防安全技术综合能力',
          shortName: '综合能力',
          exam: '一级注册消防工程师',
        },
      }
      const pack3: SubjectPack = {
        ...pack1,
        subject: {
          code: 'fire_case',
          name: '消防安全案例分析',
          shortName: '案例分析',
          exam: '一级注册消防工程师',
        },
      }
      const pack1Json = JSON.stringify(pack1)
      const pack2Json = JSON.stringify(pack2)
      const pack3Json = JSON.stringify(pack3)

      const sub1: ManifestSubject = {
        code: 'fire_technical',
        name: pack1.subject.name,
        shortName: pack1.subject.shortName,
        exam: pack1.subject.exam,
        file: 'data/fire_technical.json',
        sha: shortSha256(pack1Json),
        questionCount: pack1.questions.length,
        eligibleCount: 3,
        kpCount: pack1.knowledgePoints.length,
        years: pack1.years,
      }
      const sub2: ManifestSubject = {
        ...sub1,
        code: 'fire_comprehensive',
        name: pack2.subject.name,
        shortName: pack2.subject.shortName,
        file: 'data/fire_comprehensive.json',
        sha: shortSha256(pack2Json),
      }
      const sub3: ManifestSubject = {
        ...sub1,
        code: 'fire_case',
        name: pack3.subject.name,
        shortName: pack3.subject.shortName,
        file: 'data/fire_case.json',
        sha: shortSha256(pack3Json),
      }

      const manifest: PackManifest = {
        schemaVersion: 1,
        updatedAt: '2026-12-07',
        subjects: [sub1, sub2, sub3],
      }

      let failSub2 = true
      let resolveDeferredSub3: ((res: Response) => void) | null = null
      let deferSub3 = false

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input)
          if (url.includes('manifest.json')) {
            return new Response(JSON.stringify(manifest), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (url.includes('fire_technical.json')) {
            return new Response(pack1Json, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (url.includes('fire_comprehensive.json')) {
            if (failSub2) return new Response('unavailable', { status: 503 })
            return new Response(pack2Json, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (url.includes('fire_case.json')) {
            if (deferSub3) {
              return await new Promise<Response>((resolve) => {
                resolveDeferredSub3 = resolve
              })
            }
            return new Response(pack3Json, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response('not found', { status: 404 })
        }),
      )

      // Scenario A: requestIdleCallback branch + installing SW delay (2500ms) + unmount cancellation
      const cancelIdleSpy = vi.fn()
      const requestIdleSpy = vi.fn((cb: () => void) => {
        globalThis.setTimeout(cb, 50)
        return 42
      })
      dom.window.requestIdleCallback = requestIdleSpy
      dom.window.cancelIdleCallback = cancelIdleSpy
      const getRegA = vi.fn(async () => ({ installing: {} }))
      vi.stubGlobal('navigator', {
        serviceWorker: {
          controller: null,
          getRegistration: getRegA,
        },
      })

      const notifyA = vi.fn()
      const setCodeA = vi.fn()
      const codeRefA = { current: 'nonexistent_code' }
      const hookA = renderHook(
        (props) => useSubjectPacks(props),
        { currentSubjectCodeRef: codeRefA, setCurrentSubjectCode: setCodeA, notify: notifyA },
        dom,
      )

      await waitUntil(() => Boolean(hookA.result.current.packs.fire_technical) && getRegA.mock.calls.length > 0)
      expect(codeRefA.current).toBe('fire_technical')
      expect(setCodeA).toHaveBeenCalledWith('fire_technical')
      expect(hookA.result.current.loadingManifest).toBe(false)

      // Advance past 2500ms installing SW delay so requestIdleCallback gets scheduled, then unmount before it runs
      await vi.advanceTimersByTimeAsync(2500)
      expect(requestIdleSpy).toHaveBeenCalledTimes(1)
      hookA.unmount()
      expect(cancelIdleSpy).toHaveBeenCalledWith(42)

      // Scenario B: setTimeout idle fallback + rejected getRegistration + cache hit + retry
      clearPackCache()
      delete dom.window.requestIdleCallback
      delete dom.window.cancelIdleCallback
      const getRegB = vi.fn(async () => {
        throw new Error('SW disabled')
      })
      vi.stubGlobal('navigator', {
        serviceWorker: {
          controller: null,
          getRegistration: getRegB,
        },
      })

      const notifyB = vi.fn()
      const setCodeB = vi.fn()
      const codeRefB = { current: 'fire_technical' }
      const hookB = renderHook(
        (props) => useSubjectPacks(props),
        { currentSubjectCodeRef: codeRefB, setCurrentSubjectCode: setCodeB, notify: notifyB },
        dom,
      )

      await waitUntil(() => Boolean(hookB.result.current.packs.fire_technical) && getRegB.mock.calls.length > 0)

      // Idle preload fires after 1200ms setTimeout: sub2 fails silently, sub3 succeeds
      await vi.advanceTimersByTimeAsync(1200)
      await waitUntil(
        () =>
          Boolean(hookB.result.current.packErrors.fire_comprehensive) && Boolean(hookB.result.current.packs.fire_case),
      )
      expect(notifyB).not.toHaveBeenCalled()

      // Cache hit returns existing pack immediately
      const cached = await hookB.result.current.loadSingleSubject(sub1)
      expect(cached).toBe(hookB.result.current.packs.fire_technical)

      // Non-silent active failure calls notify when subject matches currentSubjectCodeRef
      codeRefB.current = 'fire_comprehensive'
      await hookB.result.current.loadSingleSubject(sub2)
      expect(notifyB).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'), 'error')

      // handleRetrySubject clears pack cache and succeeds when server recovers
      failSub2 = false
      hookB.result.current.handleRetrySubject('fire_comprehensive')
      await waitUntil(() => Boolean(hookB.result.current.packs.fire_comprehensive))
      expect(hookB.result.current.packErrors.fire_comprehensive).toBeUndefined()
      expect(hookB.result.current.packs.fire_comprehensive?.questions).toHaveLength(4)
      hookB.unmount()

      // Scenario C: concurrent loadSingleSubject for an uncached subject dedupes in-flight call -> returns null
      clearPackCache()
      deferSub3 = true
      const hookC = renderHook(
        (props) => useSubjectPacks(props),
        {
          currentSubjectCodeRef: { current: 'fire_technical' },
          setCurrentSubjectCode: vi.fn(),
          notify: vi.fn(),
        },
        dom,
      )
      await waitUntil(() => Boolean(hookC.result.current.packs.fire_technical))
      const p1 = hookC.result.current.loadSingleSubject(sub3)
      const p2 = hookC.result.current.loadSingleSubject(sub3)
      expect(await p2).toBeNull()
      const resolveSub3 = resolveDeferredSub3 as ((res: Response) => void) | null
      resolveSub3?.(
        new Response(pack3Json, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      expect(await p1).not.toBeNull()
      hookC.unmount()
    })

    it('debounces, flushes, and protects note edits via useDebouncedNote', () => {
      vi.useFakeTimers()
      const onCommitActiveNote = vi.fn()
      const onCommitSettledReviewNote = vi.fn()

      const { result, rerender, unmount } = renderHook(
        (props) => useDebouncedNote(props),
        {
          runId: 'run1',
          questionId: 1,
          canonicalId: 1,
          isSettled: false,
          committedNote: '初始',
          onCommitActiveNote,
          onCommitSettledReviewNote,
          debounceMs: 200,
        },
        dom,
      )

      result.current.handleNoteInput('修改中')
      expect(result.current.noteDraft).toBe('修改中')
      expect(result.current.noteDirty).toBe(true)

      vi.advanceTimersByTime(250)
      expect(onCommitActiveNote).toHaveBeenCalledWith('run1', 1, '修改中')

      // Context switch flushes pending edit before resetting
      result.current.handleNoteInput('待切题')
      rerender({
        runId: 'run1',
        questionId: 2,
        canonicalId: 2,
        isSettled: true,
        committedNote: '',
        onCommitActiveNote,
        onCommitSettledReviewNote,
        debounceMs: 200,
      })
      expect(onCommitActiveNote).toHaveBeenCalledWith('run1', 1, '待切题')

      // Visibility hide flushes settled note immediately
      result.current.handleNoteInput('复盘待刷盘')
      dom.document.visibilityState = 'hidden'
      dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
      expect(onCommitSettledReviewNote).toHaveBeenCalledWith('run1', 2, 2, '复盘待刷盘')
      unmount()
    })

    it('ticks, reminds at 30/10/0 minutes, pauses on hide, and switches modes via usePracticeTimer', () => {
      vi.useFakeTimers()
      let nowMs = 1000
      vi.spyOn(performance, 'now').mockImplementation(() => nowMs)

      const onPersistElapsed = vi.fn()
      const onNotify = vi.fn()

      const { result, unmount } = renderHook(
        (props) => usePracticeTimer(props),
        {
          runId: 'mock1',
          initialElapsedMs: 0,
          timerLimitSec: 3600,
          isSettled: false,
          onPersistElapsed,
          onNotify,
        },
        dom,
      )

      expect(result.current.isCountdown).toBe(true)
      expect(result.current.displayMode).toBe('countdown')
      result.current.toggleDisplayMode()
      expect(result.current.displayMode).toBe('elapsed')
      result.current.toggleDisplayMode()
      expect(result.current.displayMode).toBe('hidden')
      result.current.toggleDisplayMode()
      expect(result.current.displayMode).toBe('countdown')

      // Advance within MAX_TICK_DELTA_MS steps to trigger 30m, 10m, 0m warnings
      const stepTo = (targetElapsedMs: number) => {
        const targetNow = 1000 + targetElapsedMs
        while (nowMs < targetNow) {
          nowMs = Math.min(targetNow, nowMs + 1000)
          vi.advanceTimersByTime(1000)
        }
      }
      stepTo(30 * 60_000 + 1000)
      expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('30 分钟'), 'info')
      stepTo(50 * 60_000 + 1000)
      expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('10 分钟'), 'info')
      stepTo(60 * 60_000 + 1000)
      expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('参考时间已到'), 'info')

      // Visibility hidden pauses and persists
      dom.document.visibilityState = 'hidden'
      dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
      expect(onPersistElapsed).toHaveBeenCalled()
      unmount()
    })

    it('handles keyboard shortcuts and input/modal guards via usePracticeShortcuts', () => {
      const onGoToIndex = vi.fn()
      const onToggleFlag = vi.fn()
      const onCheckStudyAnswer = vi.fn()
      const onSelectOption = vi.fn()
      const onExcludeOption = vi.fn()

      const { rerender, unmount } = renderHook(
        (props) => usePracticeShortcuts(props),
        {
          blocked: false,
          disableCharacterShortcuts: false,
          isSettled: false,
          hasActiveRun: true,
          isStudyMode: true,
          isRevealed: false,
          isSubjective: false,
          hasCurrentQuestion: true,
          currentIndex: 1,
          questionsLength: 3,
          displayedOptions: [
            { option: { id: 'B', text: 'opt B' }, displayLetter: 'A', originalId: 'B' },
            { option: { id: 'A', text: 'opt A' }, displayLetter: 'B', originalId: 'A' },
          ],
          hasSelected: true,
          isTimedRun: false,
          onGoToIndex,
          onToggleFlag,
          onCheckStudyAnswer,
          onSelectOption,
          onExcludeOption,
        },
        dom,
      )

      dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'a', bubbles: true, cancelable: true }))
      expect(onSelectOption).toHaveBeenCalledWith('B')

      dom.document.body.dispatchEvent(
        new MiniEvent('keydown', { key: 'B', shiftKey: true, bubbles: true, cancelable: true }),
      )
      expect(onExcludeOption).toHaveBeenCalledWith('A')

      dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))
      expect(onToggleFlag).toHaveBeenCalledTimes(1)

      dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      expect(onGoToIndex).toHaveBeenCalledWith(0)

      dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      expect(onGoToIndex).toHaveBeenCalledWith(2)

      dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      expect(onCheckStudyAnswer).toHaveBeenCalledTimes(1)

      // Ctrl+Enter checks subjective answer even when target is the subjective textarea
      const textarea = dom.document.createElement('textarea')
      textarea.dataset.subjectiveAnswer = 'true'
      dom.document.body.appendChild(textarea)
      rerender({
        blocked: false,
        disableCharacterShortcuts: false,
        isSettled: false,
        hasActiveRun: true,
        isStudyMode: true,
        isRevealed: false,
        isSubjective: true,
        hasCurrentQuestion: true,
        currentIndex: 0,
        questionsLength: 3,
        displayedOptions: [],
        hasSelected: false,
        isTimedRun: false,
        onGoToIndex,
        onToggleFlag,
        onCheckStudyAnswer,
        onSelectOption,
        onExcludeOption,
      })
      textarea.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
      expect(onCheckStudyAnswer).toHaveBeenCalledTimes(2)
      unmount()
    })

    it('traps focus, cycles Tab/Shift+Tab, handles Escape, and restores focus via useFocusTrap & ActionDialog', () => {
      const triggerBtn = dom.document.createElement('button')
      dom.document.body.appendChild(triggerBtn)
      triggerBtn.focus()

      const dialogEl = dom.document.createElement('div')
      const dialogRef = { current: dialogEl as unknown as HTMLElement }
      const b1 = dom.document.createElement('button')
      const b2 = dom.document.createElement('button')
      dialogEl.appendChild(b1)
      dialogEl.appendChild(b2)
      dom.document.body.appendChild(dialogEl)

      const onEscape = vi.fn()
      const { unmount } = renderHook(
        () =>
          useFocusTrap({
            active: true,
            containerRef: dialogRef,
            triggerEl: triggerBtn as unknown as HTMLElement,
            onEscape,
          }),
        undefined,
        dom,
      )
      dom.flushRaf()

      expect(dom.document.activeElement).toBe(b1)
      expect(dom.document.body.style.overflow).toBe('hidden')

      // Shift+Tab on first focusable wraps to last
      dom.document.windowTarget.dispatchEvent(
        new MiniEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true }),
      )
      expect(dom.document.activeElement).toBe(b2)

      // Tab on last focusable wraps to first
      dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Tab', cancelable: true }))
      expect(dom.document.activeElement).toBe(b1)

      // Escape triggers onEscape
      dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(onEscape).toHaveBeenCalledTimes(1)

      unmount()
      expect(dom.document.activeElement).toBe(triggerBtn)
      expect(dom.document.body.style.overflow).toBe('')

      // Smoke-test ActionDialog backdrop dismiss & focus trap integration (portal mounts on document.body)
      const onCloseDialog = vi.fn()
      renderComponent(
        h(ActionDialog, {
          title: '确认弹窗',
          description: '说明',
          triggerEl: triggerBtn as unknown as HTMLElement,
          onClose: onCloseDialog,
          children: h('button', { type: 'button' }, '确定'),
        }),
        dom.container,
      )
      dom.flushRaf()
      expect(dom.document.querySelector('[role="dialog"]')).not.toBeNull()
      dom.document.querySelector('.actionDialogBackdrop')?.click()
      expect(onCloseDialog).toHaveBeenCalledTimes(1)
    })

    it('detects horizontal swipes and guards vertical scroll & edges via useHorizontalSwipe', () => {
      let perfNow = 100
      vi.spyOn(performance, 'now').mockImplementation(() => perfNow)

      const pane = dom.document.createElement('div')
      dom.document.body.appendChild(pane)
      const targetRef = { current: pane as unknown as HTMLElement }
      const onSwipeNext = vi.fn()
      const onSwipePrev = vi.fn()

      const { unmount } = renderHook(
        () =>
          useHorizontalSwipe({
            targetRef,
            enabled: true,
            blocked: false,
            contextKey: 'q:1',
            onSwipeNext,
            onSwipePrev,
          }),
        undefined,
        dom,
      )

      // Edge swipe (clientX < 20) ignored
      pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 10, clientY: 200 }] }))
      pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 150, clientY: 200 }] }))
      expect(onSwipePrev).not.toHaveBeenCalled()

      // Left swipe triggers next
      perfNow = 100
      pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 280, clientY: 200 }] }))
      perfNow = 180
      pane.dispatchEvent(new MiniEvent('touchmove', { touches: [{ clientX: 230, clientY: 202 }] }))
      perfNow = 240
      pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 160, clientY: 205 }] }))
      expect(onSwipeNext).toHaveBeenCalledTimes(1)

      // Right swipe triggers prev
      perfNow = 300
      pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 100, clientY: 200 }] }))
      perfNow = 420
      pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 240, clientY: 204 }] }))
      expect(onSwipePrev).toHaveBeenCalledTimes(1)
      unmount()
    })

    it('schedules review refresh callbacks and mounts useCloudSync cleanly', () => {
      vi.useFakeTimers()
      const onRefresh = vi.fn()
      const now = Date.now()
      const { unmount: unmountReview } = renderHook(
        () => useReviewRefreshSchedule(now + 1000, now, onRefresh),
        undefined,
        dom,
      )
      vi.advanceTimersByTime(1100)
      expect(onRefresh).toHaveBeenCalledTimes(1)

      dom.document.visibilityState = 'visible'
      dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
      expect(onRefresh).toHaveBeenCalledTimes(2)
      dom.document.windowTarget.dispatchEvent(new MiniEvent('pageshow'))
      expect(onRefresh).toHaveBeenCalledTimes(3)
      unmountReview()

      const progressRef = { current: createEmptyProgress() }
      const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
      const syncCreds = { githubToken: '', syncPassphrase: '' }
      const syncCredsRef = { current: syncCreds }
      const onMissingCredentials = vi.fn()
      const { result: cloudRes, unmount: unmountCloud } = renderHook(
        (props) => useCloudSync(props),
        {
          progressRef,
          settingsRef,
          syncCreds,
          syncCredsRef,
          hydrated: true,
          persistSettingsOnly: async () => true,
          setProgress: vi.fn(),
          reconcileActiveRouteAfterMerge: vi.fn(),
          onMissingCredentials,
          confirmPlaintextMigration: async () => false,
          notify: vi.fn(),
        },
        dom,
      )
      expect(cloudRes.current.syncConnected).toBe(false)
      expect(cloudRes.current.syncVisualState).toBe('disconnected')
      dom.document.windowTarget.dispatchEvent(new MiniEvent('offline'))
      expect(cloudRes.current.isOnline).toBe(false)
      dom.document.windowTarget.dispatchEvent(new MiniEvent('online'))
      expect(cloudRes.current.isOnline).toBe(true)
      void cloudRes.current.runSync(false)
      expect(onMissingCredentials).toHaveBeenCalledTimes(1)
      cloudRes.current.onExternalProgressReset()
      cloudRes.current.onExitPractice()
      unmountCloud()
    })
  })
})
