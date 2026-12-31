import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeIdb } from './helpers/aiAssistantIdbMock'
import { AiAssistantModal, type AiAssistantSessionSnapshot } from '../components/practice/AiAssistantModal'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import { saveAiConfig } from '../lib/aiConfig'
import type { Question } from '../types'
import { flushMicrotasks, installMiniDom, MiniEvent, renderComponent } from './helpers/miniDom'
import { ROOT, VALID_CONFIG, jsonResponse, flushAllMicrotasks } from './helpers/aiAssistantTestSupport'

describe('AI assistant modal isolation and UX regression guards', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('blocks image question explanations before loading images when the model lacks vision (issue #42 P3-12)', async () => {
    await saveAiConfig({ ...VALID_CONFIG, model: 'deepseek-v4-pro' })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiAssistantModal, {
          open: true,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 带图题',
          triggerEl: null,
          buildPrompt: async () => '原始题目上下文',
          getPromptImageSources: () => [{ path: './data/images/other_safety/911271-1.webp', label: '图1' }],
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      await flushAllMicrotasks()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(dom.document.body.textContent).toContain('不支持图片输入')
    } finally {
      dom.teardown()
    }
  })

  const findButton = (text: string) =>
    Array.from(document.body.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(text),
    ) as unknown as HTMLButtonElement | undefined

  it('keeps per-mode AbortControllers so tab switches allow concurrent requests and stop only the current mode', async () => {
    await saveAiConfig(VALID_CONFIG)
    type PendingRequest = {
      prompt: string
      signal: AbortSignal
      resolve: (response: Response) => void
    }
    const pending: PendingRequest[] = []
    const fetchMock = vi.fn(
      (_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
          pending.push({
            prompt: body.messages.at(-1)?.content ?? '',
            signal: init?.signal as AbortSignal,
            resolve,
          })
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiAssistantModal, {
          open: true,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 并发测试',
          triggerEl: null,
          buildPrompt: async (mode) => `prompt:${mode}`,
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      expect(pending.map((request) => request.prompt)).toEqual(['prompt:explain'])
      expect(dom.document.body.textContent).toContain('取消请求')
      expect(dom.document.body.textContent).toContain('本题讲解 · 进行中')

      findButton('错因归纳')!.click()
      await flushAllMicrotasks()
      findButton('开始生成')!.click()
      await flushAllMicrotasks()
      expect(pending.map((request) => request.prompt)).toEqual(['prompt:explain', 'prompt:mistake'])
      expect(pending[0].signal.aborted).toBe(false)
      expect(pending[1].signal.aborted).toBe(false)
      expect(dom.document.body.textContent).toContain('本题讲解 · 进行中')
      expect(dom.document.body.textContent).toContain('错因归纳 · 进行中')

      pending[0].resolve(jsonResponse({ choices: [{ message: { content: 'explain 结果' }, finish_reason: 'stop' }] }))
      await flushAllMicrotasks()
      expect(pending[1].signal.aborted).toBe(false)

      findButton('本题讲解')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('explain 结果')
      expect(dom.document.body.textContent).not.toContain('本题讲解 · 进行中')

      findButton('错因归纳')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('错因归纳 · 进行中')
      findButton('取消请求')!.click()
      await flushAllMicrotasks()
      expect(pending[1].signal.aborted).toBe(true)
      expect(dom.document.body.textContent).not.toContain('错因归纳 · 进行中')

      pending[1].resolve(jsonResponse({ choices: [{ message: { content: '已取消结果' }, finish_reason: 'stop' }] }))
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).not.toContain('已取消结果')

      findButton('本题讲解')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('explain 结果')
      expect(pending).toHaveLength(2)
    } finally {
      dom.teardown()
    }
  })

  it('scrolls to the bottom rather than the top after a first follow-up failure or cancellation', async () => {
    await saveAiConfig(VALID_CONFIG)
    let callCount = 0
    const pendingFollowUp: { resolve: ((response: Response) => void) | null } = { resolve: null }
    const fetchMock = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        return Promise.resolve(
          jsonResponse({ choices: [{ message: { content: '初始讲解正文' }, finish_reason: 'stop' }] }),
        )
      }
      if (callCount === 2) return Promise.reject(new TypeError('Failed to fetch'))
      return new Promise<Response>((resolve) => {
        pendingFollowUp.resolve = resolve
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiAssistantModal, {
          open: true,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 滚动测试',
          triggerEl: null,
          buildPrompt: async () => 'prompt',
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('初始讲解正文')
      const bodyEl = dom.document.body.querySelector('.aiAssistantBody') as unknown as {
        scrollHeight: number
        scrollTop: number
      }
      bodyEl.scrollHeight = 800
      bodyEl.scrollTop = 0

      const input = dom.document.body.querySelector('#ai-assistant-follow-up-input') as unknown as HTMLTextAreaElement
      input.value = '第一次追问'
      input.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushMicrotasks()
      dom.document.body.querySelector('button.aiAssistantSendBtn')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('追问未完成')
      expect(bodyEl.scrollTop).toBe(800)

      input.value = '第二次追问'
      input.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushMicrotasks()
      bodyEl.scrollHeight = 900
      dom.document.body.querySelector('button.aiAssistantSendBtn')!.click()
      await flushAllMicrotasks()
      expect(bodyEl.scrollTop).toBe(900)
      findButton('取消请求')!.click()
      await flushAllMicrotasks()
      expect(bodyEl.scrollTop).toBe(900)
      expect(dom.document.body.textContent).not.toContain('追问未完成')
      pendingFollowUp.resolve?.(
        jsonResponse({ choices: [{ message: { content: '已取消追问' }, finish_reason: 'stop' }] }),
      )
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).not.toContain('已取消追问')
    } finally {
      dom.teardown()
    }
  })

  it('clears the cached session snapshot when regenerating fails or is cancelled so old content cannot resurrect', async () => {
    await saveAiConfig(VALID_CONFIG)
    const oldSnapshot: AiAssistantSessionSnapshot = {
      initialResults: { explain: '旧会话讲解' },
      initialMeta: { explain: { webSearchUsed: false } },
      threads: {
        explain: [
          { id: 1, role: 'user', content: '旧追问' },
          { id: 2, role: 'assistant', content: '旧回复' },
        ],
      },
      modelLabel: 'DeepSeek · old',
    }
    const cache = new Map<string, AiAssistantSessionSnapshot>([['session-clear', oldSnapshot]])
    const snapshots: AiAssistantSessionSnapshot[] = []
    const onSessionChange = (key: string, snapshot: AiAssistantSessionSnapshot) => {
      snapshots.push(snapshot)
      const hasInitial = Object.keys(snapshot.initialResults).length > 0
      const hasThreads = Object.values(snapshot.threads).some((turns) => (turns?.length ?? 0) > 0)
      if (!hasInitial && !hasThreads) cache.delete(key)
      else cache.set(key, snapshot)
    }

    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            // Keep the second regenerate request pending until the test ends.
            void resolve
          }),
      )
      .mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      const renderModal = (open: boolean) =>
        renderComponent(
          h(AiAssistantModal, {
            open,
            initialMode: 'explain',
            questionLabel: '第 1 题 · 缓存测试',
            triggerEl: null,
            sessionKey: 'session-clear',
            initialSession: cache.get('session-clear'),
            onSessionChange,
            buildPrompt: async () => 'prompt',
            onClose: vi.fn(),
            onNotify: vi.fn(),
          }),
          dom.container,
        )
      renderModal(true)
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('旧会话讲解')
      expect(dom.document.body.textContent).toContain('旧回复')

      findButton('重新生成')!.click()
      await flushAllMicrotasks()
      findButton('确认重新生成')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).not.toContain('旧会话讲解')
      expect(dom.document.body.textContent).toContain('AI 请求未完成')
      expect(cache.has('session-clear')).toBe(false)
      expect(snapshots.some((snapshot) => Object.keys(snapshot.initialResults).length === 0)).toBe(true)

      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderModal(true)
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).not.toContain('旧会话讲解')
      expect(dom.document.body.textContent).not.toContain('旧回复')
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally {
      dom.teardown()
    }
  })

  it('keeps Regenerate session clear when the new request is cancelled', async () => {
    await saveAiConfig(VALID_CONFIG)
    const oldSnapshot: AiAssistantSessionSnapshot = {
      initialResults: { mistake: '旧错因讲解' },
      initialMeta: {},
      threads: {},
      modelLabel: 'DeepSeek · old',
    }
    const cache = new Map<string, AiAssistantSessionSnapshot>([['session-stop', oldSnapshot]])
    const onSessionChange = (key: string, snapshot: AiAssistantSessionSnapshot) => {
      const hasInitial = Object.keys(snapshot.initialResults).length > 0
      const hasThreads = Object.values(snapshot.threads).some((turns) => (turns?.length ?? 0) > 0)
      if (!hasInitial && !hasThreads) cache.delete(key)
      else cache.set(key, snapshot)
    }
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiAssistantModal, {
          open: true,
          initialMode: 'mistake',
          questionLabel: '第 1 题 · 取消缓存测试',
          triggerEl: null,
          sessionKey: 'session-stop',
          initialSession: oldSnapshot,
          onSessionChange,
          buildPrompt: async () => 'prompt',
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).toContain('旧错因讲解')
      findButton('重新生成')!.click()
      await flushAllMicrotasks()
      expect(dom.document.body.textContent).not.toContain('旧错因讲解')
      findButton('取消请求')!.click()
      await flushAllMicrotasks()
      expect(cache.has('session-stop')).toBe(false)
      expect(dom.document.body.textContent).not.toContain('旧错因讲解')
      expect(dom.document.body.textContent).not.toContain('取消后不会保留')
      expect(fetchMock).toHaveBeenCalled()
    } finally {
      dom.teardown()
    }
  })

  it('renders an empty state and disables AI grading when there are no answered subjective questions', async () => {
    await saveAiConfig(VALID_CONFIG)
    const fetchMock = vi.fn()
    const buildPrompt = vi.fn(async () => ({ prompt: 'p', expectedQuestionIds: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiGradeImportModal, {
          open: true,
          autoStart: true,
          runId: 'run-empty',
          questions: [],
          allRunQuestions: [],
          answerTextByQid: new Map(),
          currentScoreByQid: new Map(),
          triggerEl: null,
          onClose: vi.fn(),
          onApply: vi.fn(),
          onBuildGradingPrompt: buildPrompt,
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(buildPrompt).not.toHaveBeenCalled()
      expect(dom.document.body.textContent).toContain('本轮没有已作答的主观题可批改，请先完成主观题作答或使用手动自评')
      expect(dom.document.body.textContent).not.toContain('尚未配置 AI 助手')
      expect((dom.document.body.querySelector('button.ai') as unknown as HTMLButtonElement).disabled).toBe(true)
      expect(findButton('复制本轮判分 Prompt')!.disabled).toBe(true)
      expect(dom.document.activeElement?.getAttribute('aria-label')).toBe('关闭 AI 评分导入弹窗')
    } finally {
      dom.teardown()
    }
  })

  it('auto-start focuses the close button, manual JSON import focuses textarea, and viewport fit shrinks the backdrop', async () => {
    await saveAiConfig(VALID_CONFIG)
    const question: Question = {
      id: 515151,
      canonicalId: 515151,
      sourceKey: 'fire-case|2026|focus-1',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '简述防火分区要求。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参考答案',
      rubric: [{ id: 'r1', text: '要点', score: 2 }],
      explanation: '解析',
      kpIds: [],
    }
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    const listeners = new Map<string, Set<() => void>>()
    dom.window.visualViewport = {
      scale: 1,
      height: 844,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      },
    }
    const props = {
      open: true,
      runId: 'run-focus',
      subjectName: '消防安全案例分析',
      questions: [question],
      allRunQuestions: [question],
      answerTextByQid: new Map([[question.id, '我的作答']]),
      currentScoreByQid: new Map([[question.id, { gradingStatus: 'pending' }]]),
      triggerEl: null,
      onClose: vi.fn(),
      onApply: vi.fn(),
      onBuildGradingPrompt: async () => ({ prompt: 'p', expectedQuestionIds: [question.id] }),
      onNotify: vi.fn(),
    }
    try {
      renderComponent(h(AiGradeImportModal, { ...props, autoStart: true }), dom.container)
      await flushAllMicrotasks()
      expect(fetchMock).toHaveBeenCalled()
      expect(dom.document.activeElement?.getAttribute('aria-label')).toBe('关闭 AI 评分导入弹窗')
      expect(dom.document.activeElement).not.toBe(dom.document.body.querySelector('#ai-grade-json-input'))

      const backdrop = dom.document.body.querySelector('.aiImportBackdrop') as unknown as HTMLElement
      const viewport = dom.window.visualViewport as { height: number; offsetTop: number }
      viewport.height = 420
      viewport.offsetTop = 28
      for (const listener of listeners.get('resize') ?? []) listener()
      await flushMicrotasks()
      expect(backdrop.style.top).toBe('28px')
      expect(backdrop.style.height).toBe('420px')

      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderComponent(h(AiGradeImportModal, { ...props, autoStart: false }), dom.container)
      await flushAllMicrotasks()
      expect(dom.document.activeElement).toBe(dom.document.body.querySelector('#ai-grade-json-input'))
    } finally {
      dom.teardown()
    }
  })

  it('sends only one request when reopening AiAssistantModal with a switched initialMode (M3)', async () => {
    await saveAiConfig(VALID_CONFIG)
    const requestedModes: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
        requestedModes.push(body.messages.at(-1)?.content ?? '')
        return jsonResponse({
          model: 'deepseek-flash',
          choices: [{ message: { content: '回复' }, finish_reason: 'stop' }],
        })
      }),
    )
    const dom = installMiniDom()
    const render = (open: boolean, initialMode: 'explain' | 'mistake') =>
      renderComponent(
        h(AiAssistantModal, {
          open,
          initialMode,
          questionLabel: '第 1 题',
          triggerEl: null,
          buildPrompt: async (mode) => `mode:${mode}`,
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
    try {
      render(true, 'explain')
      await flushMicrotasks()
      await flushMicrotasks()
      expect(requestedModes).toEqual(['mode:explain'])

      render(false, 'explain')
      await flushMicrotasks()
      render(true, 'mistake')
      await flushMicrotasks()
      await flushMicrotasks()
      expect(requestedModes).toEqual(['mode:explain', 'mode:mistake'])
    } finally {
      dom.teardown()
    }
  })
})

describe('AI assistant modal mobile keyboard layout (issue #42 P2-10)', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the privacy disclosure inside the scroll area and shrinks chrome when the keyboard opens', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    const dom = installMiniDom()
    const listeners = new Map<string, Set<() => void>>()
    const viewport = {
      scale: 1,
      height: 800,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      },
    }
    dom.window.visualViewport = viewport
    try {
      renderComponent(
        h(AiAssistantModal, {
          open: true,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 测试题',
          triggerEl: null,
          buildPrompt: async () => '原始题目上下文',
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      expect(dom.document.body.querySelector('.summaryHead .summaryIntro')).toBeNull()
      expect(dom.document.body.querySelector('.aiAssistantBody .aiAssistantDisclosure')).not.toBeNull()
      expect(dom.document.body.querySelector('#ai-assistant-desc')?.textContent).toContain('内容由 DeepSeek 生成')
      expect(dom.document.body.querySelector('.aiAssistantSheet')!.className).not.toContain('keyboardOpen')

      viewport.height = 420
      for (const fn of listeners.get('resize') ?? []) fn()
      await flushAllMicrotasks()
      expect(dom.document.body.querySelector('.aiAssistantSheet')!.className).toContain('keyboardOpen')
      const backdrop = dom.document.body.querySelector('.aiImportBackdrop') as unknown as HTMLElement
      expect(backdrop.className).toContain('keyboardOpen')
      expect(backdrop.style.height).toBe('420px')

      const css = fs.readFileSync(path.join(ROOT, 'src/styles/practice-ai.css'), 'utf-8')
      // Footer stays reachable while the keyboard is open; only non-essential chrome collapses.
      expect(css).toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantFooter\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(css).not.toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantFooter\s*\{[^}]*display:\s*none/)
      expect(css).toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantDisclosure[^{]*\{[^}]*display:\s*none/)
    } finally {
      dom.teardown()
    }
  })
})
