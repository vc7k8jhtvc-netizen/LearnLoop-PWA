import { h } from 'preact'
import { useRef, useState } from 'preact/hooks'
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
import { MockExamDialog } from '../components/home/MockExamDialog'
import { MistakeAnnotationPanel } from '../components/practice/MistakeAnnotationPanel'
import { getSyncVisualMeta } from '../lib/autoSync'
import { buildHistorySummary } from '../lib/historyDiagnostics'
import { createEmptyProgress } from '../lib/progressSanitize'
import type { ManifestSubject, SubjectPack, SyncableProgress } from '../types'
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

  it('keeps the mock exam dialog mounted until asynchronous run creation completes', async () => {
    const trigger = dom.document.createElement('button')
    dom.document.body.appendChild(trigger)
    let resolveStart!: () => void
    const onStartMockExam = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve
        }),
    )
    const onClose = vi.fn()
    renderComponent(
      h(MockExamDialog, {
        triggerEl: trigger as unknown as HTMLButtonElement,
        onClose,
        onStartMockExam,
      }),
      dom.container,
    )
    dom.flushRaf()
    const startButton = Array.from(dom.document.querySelectorAll('[role="dialog"] button')).find((button) =>
      button.textContent.includes('开始仿真模考'),
    )
    startButton?.click()
    expect(onStartMockExam).toHaveBeenCalledWith('balanced')
    expect(onClose).not.toHaveBeenCalled()
    expect(dom.document.querySelector('[role="dialog"]')?.textContent).toContain('正在组卷')
    resolveStart()
    await flushMicrotasks()
    expect(onClose).toHaveBeenCalledTimes(1)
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

describe('UI/UX remediation fixes', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    dom.window.scrollTo = vi.fn()
    dom.window.getComputedStyle = ((el: MiniElement) => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      overflowX: el.style.overflowX || 'visible',
      overflowY: el.style.overflowY || 'visible',
    })) as unknown as typeof window.getComputedStyle
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.teardown()
  })

  async function makePack() {
    const { makeSampleSubjectPack } = await import('./helpers/testPackFixture')
    return makeSampleSubjectPack()
  }

  function prepareReadingPane(pane: MiniElement) {
    pane.style.overflowY = 'auto'
    ;(pane as unknown as { scrollTo: ReturnType<typeof vi.fn> }).scrollTo = vi.fn()
    pane.getBoundingClientRect = () => ({
      x: 0,
      y: 100,
      left: 0,
      top: 100,
      right: 400,
      bottom: 900,
      width: 400,
      height: 800,
      toJSON: () => ({}),
    })
  }

  function mockCardRect(card: MiniElement, top: number) {
    card.getBoundingClientRect = () => ({
      x: 0,
      y: top,
      left: 0,
      top,
      right: 400,
      bottom: top + 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    })
  }

  async function mountPracticeHarness(
    pack: SubjectPack,
    initialProgress: SyncableProgress,
    runId: string,
    extra: Record<string, unknown> = {},
  ) {
    const { PracticeView } = await import('../components/PracticeView')
    function Harness() {
      const [progress, setProgress] = useState(initialProgress)
      const progressRef = useRef(initialProgress)
      progressRef.current = progress
      const commitProgress = (updater: (prev: SyncableProgress) => SyncableProgress, opts?: unknown) => {
        const next = updater(progressRef.current)
        if (next && next !== progressRef.current) {
          progressRef.current = next
          setProgress(next)
        }
        void opts
      }
      const activeRun = progress.activeRuns[runId]
      const settledRun = progress.settledRuns[runId]
      return h(PracticeView, {
        pack,
        packsRef: { current: { [pack.subject.code]: pack } },
        progressRef,
        settingsRef: {
          current: {
            defaultMode: 'study',
            shuffleQuestions: false,
            shuffleOptions: false,
            disableCharacterShortcuts: false,
          },
        } as never,
        activeRun,
        settledRun,
        progress,
        stats: new Map(),
        theme: 'light',
        commitProgress,
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        onToggleTheme: vi.fn(),
        onExit: vi.fn(),
        onNotify: vi.fn(),
        ...extra,
      })
    }
    renderComponent(
      h(Harness, { key: `${runId}:${Object.keys(initialProgress.settledRuns).join(',')}` }),
      dom.container,
    )
    await flushMicrotasks()
  }

  it('announces result verdict in a polite status live region and keeps explanations outside it', async () => {
    const { ResultExplanationPanel } = await import('../components/practice/ResultExplanationPanel')
    const pack = await makePack()
    const question = pack.questions[0]
    renderComponent(
      h(ResultExplanationPanel, {
        pack,
        stats: new Map(),
        currentQuestion: question,
        isSettled: false,
        shuffleOptions: false,
        displayedOptions: question.options.map((option, index) => ({
          option,
          originalId: option.id,
          displayLetter: String.fromCharCode(65 + index),
        })),
        effectiveCorrectOptionIds: ['A'],
        currentSelected: ['A'],
        currentScore: { outcome: 'correct', earnedScore: 1, maxScore: 1, label: '答对（1/1分）' },
        linkedKps: [],
        autoAdvancePending: false,
        onCancelAutoAdvance: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    const verdict = dom.container.querySelector('.resultVerdict')!
    expect(verdict.getAttribute('role')).toBe('status')
    expect(verdict.getAttribute('aria-live')).toBe('polite')
    expect(verdict.getAttribute('aria-atomic')).toBe('true')
    expect(verdict.getAttribute('tabindex')).toBe('-1')
    expect(verdict.textContent).toContain('答对')
    expect(verdict.textContent).toContain('参考答案')
    expect(verdict.textContent).toContain('A')
    expect(verdict.querySelector('.explanationBody')).toBeNull()
    expect(dom.container.querySelector('.explanationBody')?.closest('[role="status"]')).toBeNull()
  })

  it('hides rubric internal IDs, exposes numbered aria labels, and gates AI grading when no subjective answer exists', async () => {
    const { SubjectiveRubricPanel } = await import('../components/practice/SubjectiveRubricPanel')
    const pack = await makePack()
    const question = pack.questions[2]
    const baseProps = {
      question,
      rubricScores: {},
      gradingStatus: 'pending' as const,
      onUpdateGrade: vi.fn(),
      onOpenAiImport: vi.fn(),
      hasAnsweredSubjective: false,
    }
    renderComponent(h(SubjectiveRubricPanel, baseProps), dom.container)
    await flushMicrotasks()
    expect(Array.from(dom.container.querySelectorAll('.rubricItemId')).map((el) => el.textContent)).toEqual([
      '要点 1',
      '要点 2',
    ])
    const segments = dom.container.querySelectorAll('.rubricHitSegment')
    expect(segments[0].getAttribute('aria-label')).toBe('要点 1 评分（2分）')
    expect(segments[1].getAttribute('aria-label')).toBe('要点 2 评分（2分）')
    expect(dom.container.textContent).not.toContain('r1')
    expect(dom.container.textContent).not.toContain('r2')
    expect(dom.container.textContent).toContain('先作答主观题后再使用 AI 批改')
    expect(dom.container.textContent).not.toContain('AI 自动批改')
    expect(dom.container.textContent).not.toContain('AI 评分 JSON 回填')

    renderComponent(h(SubjectiveRubricPanel, { ...baseProps, hasAnsweredSubjective: true }), dom.container)
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('AI 自动批改')
    expect(dom.container.textContent).toContain('AI 评分 JSON 回填')
    expect(dom.container.textContent).not.toContain('先作答主观题后再使用 AI 批改')
  })

  it('hides settled AI grading actions and shows a hint when no subjective answer is filled', async () => {
    const { SettledOverviewCard } = await import('../components/practice/SettledOverviewCard')
    const pack = await makePack()
    const question = pack.questions[2]
    const settledRun = {
      id: 'settled-ai',
      subjectCode: pack.subject.code,
      title: '主观题批改',
      subtitle: '1 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [question.id],
      items: [
        {
          questionId: question.id,
          canonicalId: question.canonicalId,
          questionType: 'short_answer' as const,
          selected: [],
          correctOptionIds: [],
          textAnswer: '',
          outcome: 'skipped' as const,
          earnedScore: 0,
          maxScore: 4,
          gradingStatus: 'pending' as const,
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
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const baseProps = {
      settledRun,
      settledMixedCount: 0,
      wrongOrSkipCount: 1,
      flaggedCount: 0,
      pendingCount: 1,
      hasSubjectiveQuestions: true,
      onOpenAiImport: vi.fn(),
      onRetestWrongFromRun: vi.fn(),
    }
    renderComponent(h(SettledOverviewCard, { ...baseProps, hasAnsweredSubjective: false }), dom.container)
    expect(dom.container.textContent).toContain('先作答主观题后再使用 AI 批改')
    expect(dom.container.textContent).not.toContain('AI 自动批改')
    expect(dom.container.textContent).not.toContain('AI 评分 JSON 回填')

    renderComponent(h(SettledOverviewCard, { ...baseProps, hasAnsweredSubjective: true }), dom.container)
    expect(dom.container.textContent).toContain('AI 自动批改')
    expect(dom.container.textContent).toContain('AI 评分 JSON 回填')
  })

  it('focuses the practice heading and result verdict, restores summary edits to the target card, and updates blank-subjective copy', async () => {
    const pack = await makePack()
    const [q0, , q2] = pack.questions
    const runId = 'practice-focus-run'
    const activeRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '焦点测试练习',
      subtitle: '2 题',
      scopeKind: 'kp' as const,
      mode: 'study' as const,
      questionIds: [q0.id, q2.id],
      currentIndex: 0,
      drafts: {
        [q0.id]: {
          selected: ['A'],
          excluded: [],
          note: '',
          flagged: false,
          revealed: false,
          updatedAt: 1,
        },
      },
      createdAt: 1,
      updatedAt: 1,
    }
    const progress = { ...createEmptyProgress(), activeRuns: { [runId]: activeRun } }
    await mountPracticeHarness(pack, progress, runId)
    const heading = dom.container.querySelector('.practiceBarTitle h1')!
    expect(heading.getAttribute('tabindex')).toBe('-1')
    expect(dom.document.activeElement).toBe(heading)

    const pane = dom.container.querySelector('.readingPane') as MiniElement
    prepareReadingPane(pane)
    const checkBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('核对本题答案'),
    )!
    checkBtn.click()
    await flushMicrotasks()
    dom.flushRaf()
    expect(dom.document.activeElement?.className).toContain('resultVerdict')
    expect(dom.document.activeElement?.getAttribute('role')).toBe('status')

    const examRunId = 'practice-summary-run'
    const examRun = {
      id: examRunId,
      subjectCode: pack.subject.code,
      title: '交卷摘要测试',
      subtitle: '2 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [q0.id, q2.id],
      currentIndex: 0,
      drafts: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const examProgress = { ...createEmptyProgress(), activeRuns: { [examRunId]: examRun } }
    await mountPracticeHarness(pack, examProgress, examRunId)
    prepareReadingPane(dom.container.querySelector('.readingPane') as MiniElement)
    const submitBtn = Array.from(dom.container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '交卷',
    )!
    submitBtn.click()
    await flushMicrotasks()
    const intro = dom.document.body.querySelector('.summaryIntro')!
    expect(intro.textContent).toContain('客观题留空按跳过计分；主观题留空可在交卷后对照评分要点自评（计入待自评）')
    const items = dom.document.body.querySelectorAll('.summaryItem')
    expect(items.length).toBe(2)
    ;(items[1] as unknown as { click: () => void }).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await flushMicrotasks()
    dom.flushRaf()
    expect(dom.container.querySelector('.questionCard')?.getAttribute('aria-label')).toBe('第 2 题')
    expect(dom.document.activeElement?.className).toContain('questionCard')
  })

  it('gates settled AI grading actions when every subjective answer is blank', async () => {
    const pack = await makePack()
    const question = pack.questions[2]
    const makeSettled = (textAnswer: string) => {
      const runId = textAnswer ? 'settled-ai-answered' : 'settled-ai-blank'
      return {
        runId,
        progress: {
          ...createEmptyProgress(),
          settledRuns: {
            [runId]: {
              id: runId,
              subjectCode: pack.subject.code,
              title: 'AI 批改入口测试',
              subtitle: '1 题',
              scopeKind: 'kp' as const,
              mode: 'exam' as const,
              questionIds: [question.id],
              items: [
                {
                  questionId: question.id,
                  canonicalId: question.canonicalId,
                  questionType: 'short_answer' as const,
                  selected: [],
                  correctOptionIds: [],
                  textAnswer,
                  outcome: 'skipped' as const,
                  earnedScore: 0,
                  maxScore: 4,
                  gradingStatus: 'pending' as const,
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
              startedAt: 1,
              settledAt: 2,
              updatedAt: 2,
            },
          },
        },
      }
    }
    const blank = makeSettled('')
    await mountPracticeHarness(pack, blank.progress, blank.runId)
    expect(dom.container.textContent).toContain('先作答主观题后再使用 AI 批改')
    expect(dom.container.textContent).not.toContain('AI 自动批改')
    expect(dom.container.textContent).not.toContain('AI 评分 JSON 回填')

    const answered = makeSettled('我的作答')
    await mountPracticeHarness(pack, answered.progress, answered.runId)
    expect(dom.container.textContent).toContain('AI 自动批改')
    expect(dom.container.textContent).toContain('AI 评分 JSON 回填')
  })

  it('restores settled question index, collapsed overview, and scroll snapshot when returning from settings', async () => {
    const pack = await makePack()
    const [q0, q1] = pack.questions
    const runId = 'restore-snapshot-run'
    const settledRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '成绩恢复测试',
      subtitle: '2 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [q0.id, q1.id],
      items: [q0, q1].map((q) => ({
        questionId: q.id,
        canonicalId: q.canonicalId,
        questionType: q.type,
        selected: q.correctOptionIds,
        correctOptionIds: q.correctOptionIds,
        outcome: 'correct' as const,
        earnedScore: 1,
        maxScore: 1,
        textAnswer: '',
        note: '',
        noteUpdatedAt: 0,
      })),
      totalScore: 2,
      maxScore: 2,
      correctCount: 2,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const progress = { ...createEmptyProgress(), settledRuns: { [runId]: settledRun } }
    const consume = vi.fn()
    const scrollTo = vi.fn()
    dom.window.scrollTo = scrollTo
    await mountPracticeHarness(pack, progress, runId, {
      restoreSnapshot: {
        settledIdx: 1,
        settledOverviewCollapsed: true,
        readingPaneScrollTop: 240,
        windowScrollY: 120,
      },
      onConsumeRestoreSnapshot: consume,
    })
    expect(dom.container.querySelector('.settledOverview')?.className).toContain('mobileCollapsed')
    expect(dom.container.querySelector('.questionCard')?.getAttribute('aria-label')).toBe('第 2 题')
    const restoredPane = dom.container.querySelector('.readingPane') as MiniElement & { scrollTop?: number }
    dom.flushRaf()
    expect(scrollTo).toHaveBeenCalledWith({ top: 120, behavior: 'auto' })
    expect(restoredPane.scrollTop).toBe(240)
    expect(consume).toHaveBeenCalledTimes(1)
  })

  it('scrolls desktop settled question navigation to the question card and can locate the first pending item', async () => {
    const pack = await makePack()
    const [q0, q1] = pack.questions
    dom.window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('min-width: 960px'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })) as never
    const runId = 'desktop-settled-scroll'
    const settledRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '桌面复盘切题',
      subtitle: '2 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [q0.id, q1.id],
      items: [
        {
          questionId: q0.id,
          canonicalId: q0.canonicalId,
          questionType: q0.type,
          selected: ['A'],
          correctOptionIds: q0.correctOptionIds,
          outcome: 'correct' as const,
          earnedScore: 1,
          maxScore: 1,
          gradingStatus: 'pending' as const,
          textAnswer: '',
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: q1.id,
          canonicalId: q1.canonicalId,
          questionType: q1.type,
          selected: ['A', 'B'],
          correctOptionIds: q1.correctOptionIds,
          outcome: 'correct' as const,
          earnedScore: 2,
          maxScore: 2,
          textAnswer: '',
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 3,
      maxScore: 3,
      correctCount: 2,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      pendingCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const progress = { ...createEmptyProgress(), settledRuns: { [runId]: settledRun } }
    await mountPracticeHarness(pack, progress, runId)
    const pane = dom.container.querySelector('.readingPane') as MiniElement
    prepareReadingPane(pane)
    const scrollTo = (pane as unknown as { scrollTo: ReturnType<typeof vi.fn> }).scrollTo
    dom.flushRaf()
    expect(scrollTo).not.toHaveBeenCalled()

    const nextBtn = dom.container.querySelector('.desktopNextBtn') as unknown as { click: () => void }
    nextBtn.click()
    await flushMicrotasks()
    const newCard = dom.container.querySelector('.questionCard') as MiniElement
    mockCardRect(newCard, 260)
    dom.flushRaf()
    expect(scrollTo).toHaveBeenCalledWith({ top: 148, behavior: 'auto' })
  })

  it('locates the pending question when it is already the current question', async () => {
    const pack = await makePack()
    const [q0, q1] = pack.questions
    dom.window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('min-width: 960px'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })) as never
    const runId = 'desktop-pending-scroll'
    const settledRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '待评题定位',
      subtitle: '2 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [q0.id, q1.id],
      items: [
        {
          questionId: q0.id,
          canonicalId: q0.canonicalId,
          questionType: q0.type,
          selected: [],
          correctOptionIds: q0.correctOptionIds,
          outcome: 'skipped' as const,
          earnedScore: 0,
          maxScore: 1,
          gradingStatus: 'pending' as const,
          textAnswer: '',
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: q1.id,
          canonicalId: q1.canonicalId,
          questionType: q1.type,
          selected: ['A', 'B'],
          correctOptionIds: q1.correctOptionIds,
          outcome: 'correct' as const,
          earnedScore: 2,
          maxScore: 2,
          textAnswer: '',
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 2,
      maxScore: 3,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      pendingCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const progress = { ...createEmptyProgress(), settledRuns: { [runId]: settledRun } }
    await mountPracticeHarness(pack, progress, runId)
    const pane = dom.container.querySelector('.readingPane') as MiniElement
    prepareReadingPane(pane)
    mockCardRect(dom.container.querySelector('.questionCard') as MiniElement, 260)
    dom.flushRaf()
    const pendingBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('去自评待评题'),
    )!
    pendingBtn.click()
    dom.flushRaf()
    const scrollTo = (pane as unknown as { scrollTo: ReturnType<typeof vi.fn> }).scrollTo
    expect(scrollTo).toHaveBeenCalledWith({ top: 148, behavior: 'auto' })
  })

  it('keeps mobile hero compact on first screen while preserving key KP entry elements', async () => {
    const subject: ManifestSubject = {
      code: 'other_safety',
      name: '安全生产专业实务（其他安全）',
      shortName: '其他安全',
      exam: '中级注册安全工程师',
      file: 'data/other_safety.json',
      sha: 'abc123def456',
      questionCount: 304,
      eligibleCount: 304,
      kpCount: 100,
      years: ['2026'],
    }
    const baseProps = {
      currentSubject: subject,
      subjectOverview: { total: 304, answered: 0, correctLatest: 0, wrongLatest: 0, accuracy: 0, pct: 0 },
      adaptiveReviewCount: 0,
      adaptiveReviewHint: '今日温故暂无任务：先完成一组练习',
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
    renderComponent(h(LearningHeroCard, { ...baseProps, compactMobile: true }), dom.container)
    expect(dom.container.querySelector('.heroFocusHeadline')).not.toBeNull()
    expect(dom.container.querySelector('.heroOverviewToggle')).not.toBeNull()
    expect(dom.container.querySelector('.heroAdaptiveHint')).toBeNull()
    expect(dom.container.querySelector('.heroFocusEyebrow')).toBeNull()
    expect(dom.container.querySelector('.heroFocusSub')).toBeNull()
    expect(dom.container.querySelector('.heroPrefsTrigger')).not.toBeNull()

    renderComponent(h(LearningHeroCard, baseProps), dom.container)
    expect(dom.container.querySelector('.heroAdaptiveHint')).not.toBeNull()
    expect(dom.container.querySelector('.heroPrefsTrigger')).not.toBeNull()
  })

  it('restores selected KPs when the homepage KP tab remounts and drops stale IDs', async () => {
    const pack = await makePack()
    const { KnowledgePointsTab, sanitizeSelectedKpIds } = await import('../components/home/KnowledgePointsTab')
    const { clearHomeTabStateCacheForTests, getKpTabState, setKpTabState } =
      await import('../components/home/homeTabStateCache')
    clearHomeTabStateCacheForTests()
    const eligible = pack.questions.filter((q) => !q.isolated)
    expect(sanitizeSelectedKpIds([10, 11, 10, 999], pack, eligible)).toEqual([10, 11])
    setKpTabState(pack.subject.code, {
      search: '',
      group: '全部',
      filter: 'all',
      sort: 'order',
      openChapterKeys: undefined,
      filteredVisibleCount: 20,
      selectedKpIds: [10, 999],
    })
    const onSelectionCountChange = vi.fn()
    const tabProps = {
      pack,
      eligibleQuestions: eligible,
      stats: new Map(),
      adaptiveStats: new Map(),
      onSelectionCountChange,
      onStartRun: vi.fn(),
      onNotify: vi.fn(),
    }
    renderComponent(h(KnowledgePointsTab, tabProps), dom.container)
    await flushMicrotasks()
    const bar = dom.container.querySelector('.stickySelectionBar')!
    expect(bar).not.toBeNull()
    expect(bar.getAttribute('role')).toBe('region')
    expect(bar.textContent).toContain('已选 1 个考点')
    expect(bar.querySelector('.stickySelectionInfo')?.getAttribute('aria-live')).toBe('polite')
    expect(onSelectionCountChange).toHaveBeenLastCalledWith(1)

    renderComponent(null, dom.container)
    renderComponent(h(KnowledgePointsTab, tabProps), dom.container)
    await flushMicrotasks()
    expect(dom.container.querySelector('.stickySelectionBar')?.textContent).toContain('已选 1 个考点')
    expect(getKpTabState(pack.subject.code)?.selectedKpIds).toEqual([10])
    clearHomeTabStateCacheForTests()
  })

  it('hides hot search chips once a query is entered and shows subject-specific lecture guidance', async () => {
    const { SearchControlsPanel } = await import('../components/home/search/SearchControlsPanel')
    const { LectureSearchResults, getLectureSearchEmptyCopy } =
      await import('../components/home/search/LectureSearchResults')
    const { getTableDrillCopy } = await import('../components/TableDrillDrawer')
    const { getMistakeNotePlaceholder } = await import('../components/practice/MistakeAnnotationPanel')

    const baseProps = {
      subjectCode: 'other_safety',
      subjectShortName: '其他安全',
      searchTarget: 'lectures' as const,
      searchScope: 'all' as const,
      lectureScope: 'all' as const,
      searchType: 'all' as const,
      searchYear: 'all',
      crossSubject: false,
      canSearchLectures: true,
      canCrossSearch: false,
      hasLoadedTargetLectures: true,
      searchTokens: [],
      isQueryPending: false,
      availableYears: ['2026'],
      searchMatches: [],
      lectureMatchesCount: 0,
      matchesBySubject: [],
      isMultiSubjectResult: false,
      onQueryInput: vi.fn(),
      onClearQuery: vi.fn(),
      onSelectHotKeyword: vi.fn(),
      onChangeTarget: vi.fn(),
      onChangeCrossSubject: vi.fn(),
      onChangeSearchScope: vi.fn(),
      onChangeSearchType: vi.fn(),
      onChangeSearchYear: vi.fn(),
      onChangeLectureScope: vi.fn(),
      onStartSearchPractice: vi.fn(),
    }
    renderComponent(h(SearchControlsPanel, { ...baseProps, searchQuery: '' }), dom.container)
    expect(dom.container.querySelector('.searchHotChips')).not.toBeNull()
    expect(dom.container.querySelector('.searchInput')?.getAttribute('placeholder')).toContain('有限空间')

    renderComponent(h(SearchControlsPanel, { ...baseProps, searchQuery: '有限空间' }), dom.container)
    expect(dom.container.querySelector('.searchHotChips')).toBeNull()
    expect(dom.container.textContent).not.toContain('高频考点')

    const otherCopy = getLectureSearchEmptyCopy('other_safety', 79, 21)
    expect(otherCopy).toContain('79 讲')
    expect(otherCopy).toContain('21 张规范表格')
    expect(otherCopy).toContain('有限空间')
    expect(otherCopy).toContain('粉尘防爆')
    expect(otherCopy).toContain('动火作业')
    expect(otherCopy).toContain('特种设备')
    expect(otherCopy).not.toContain('348')
    expect(otherCopy).not.toContain('901')
    expect(otherCopy).not.toContain('防火间距')
    expect(getLectureSearchEmptyCopy('fire_technical')).toContain('防火间距 12')

    renderComponent(
      h(LectureSearchResults, {
        subjectCode: 'other_safety',
        lectureCount: 79,
        tableCount: 21,
        searchTokens: [],
        activeQuery: '',
        lectureScope: 'all',
        crossSubject: false,
        canCrossSearch: false,
        visibleLimit: 60,
        isLoadingTargetLectures: false,
        hasLoadedTargetLectures: true,
        targetLectureErrors: [],
        lectureMatches: [],
        lectureQuestionsBySubject: new Map(),
        onRetryLectures: vi.fn(),
        onShowMore: vi.fn(),
        onStartRun: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('79 讲')
    expect(dom.container.textContent).toContain('21 张规范表格')
    expect(dom.container.textContent).not.toContain('消防')

    const otherDrill = getTableDrillCopy('other_safety')
    expect(otherDrill.subtitle).not.toContain('消防')
    expect(otherDrill.searchPlaceholder).toContain('有限空间')
    expect(otherDrill.searchPlaceholder).toContain('粉尘防爆')
    expect(otherDrill.searchPlaceholder).toContain('动火作业')
    expect(otherDrill.searchPlaceholder).toContain('特种设备')
    expect(getTableDrillCopy('fire_technical').subtitle).toContain('消防规范数值')
    expect(getTableDrillCopy('fire_technical').searchPlaceholder).toContain('防火间距')

    expect(getMistakeNotePlaceholder('other_safety')).not.toContain('防火分区')
    expect(getMistakeNotePlaceholder('other_safety')).toContain('有限空间')
    expect(getMistakeNotePlaceholder('fire_technical')).toContain('防火分区和防火分隔')
    renderComponent(
      h(MistakeAnnotationPanel, {
        idSuffix: 'other-safety',
        subjectCode: 'other_safety',
        onSave: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.querySelector('textarea')?.getAttribute('placeholder')).toContain('有限空间')
  })

  it('renders type breakdown only for question types that actually have items and reports the pending question', async () => {
    const { TypeBreakdownCard } = await import('../components/history/TypeBreakdownCard')
    const base = {
      singleTotal: 0,
      singleCorrect: 0,
      singlePct: 0,
      multiTotal: 0,
      multiCorrect: 0,
      multiOmission: 0,
      multiWrongOrSkipped: 0,
      multiCorrectPct: 0,
      multiOmissionPct: 0,
      multiWrongPct: 0,
      indefiniteTotal: 0,
      indefiniteCorrect: 0,
      indefiniteOmission: 0,
      indefiniteWrongOrSkipped: 0,
      indefiniteCorrectPct: 0,
      indefiniteOmissionPct: 0,
      indefiniteWrongPct: 0,
      subjectiveTotal: 0,
      subjectivePending: 0,
      subjectiveEarnedScore: 0,
      subjectiveMaxScore: 0,
      subjectiveScorePct: 0,
      subjectiveFullCount: 0,
      subjectivePartialCount: 0,
      subjectiveZeroCount: 0,
    }
    const props = { timedRunCount: 0, avgElapsedMs: null, avgSecPerQuestion: null }
    renderComponent(
      h(TypeBreakdownCard, {
        ...props,
        typeBreakdown: {
          ...base,
          multiTotal: 5,
          multiCorrect: 3,
          multiOmission: 1,
          multiWrongOrSkipped: 1,
          multiCorrectPct: 60,
          multiOmissionPct: 20,
          multiWrongPct: 20,
        },
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('多选题（共 5 题）')
    expect(dom.container.textContent).not.toContain('单选题')
    const ariaLabels = dom.container.querySelectorAll('[aria-label]').map((el) => el.getAttribute('aria-label') ?? '')
    expect(ariaLabels.length).toBeGreaterThan(0)
    expect(ariaLabels.some((label) => label.startsWith('单选题'))).toBe(false)

    renderComponent(
      h(TypeBreakdownCard, {
        ...props,
        typeBreakdown: { ...base, singleTotal: 4, singleCorrect: 2, singlePct: 50 },
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('单选题（共 4 题）')
    expect(dom.container.textContent).not.toContain('多选题')

    renderComponent(h(TypeBreakdownCard, { ...props, typeBreakdown: base }), dom.container)
    expect(dom.container.textContent).toContain('暂无题型答题明细')
  })

  it('exposes the settled desktop scroll decision helper for overview-first entry and navigation', async () => {
    const { shouldScrollSettledQuestionIntoView } = await import('../components/practice/usePracticeOverlays')
    expect(
      shouldScrollSettledQuestionIntoView({
        isDesktop: true,
        questionChanged: false,
        settledOverviewCollapsed: false,
      }),
    ).toBe(false)
    expect(
      shouldScrollSettledQuestionIntoView({
        isDesktop: true,
        questionChanged: true,
        settledOverviewCollapsed: false,
      }),
    ).toBe(true)
    expect(
      shouldScrollSettledQuestionIntoView({
        isDesktop: false,
        questionChanged: false,
        settledOverviewCollapsed: true,
      }),
    ).toBe(true)
    expect(
      shouldScrollSettledQuestionIntoView({
        isDesktop: false,
        questionChanged: false,
        settledOverviewCollapsed: false,
      }),
    ).toBe(false)
  })
})
