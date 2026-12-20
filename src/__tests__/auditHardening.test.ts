import { h } from 'preact'
import { useRef } from 'preact/hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { ExplanationText } from '../components/ExplanationText'
import { QuestionOptionList } from '../components/practice/QuestionOptionList'
import { useExitTransition } from '../hooks/useExitTransition'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { usePracticeSessionActions } from '../hooks/progress/usePracticeSessionActions'
import { copyTextToClipboard } from '../lib/clipboard'
import { GITHUB_API_BASE, fetchWithTimeout } from '../lib/githubSync/transport'
import { createEmptyProgress } from '../lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  loadSettings,
  loadSyncCredentials,
  resetStorageStateForTests,
  saveSettings,
  saveSettingsWithCredentials,
} from '../lib/storage'
import type { LocalSettings, SettledRun, SubjectPack } from '../types'
import {
  type MiniDomHandle,
  MiniEvent,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'

describe('copyTextToClipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    await expect(copyTextToClipboard('hello learnloop')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello learnloop')
  })

  it('falls back to textarea + execCommand when Clipboard API fails', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('NotAllowedError')
        }),
      },
    })
    const removed = vi.fn()
    const fakeTextarea = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: removed,
    }
    const execCommand = vi.fn(() => true)
    vi.stubGlobal('document', {
      createElement: vi.fn(() => fakeTextarea),
      body: { appendChild: vi.fn() },
      execCommand,
    })

    await expect(copyTextToClipboard('fallback text')).resolves.toBe(true)
    expect(fakeTextarea.value).toBe('fallback text')
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(removed).toHaveBeenCalledOnce()
  })

  it('returns false when both Clipboard API and fallback fail', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', {
      createElement: vi.fn(() => {
        throw new Error('DOM unavailable')
      }),
    })

    await expect(copyTextToClipboard('fail')).resolves.toBe(false)
  })
})

describe('fetchWithTimeout security defaults', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults to credentials: omit and referrerPolicy: no-referrer', async () => {
    const captured: RequestInit[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init) captured.push(init)
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )

    const res = await fetchWithTimeout(`${GITHUB_API_BASE}/repos/u/r/contents/progress.json`, {
      method: 'GET',
    })
    expect(res.ok).toBe(true)
    expect(captured[0]?.credentials).toBe('omit')
    expect(captured[0]?.referrerPolicy).toBe('no-referrer')
  })
})

describe('saveSettingsWithCredentials write-queue serialization', () => {
  afterEach(() => {
    resetStorageStateForTests()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('serializes behind queued saveSettings writes without interleaving', async () => {
    const store = new Map<string, unknown>()
    const localMap = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        localMap.set(k, v)
      },
      removeItem: (k: string) => {
        localMap.delete(k)
      },
    })

    const firstPutGate: { release: (() => void) | null } = { release: null }
    let putIndex = 0
    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: () => {
        const tx = {
          oncomplete: null as null | (() => void),
          onerror: null as null | (() => void),
          onabort: null as null | (() => void),
          error: null as Error | null,
          objectStore: () => ({
            get: (key: string) => {
              const req = {
                result: store.get(key),
                error: null,
                onsuccess: null as null | (() => void),
                onerror: null as null | (() => void),
              }
              queueMicrotask(() => req.onsuccess?.())
              return req
            },
            put: (value: unknown, key: string) => {
              const current = ++putIndex
              const req = {
                result: key,
                error: null,
                onsuccess: null as null | (() => void),
                onerror: null as null | (() => void),
              }
              const finish = () => {
                store.set(key, value)
                req.onsuccess?.()
                tx.oncomplete?.()
              }
              if (current === 1) {
                firstPutGate.release = finish
              } else {
                queueMicrotask(finish)
              }
              return req
            },
            delete: (key: string) => {
              const req = {
                result: undefined,
                error: null,
                onsuccess: null as null | (() => void),
                onerror: null as null | (() => void),
              }
              queueMicrotask(() => {
                store.delete(key)
                req.onsuccess?.()
                tx.oncomplete?.()
              })
              return req
            },
          }),
        }
        return tx
      },
      close: () => {},
    }
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = {
          result: fakeDb,
          error: null,
          onupgradeneeded: null as null | (() => void),
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
        }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
    })

    const firstSettings: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS, githubOwner: 'older-owner' }
    const bundleSettings: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS, githubOwner: 'newer-owner' }
    const p1 = saveSettings(firstSettings)
    const p2 = saveSettingsWithCredentials(bundleSettings, {
      githubToken: 'github_pat_serialized',
      syncPassphrase: 'Password#2026',
    })

    await new Promise((resolve) => setTimeout(resolve, 10))
    firstPutGate.release?.()
    await Promise.all([p1, p2])

    const finalSettings = await loadSettings()
    const finalCreds = await loadSyncCredentials()
    expect(finalSettings.githubOwner).toBe('newer-owner')
    expect(finalCreds.githubToken).toBe('github_pat_serialized')
  })
})

describe('usePracticeSessionActions handleRetestWrongFromRun', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    dom.teardown()
  })

  const basePack: SubjectPack = {
    schemaVersion: 1,
    exportedAt: '2026-12-19T00:00:00Z',
    baseline: '2026',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [],
    questions: [
      {
        id: 101,
        canonicalId: 101,
        sourceKey: 'fire_technical:2026:1',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026 第1题',
        type: 'single_choice',
        stem: '题1',
        options: [{ id: 'A', text: 'A' }],
        correctOptionIds: ['A'],
        explanation: '解析1',
        kpIds: [],
      },
      {
        id: 102,
        canonicalId: 102,
        sourceKey: 'fire_technical:2026:2',
        year: '2026',
        questionNo: 2,
        sourceLabel: '2026 第2题',
        type: 'single_choice',
        stem: '题2',
        options: [{ id: 'A', text: 'A' }],
        correctOptionIds: ['A'],
        explanation: '解析2',
        kpIds: [],
        isolated: true,
      },
    ],
  }

  function makeSettledItem(
    overrides: Partial<SettledRun['items'][number]> & Pick<SettledRun['items'][number], 'questionId' | 'outcome'>,
  ): SettledRun['items'][number] {
    return {
      canonicalId: overrides.questionId,
      selected: [],
      correctOptionIds: ['A'],
      earnedScore: 0,
      maxScore: 1,
      note: '',
      noteUpdatedAt: 0,
      ...overrides,
    }
  }

  function makeSettledRun(items: SettledRun['items']): SettledRun {
    return {
      id: 'run-1',
      subjectCode: 'fire_technical',
      title: '2026 年真题',
      subtitle: '技术实务',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: items.map((it) => it.questionId),
      items,
      totalScore: items.reduce((sum, it) => sum + it.earnedScore, 0),
      maxScore: items.reduce((sum, it) => sum + it.maxScore, 0),
      correctCount: items.filter((it) => it.outcome === 'correct').length,
      omissionCount: items.filter((it) => it.outcome === 'omission').length,
      wrongCount: items.filter((it) => it.outcome === 'wrong').length,
      skippedCount: items.filter((it) => it.outcome === 'skipped').length,
      startedAt: 1000,
      settledAt: 2000,
      updatedAt: 2000,
    }
  }

  it('covers all-correct, pending-subjective, missing-pack, isolated-only, and partial-retest branches', () => {
    const notifications: Array<{ msg: string; tone?: string }> = []
    const startedRuns: Array<{ subjectCode?: string; title?: string; questionIds: number[] }> = []
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }

    const { result, unmount } = renderHook(
      (pack: SubjectPack | undefined) =>
        usePracticeSessionActions({
          currentSubjectCode: 'fire_technical',
          packsRef: { current: pack ? { [pack.subject.code]: pack } : {} },
          progressRef,
          settingsRef,
          commitProgress: vi.fn(),
          setCurrentSubjectCode: vi.fn(),
          onNavigateToPractice: vi.fn(),
          notify: (msg, tone) => notifications.push({ msg, tone }),
          onStartRun: (opts) =>
            startedRuns.push({
              subjectCode: opts.subjectCode,
              title: opts.title,
              questionIds: opts.questionIds,
            }),
        }),
      basePack,
      dom,
    )

    try {
      result.current.handleRetestWrongFromRun(
        makeSettledRun([makeSettledItem({ questionId: 101, selected: ['A'], outcome: 'correct', earnedScore: 1 })]),
      )
      expect(notifications.at(-1)?.msg).toContain('本轮已全部答对')

      result.current.handleRetestWrongFromRun(
        makeSettledRun([
          makeSettledItem({ questionId: 101, outcome: 'skipped', gradingStatus: 'pending', maxScore: 4 }),
        ]),
      )
      expect(notifications.at(-1)?.msg).toContain('请先完成待评主观题自评')

      result.current.handleRetestWrongFromRun(
        makeSettledRun([makeSettledItem({ questionId: 102, selected: ['B'], outcome: 'wrong' })]),
      )
      expect(notifications.at(-1)?.msg).toContain('均已被隔离或从当前题库移除')

      result.current.handleRetestWrongFromRun(
        makeSettledRun([
          makeSettledItem({ questionId: 101, selected: ['B'], outcome: 'wrong' }),
          makeSettledItem({ questionId: 102, selected: ['B'], outcome: 'wrong' }),
          makeSettledItem({ questionId: 999, selected: ['B'], outcome: 'wrong' }),
        ]),
      )
      expect(notifications.at(-1)?.msg).toContain('将重练其余')
      expect(startedRuns).toHaveLength(1)
      expect(startedRuns[0]).toEqual({
        subjectCode: 'fire_technical',
        title: '错题重练 · 2026 年真题',
        questionIds: [101],
      })
    } finally {
      unmount()
    }

    const missing = renderHook(
      () =>
        usePracticeSessionActions({
          currentSubjectCode: 'fire_technical',
          packsRef: { current: {} },
          progressRef,
          settingsRef,
          commitProgress: vi.fn(),
          setCurrentSubjectCode: vi.fn(),
          onNavigateToPractice: vi.fn(),
          notify: (msg, tone) => notifications.push({ msg, tone }),
          onStartRun: (opts) =>
            startedRuns.push({
              subjectCode: opts.subjectCode,
              title: opts.title,
              questionIds: opts.questionIds,
            }),
        }),
      undefined,
      dom,
    )
    try {
      missing.result.current.handleRetestWrongFromRun(
        makeSettledRun([makeSettledItem({ questionId: 101, selected: ['B'], outcome: 'wrong' })]),
      )
      expect(notifications.at(-1)?.msg).toContain('该科目题库尚未加载')
      expect(startedRuns).toHaveLength(1)
    } finally {
      missing.unmount()
    }
  })
})

describe('UI and accessibility audit hardening (H8, H9, M14, M16, L2)', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('blocks close when canClose is false and resets closing state after exit timer (H8)', async () => {
    vi.useFakeTimers()
    const onExited = vi.fn()
    const hook = renderHook(
      ({ open, canClose }: { open: boolean; canClose: boolean }) => useExitTransition(onExited, 120, open, canClose),
      { open: true, canClose: false },
      dom,
    )
    hook.result.current.requestClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(hook.result.current.closing).toBe(false)
    expect(onExited).not.toHaveBeenCalled()

    hook.rerender({ open: true, canClose: true })
    hook.result.current.requestClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(hook.result.current.closing).toBe(true)

    await vi.advanceTimersByTimeAsync(120)
    expect(onExited).toHaveBeenCalledTimes(1)
    expect(hook.result.current.closing).toBe(false)
    hook.unmount()
  })

  it('manages stacked portal inert state so only the topmost portal stays interactive (H9)', async () => {
    const appRoot = dom.document.createElement('div')
    appRoot.setAttribute('id', 'app')
    dom.document.body.appendChild(appRoot)

    const portal1 = dom.document.createElement('div')
    const portal2 = dom.document.createElement('div')
    dom.document.body.appendChild(portal1)
    dom.document.body.appendChild(portal2)

    function TrapBox({ label }: { label: string }) {
      const ref = useRef<HTMLDivElement | null>(null)
      useFocusTrap({ active: true, containerRef: ref, onEscape: () => {} })
      return h('div', { ref, className: 'trapBox' }, h('button', { type: 'button' }, label))
    }

    renderComponent(h(TrapBox, { label: 'first' }), portal1)
    await flushMicrotasks()
    expect(appRoot.hasAttribute('inert')).toBe(true)
    expect(portal1.hasAttribute('inert')).toBe(false)

    renderComponent(h(TrapBox, { label: 'second' }), portal2)
    await flushMicrotasks()
    expect(appRoot.hasAttribute('inert')).toBe(true)
    expect(portal1.hasAttribute('inert')).toBe(true)
    expect(portal1.getAttribute('aria-hidden')).toBe('true')
    expect(portal2.hasAttribute('inert')).toBe(false)

    renderComponent(null, portal2)
    await flushMicrotasks()
    expect(appRoot.hasAttribute('inert')).toBe(true)
    expect(portal1.hasAttribute('inert')).toBe(false)

    renderComponent(null, portal1)
    await flushMicrotasks()
    expect(appRoot.hasAttribute('inert')).toBe(false)
  })

  it('hides backup/reset steps in ErrorBoundary for chunk load failures (M14)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function ThrowChunk(): never {
      throw new Error('Failed to fetch dynamically imported module: ./assets/practice.js')
    }
    renderComponent(h(ErrorBoundary, { children: h(ThrowChunk, {}) }), dom.container)
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('刷新页面恢复')
    expect(dom.container.querySelector('.errorBoundarySteps')).toBeNull()
  })

  it('renders non-interactive failure placeholder inside option button and switches sibling zoom button to retry (M16)', async () => {
    renderComponent(
      h(QuestionOptionList, {
        questionId: 101,
        questionType: 'single_choice',
        displayedOptions: [
          {
            originalId: 'A',
            displayLetter: 'A',
            option: { id: 'A', text: '带图选项', imagePath: './data/images/fire_technical/opt_a.webp' },
          },
        ],
        selected: [],
        excluded: [],
        isRevealed: false,
        shuffleOptions: false,
        effectiveCorrectOptionIds: ['A'],
        resetTapToken: 0,
        onToggleOption: () => undefined,
        onToggleExclude: () => {},
        onCancelAutoAdvance: () => {},
        onLightboxOpenChange: () => {},
      }),
      dom.container,
    )
    await flushMicrotasks()
    const img = dom.container.querySelector('img')
    expect(img).not.toBeNull()
    img!.dispatchEvent(new MiniEvent('error'))
    await flushMicrotasks()

    const optBtn = dom.container.querySelector('button.optBtn')
    expect(optBtn).not.toBeNull()
    expect(optBtn!.querySelector('button')).toBeNull()
    expect(optBtn!.querySelector('.optImageFailed')).not.toBeNull()
    expect(dom.container.querySelector('button.optZoomBtn')?.textContent).toContain('重试')
  })

  it('derives fallback aria-label for structured table blocks without caption or surrounding text (L2)', async () => {
    renderComponent(
      h(ExplanationText, {
        text: '',
        structuredTable: {
          rows: [
            { isHeader: true, cells: [{ text: '耐火等级' }, { text: '燃烧性能' }] },
            { cells: [{ text: '一级' }, { text: '不燃性' }] },
          ],
        },
      }),
      dom.container,
    )
    await flushMicrotasks()
    const region = dom.container.querySelector('[role="region"]')
    expect(region?.getAttribute('aria-label')).toContain('耐火等级')
  })
})
