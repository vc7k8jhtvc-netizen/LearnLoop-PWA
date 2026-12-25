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
import { ExamCountdownBanner } from '../components/home/ExamCountdownBanner'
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

    expect(dom.container.querySelector('.brandSub')).toBeNull()
    expect(dom.container.querySelector('.topbar')?.textContent).not.toContain('一级注册消防工程师')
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

  it('renders the homepage exam countdown banner with Beijing calendar-day remaining time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T04:00:00.000Z'))
    renderComponent(h(ExamCountdownBanner, null), dom.container)

    const banner = dom.container.querySelector('.examCountdown')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-phase')).toBe('upcoming')
    expect(banner?.getAttribute('aria-label')).toContain('距离 2027 年 10 月 24 日 考试还有 310 天')
    expect(banner?.textContent).toContain('距离考试还有')
    expect(banner?.textContent).toContain('310天')
    expect(banner?.textContent).toContain('中级注册安全工程师考试')
    expect(banner?.textContent).toContain('2027 年 10 月 24 日')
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

  it('shows the adaptive review empty hint in the hero card only while no review run is offered', () => {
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
      answered: 0,
      correctLatest: 0,
      wrongLatest: 0,
      accuracy: 0,
      pct: 0,
    }
    const props = {
      currentSubject: subject,
      subjectOverview: overview,
      adaptiveReviewCount: 0,
      adaptiveReviewHint: '今日温故暂无任务：先完成一组练习，薄弱和到期考点会在这里安排复习',
      practiceMode: 'study' as const,
      shuffleQuestions: false,
      shuffleOptions: false,
      onChangePracticeMode: vi.fn(),
      onToggleShuffleQuestions: vi.fn(),
      onToggleShuffleOptions: vi.fn(),
      onOpenWrongBank: vi.fn(),
      onOpenCatalog: vi.fn(),
      onStartMockExam: vi.fn(),
      onResumeRun: vi.fn(),
      onAbandonRun: vi.fn(),
    }
    renderComponent(h(LearningHeroCard, props), dom.container)
    expect(dom.container.querySelector('.heroAdaptiveHint')?.textContent).toContain('先完成一组练习')

    renderComponent(h(LearningHeroCard, { ...props, onStartAdaptiveReview: vi.fn() }), dom.container)
    expect(dom.container.querySelector('.heroAdaptiveHint')).toBeNull()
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

describe('Wave 2 UI, offline fallback, and portal a11y components', () => {
  async function withMiniDom<T>(
    run: (ctx: Awaited<ReturnType<typeof loadMiniDomHelpers>>) => Promise<T> | T,
  ): Promise<T> {
    const ctx = await loadMiniDomHelpers()
    const dom = ctx.installMiniDom()
    try {
      return await run({ ...ctx, dom })
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      dom.teardown()
    }
  }

  async function loadMiniDomHelpers() {
    const mini = await import('./helpers/miniDom')
    return {
      ...mini,
      dom: null as unknown as ReturnType<typeof mini.installMiniDom>,
    }
  }

  it('shows refresh-only guidance when ErrorBoundary catches a dynamic chunk load error', async () => {
    await withMiniDom(async ({ dom }) => {
      const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {})
      function ChunkFail(): null {
        throw new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/Settings.js')
      }
      const reloadPage = vi.fn()
      const exportSnapshot = vi.fn(async () => '{}')
      const resetStorage = vi.fn(async () => {})

      renderComponent(
        h(ErrorBoundary, {
          exportSnapshot,
          downloadFile: vi.fn(),
          resetStorage,
          reloadPage,
          children: h(ChunkFail, null),
        }),
        dom.container,
      )

      expect(dom.container.textContent).toContain('刷新')
      const refreshBtn = dom.container.querySelectorAll('button').find((b) => /刷新/.test(b.textContent))
      expect(refreshBtn).toBeDefined()
      refreshBtn?.click()
      expect(reloadPage).toHaveBeenCalledTimes(1)
      expect(resetStorage).not.toHaveBeenCalled()
      expect(spyErr).toHaveBeenCalled()
    })
  })

  it('renders SwStatusBadge without .connected when dataDeferred is true and exposes 一键准备全量离线 in MediaCacheControls', async () => {
    await withMiniDom(async ({ dom }) => {
      const { SwStatusBadge, MediaCacheControls } = await import('../components/settings/SwMediaCacheSection')
      const { resetSwStatusForTests } = await import('../lib/swRegister')
      resetSwStatusForTests()

      renderComponent(h(SwStatusBadge, { swStatus: { state: 'registered', dataDeferred: true } }), dom.container)
      const deferredBadge = dom.container.querySelector('.statusPill')
      expect(deferredBadge).not.toBeNull()
      expect(deferredBadge?.classList.contains('connected')).toBe(false)

      renderComponent(h(SwStatusBadge, { swStatus: { state: 'registered' } }), dom.container)
      const readyBadge = dom.container.querySelector('.statusPill')
      expect(readyBadge?.classList.contains('connected')).toBe(true)

      const onNotify = vi.fn()
      renderComponent(
        h(MediaCacheControls, {
          offlineReady: true,
          dataDeferred: true,
          isOnline: true,
          onNotify,
        }),
        dom.container,
      )
      const fullPrepBtn = dom.container
        .querySelectorAll('button')
        .find((b) => b.textContent.includes('一键准备全量离线'))
      expect(fullPrepBtn).toBeDefined()
    })
  })

  it('detects non-standalone iOS Safari accurately via isNonStandaloneIosSafari()', async () => {
    await withMiniDom(async () => {
      const { isNonStandaloneIosSafari } = await import('../components/settings/LocalBackupCacheCard')

      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        standalone: false,
      })
      vi.stubGlobal('window', {
        matchMedia: vi.fn(() => ({ matches: false })),
      })
      expect(isNonStandaloneIosSafari()).toBe(true)

      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
        platform: 'iPhone',
        maxTouchPoints: 5,
        standalone: true,
      })
      expect(isNonStandaloneIosSafari()).toBe(false)

      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      })
      expect(isNonStandaloneIosSafari()).toBe(false)
    })
  })

  it('renders OfflineSafeImage error fallback on load error and remounts with preserved URL on retry', async () => {
    await withMiniDom(async ({ dom, flushMicrotasks }) => {
      const { OfflineSafeImage } = await import('../components/OfflineSafeImage')
      const onZoom = vi.fn()

      renderComponent(
        h(OfflineSafeImage, {
          src: './data/images/fire_case/2022-C4.webp',
          alt: '消防水泵房示意图',
          buttonClassName: 'caseImgBtn',
          imgClassName: 'caseImg',
          onZoom,
        }),
        dom.container,
      )

      const img = dom.container.querySelector('img')
      expect(img).not.toBeNull()
      expect(img?.getAttribute('src')).toBe('./data/images/fire_case/2022-C4.webp')

      img?.dispatchEvent(new MiniEvent('error'))
      await flushMicrotasks()
      const fallback = dom.container.querySelector('.offlineImageFallback')
      expect(fallback).not.toBeNull()
      const retryBtn = fallback?.querySelector('button')
      expect(retryBtn?.textContent).toContain('重试加载')

      retryBtn?.click()
      await flushMicrotasks()
      expect(dom.container.querySelector('.offlineImageFallback')).toBeNull()
      const remountedImg = dom.container.querySelector('img')
      expect(remountedImg?.getAttribute('src')).toBe('./data/images/fire_case/2022-C4.webp')
    })
  })

  it('hides question notice detail spoilers before reveal in PracticeView and shows .noticePanel in ResultExplanationPanel', async () => {
    await withMiniDom(async ({ dom, flushMicrotasks }) => {
      const { PracticeView } = await import('../components/PracticeView')
      const { ResultExplanationPanel } = await import('../components/practice/ResultExplanationPanel')
      const { createEmptyProgress } = await import('../lib/merge')
      const { DEFAULT_LOCAL_SETTINGS } = await import('../lib/storage')

      const noticeQ = {
        id: 7001,
        canonicalId: 7001,
        sourceKey: 'fire_technical:2026:7001',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年真题 第1题',
        type: 'single_choice' as const,
        stem: '关于防火隔墙耐火极限的说法，正确的是（ ）。',
        options: [
          { id: 'A', text: '1.00h' },
          { id: 'B', text: '2.00h' },
        ],
        correctOptionIds: ['B'],
        explanation: '规范要求为 2.00h。',
        kpIds: [],
        notice: {
          level: 'verification_pending' as const,
          label: '规范更新提示',
          detail: '旧规范限值已废止',
        },
      }
      const pack = {
        schemaVersion: 1 as const,
        exportedAt: '2026-12-01',
        baseline: 'test',
        subject: {
          code: 'fire_technical',
          name: '消防安全技术实务',
          shortName: '技术实务',
          exam: '一级注册消防工程师',
        },
        years: ['2026'],
        knowledgePoints: [],
        questions: [noticeQ],
      }
      const activeRun = {
        id: 'notice-run',
        subjectCode: 'fire_technical',
        title: '规范提示测试',
        subtitle: '共 1 题',
        scopeKind: 'annual' as const,
        mode: 'study' as const,
        questionIds: [7001],
        currentIndex: 0,
        drafts: {},
        createdAt: 1000,
        updatedAt: 1000,
      }
      const progress = {
        ...createEmptyProgress(),
        activeRuns: { [activeRun.id]: activeRun },
      }

      renderComponent(
        h(PracticeView, {
          pack,
          packsRef: { current: { fire_technical: pack } },
          progressRef: { current: progress },
          settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
          activeRun,
          progress,
          stats: new Map(),
          theme: 'light',
          commitProgress: vi.fn(),
          setCurrentSubjectCode: vi.fn(),
          onNavigateToPractice: vi.fn(),
          onToggleTheme: vi.fn(),
          onExit: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushMicrotasks()

      expect(dom.container.textContent).toContain('规范更新提示（核对后看详情）')
      expect(dom.container.textContent).not.toContain('旧规范限值已废止')
      expect(dom.container.querySelector('.noticePanel')).toBeNull()

      renderComponent(
        h(ResultExplanationPanel, {
          pack,
          stats: new Map(),
          currentQuestion: noticeQ,
          isSettled: false,
          shuffleOptions: false,
          displayedOptions: noticeQ.options.map((o, idx) => ({
            option: o,
            displayLetter: String.fromCharCode(65 + idx),
            originalId: o.id,
          })),
          effectiveCorrectOptionIds: ['B'],
          currentSelected: ['B'],
          currentScore: { outcome: 'correct', earnedScore: 1, maxScore: 1, label: '答对（1/1分）' },
          linkedKps: [],
          autoAdvancePending: false,
          onCancelAutoAdvance: vi.fn(),
        }),
        dom.container,
      )

      const noticePanel = dom.container.querySelector('.noticePanel')
      expect(noticePanel).not.toBeNull()
      expect(noticePanel?.textContent).toContain('旧规范限值已废止')
    })
  })

  it('sets and restores inert/aria-hidden on #app when useFocusTrap traps a portal outside #app', async () => {
    await withMiniDom(async ({ dom, renderHook }) => {
      const { useFocusTrap } = await import('../hooks/useFocusTrap')
      const appRoot = dom.document.createElement('div')
      appRoot.id = 'app'
      const trigger = dom.document.createElement('button')
      appRoot.appendChild(trigger)
      dom.document.body.appendChild(appRoot)

      const dialogEl = dom.document.createElement('div')
      const closeBtn = dom.document.createElement('button')
      dialogEl.appendChild(closeBtn)
      dom.document.body.appendChild(dialogEl)

      const { unmount } = renderHook(
        () =>
          useFocusTrap({
            active: true,
            containerRef: { current: dialogEl as unknown as HTMLElement },
            triggerEl: trigger as unknown as HTMLElement,
            onEscape: vi.fn(),
          }),
        undefined,
        dom,
      )
      dom.flushRaf()

      expect(appRoot.getAttribute('aria-hidden')).toBe('true')
      expect(appRoot.hasAttribute('inert')).toBe(true)

      unmount()
      expect(appRoot.getAttribute('aria-hidden')).toBeNull()
      expect(appRoot.hasAttribute('inert')).toBe(false)
    })
  })
})
