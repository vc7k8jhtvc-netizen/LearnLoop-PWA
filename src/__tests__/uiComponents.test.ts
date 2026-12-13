import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { MistakeAnnotationPanel } from '../components/practice/MistakeAnnotationPanel'
import { getSyncVisualMeta } from '../lib/autoSync'
import { buildHistorySummary } from '../lib/historyDiagnostics'
import type { ManifestSubject } from '../types'
import {
  MiniElement,
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
} from './helpers/miniDom'

describe('UI components with MiniDOM', () => {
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
    expect(dom.container.querySelector('.summaryTile.pass')).toBeNull()
    expect(dom.container.querySelectorAll('.summaryGaugeMarker').length).toBe(0)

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
    expect(dom.container.querySelector('.summaryTile.pass')).not.toBeNull()
    expect(dom.container.querySelectorAll('.summaryGaugeMarker').length).toBe(1)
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
    await vi.waitFor(() => {
      expect(exportSnapshot).toHaveBeenCalledTimes(1)
      expect(downloadFile).toHaveBeenCalledTimes(1)
    })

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

  it('preserves trailing spaces during MistakeAnnotationPanel autosave and trims on blur', async () => {
    vi.useFakeTimers()
    const onSave = vi.fn()
    renderComponent(
      h(MistakeAnnotationPanel, {
        idSuffix: 'test-q1',
        onSave,
      }),
      dom.container,
    )

    const textarea = dom.container.querySelector('textarea')!
    textarea.value = '审题遗漏  '
    textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }))

    vi.advanceTimersByTime(600)
    expect(onSave).toHaveBeenCalledWith([], '审题遗漏')
    expect(textarea.value).toBe('审题遗漏  ')

    textarea.dispatchEvent(new MiniEvent('focusout', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(textarea.value).toBe('审题遗漏')
  })
})
