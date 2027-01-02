import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeIdb } from './helpers/aiAssistantIdbMock'
import { AiAssistantModal } from '../components/practice/AiAssistantModal'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import { saveAiConfig } from '../lib/aiConfig'
import { computeAiGradeVersion, computeAnswerDigest } from '../lib/aiGradeBinding'
import type { Question } from '../types'
import { flushMicrotasks, installMiniDom, MiniEvent, renderComponent } from './helpers/miniDom'
import { ROOT, VALID_CONFIG, jsonResponse } from './helpers/aiAssistantTestSupport'

describe('AI assistant UI integration guards', () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')

  it('wires settings, practice entry points, and daily backup exclusions', () => {
    const settingsView = read('src/components/SettingsView.tsx')
    expect(settingsView).toContain('AiAssistantSettingsCard')
    expect(settingsView).toContain("label: 'AI 助手'")
    const card = read('src/components/settings/AiAssistantSettingsCard.tsx')
    expect(card).toContain('type="password"')
    expect(card).toContain('ai-config-v1')
    // AI 设置卡按钮名称必须带「AI」限定，避免与同步配置卡的「保存配置 / 测试连接」重名造成歧义与 E2E strict mode 冲突
    expect(card).toContain("'保存 AI 配置'")
    expect(card).toContain("'测试 AI 连接'")
    expect(card).toContain('清除 AI 配置')
    expect(card).toContain('AI_REASONING_EFFORT_OPTIONS')
    expect(card).toContain('id="ai-reasoning-effort"')
    expect(card).toContain('id="ai-temperature"')
    expect(card).toContain('type="range"')
    expect(card).toContain('deepseek_web_search')
    expect(card).toContain('由模型根据题目自主判断是否需要联网检索')
    expect(card).toContain('id="ai-show-citations"')
    expect(card).toContain('form.showCitations')
    expect(card).toContain('在回复下方显示参考来源')
    expect(card).toContain('默认开启')
    expect(card).toContain('API Key 需在 DeepSeek 开放平台自行申请')
    expect(card).toContain('不代收、不转售')
    expect(card).toContain('历史作答统计')
    expect(card).toContain('图片替代文本')
    expect(card).toContain('题源/争议提示')
    expect(card).toContain('关联讲义考点与页码')
    expect(card).toContain('选项洗牌映射')
    expect(card).toContain('共享案例背景全文（最多 5000 字）')
    expect(card).not.toContain("'保存配置'")
    expect(card).not.toContain("'测试连接'")
    expect(card).not.toMatch(/opencode/i)
    expect(card).not.toContain('ai-provider')
    expect(card).not.toContain('ai-base-url')
    expect(card).not.toContain('ai-web-search-enabled')
    expect(card).not.toContain('ai-search-api-key')
    const panel = read('src/components/practice/ResultExplanationPanel.tsx')
    expect(panel).toContain('onOpenAiAssistant')
    expect(panel).toContain('AI 讲解')
    expect(panel).toContain("onOpenAiAssistant('mistake'")
    expect(panel).toContain('错因归纳')
    const importModal = read('src/components/practice/AiGradeImportModal.tsx')
    expect(importModal).toContain('onBuildGradingPrompt')
    expect(importModal).toContain('复制本轮判分 Prompt')
    expect(importModal).toContain('handleCopyGradingPrompt')
    expect(importModal).toContain('alreadyGradedCount')
    expect(importModal).toContain('readOnly={aiLoading}')
    expect(importModal).toContain('findMissingAiGradeQuestionIds')
    expect(importModal).toContain('aiAutoGradeIncomplete')
    expect(importModal).toContain("responseFormat: { type: 'json_object'")
    expect(importModal).toContain('config.reasoningEffort')
    expect(importModal).not.toContain("reasoningEffort: 'low'")
    expect(importModal).not.toContain('webSearch')
    expect(importModal).toContain('AI 自动批改')
    expect(importModal).toContain('buildAiDeepSeekGradingSystemPrompt')
    expect(importModal).not.toContain('buildAiGradingSystemPrompt')
    expect(importModal).toContain('subjectName')
    const assistantModal = read('src/components/practice/AiAssistantModal.tsx')
    const assistantConversation = read('src/components/practice/AiAssistantConversation.tsx')
    expect(assistantModal).toContain('getAiAssistantMaxTokens')
    expect(assistantModal).toContain('buildAiFollowUpMessages')
    expect(assistantModal).toContain('ai-assistant-follow-up-input')
    expect(assistantConversation).toContain('aiAssistantUserMessage')
    expect(assistantModal).toContain('followUpDrafts')
    expect(assistantModal).toContain('MAX_FOLLOW_UP_CHARS')
    expect(assistantModal).toContain('webSearch: true')
    expect(assistantModal).toContain('serverToolCalls')
    expect(assistantModal).toContain('serverToolCallsOmitted')
    expect(assistantModal).not.toMatch(/opencode/i)
    expect(assistantModal).not.toContain('provider')
    expect(assistantConversation).toContain('AiCitationList')
    expect(assistantConversation).toContain('已联网检索')
    expect(assistantModal).toContain('showCitations')
    expect(assistantModal).toContain('当前已隐藏参考来源')
    expect(assistantModal).toContain('取消请求')
    expect(assistantModal).toContain('服务端可能已产生用量')
    expect(assistantModal).toContain('确认重新生成')
    expect(assistantModal).toContain('历史作答统计')
    expect(assistantModal).toContain('图片替代文本')
    expect(assistantModal).toContain('题源/争议提示')
    expect(assistantModal).toContain('关联讲义考点与页码')
    expect(assistantModal).toContain('选项洗牌映射')
    expect(assistantModal).toContain('共享案例背景全文（最多 5000 字）')
    expect(assistantModal).not.toContain('BYOK')
    expect(assistantConversation).toContain('aiAssistantUsage')
    const practiceView = read('src/components/PracticeView.tsx')
    const practiceOverlays = read('src/components/practice/PracticeOverlays.tsx')
    const promptActions = read('src/components/practice/usePracticePromptActions.ts')
    expect(practiceView).toContain('<PracticeOverlays')
    expect(practiceView).toContain('aiAssistantMounted={aiAssistantMounted}')
    expect(practiceOverlays).toContain('AiAssistantModal')
    expect(practiceOverlays).toContain('open={aiAssistantState.open}')
    expect(promptActions).toContain('buildGradingPrompt')
    expect(promptActions).toContain('buildSingleAiPrompt')
  })
})

describe('AI assistant follow-up chat', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the initial explanation context and supports multi-turn follow-up questions', async () => {
    await saveAiConfig(VALID_CONFIG)
    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>
      }
      requests.push(body)
      const content = requests.length === 1 ? '初始讲解内容' : requests.length === 2 ? '追问回复内容' : '重新生成内容'
      return jsonResponse({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    const renderModal = (open: boolean) =>
      renderComponent(
        h(AiAssistantModal, {
          open,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 测试题',
          triggerEl: null,
          buildPrompt: async () => '原始题目上下文',
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
    try {
      renderModal(true)
      await flushMicrotasks()
      await flushMicrotasks()
      expect(dom.document.body.textContent).toContain('初始讲解内容')

      const input = dom.document.body.querySelector('#ai-assistant-follow-up-input')
      expect(input).not.toBeNull()
      input!.value = '为什么 B 选项不对？'
      input!.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
      const sendBtn = dom.document.body.querySelector('button.aiAssistantSendBtn')
      expect(sendBtn).not.toBeNull()
      sendBtn!.click()
      await flushMicrotasks()
      await flushMicrotasks()

      expect(dom.document.body.textContent).toContain('为什么 B 选项不对？')
      expect(dom.document.body.textContent).toContain('追问回复内容')
      expect(requests).toHaveLength(2)
      expect(requests[1].messages).toEqual([
        { role: 'system', content: expect.stringContaining('职业资格考试备考辅导老师') },
        { role: 'user', content: '原始题目上下文' },
        { role: 'assistant', content: '初始讲解内容' },
        { role: 'user', content: '为什么 B 选项不对？' },
      ])

      renderModal(false)
      await flushMicrotasks()
      expect(dom.document.body.querySelector('#ai-assistant-follow-up-input')).toBeNull()
      renderModal(true)
      await flushMicrotasks()
      expect(dom.document.body.textContent).toContain('初始讲解内容')
      expect(dom.document.body.textContent).toContain('为什么 B 选项不对？')
      expect(dom.document.body.textContent).toContain('追问回复内容')
      expect(requests).toHaveLength(2)

      const regenerateBtn = dom.document.body
        .querySelectorAll('button')
        .find((button) => button.textContent.trim() === '重新生成')
      expect(regenerateBtn).toBeTruthy()
      regenerateBtn!.click()
      await flushMicrotasks()
      expect(requests).toHaveLength(2)
      const confirmRegenerateBtn = dom.document.body
        .querySelectorAll('button')
        .find((button) => button.textContent.trim() === '确认重新生成')
      expect(confirmRegenerateBtn).toBeTruthy()
      confirmRegenerateBtn!.click()
      await flushMicrotasks()
      await flushMicrotasks()
      expect(requests).toHaveLength(3)
      expect(dom.document.body.textContent).toContain('重新生成内容')
      expect(dom.document.body.textContent).not.toContain('为什么 B 选项不对？')
      expect(dom.document.body.textContent).not.toContain('追问回复内容')
    } finally {
      dom.teardown()
    }
  })

  it('renders DeepSeek search citations and carries server tool state through follow-ups', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const initialTools = [
      {
        index: 0,
        reasoning_content: '需要核实规范来源。',
        calls: [
          {
            index: 0,
            id: 'srvtoolu_s_00_initial',
            type: 'deepseek_web_search',
            kind: 'search',
            action: { type: 'search', queries: ['现行规范 防火分区'] },
            status: 'completed',
            sources: [],
          },
        ],
      },
    ]
    const followUpTools = [
      {
        index: 0,
        calls: [
          {
            index: 0,
            id: 'srvtoolu_s_01_followup',
            type: 'deepseek_web_search',
            kind: 'deep_search',
            action: { type: 'search', queries: ['官方 现行规范 补充依据'] },
            status: 'completed',
            sources: [],
          },
        ],
      },
    ]
    const requests: Array<{
      tools?: unknown
      tool_choice?: unknown
      web_search_options?: unknown
      messages: Array<{ role: string; content: string; server_tool_calls?: unknown[] }>
    }> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        tools?: unknown
        tool_choice?: unknown
        web_search_options?: unknown
        messages: Array<{ role: string; content: string; server_tool_calls?: unknown[] }>
      }
      requests.push(body)
      if (requests.length === 1) {
        return jsonResponse({
          model: 'deepseek-flash',
          choices: [
            {
              message: {
                content: '根据联网核实的现行规范，防火分区面积应按规范核定。',
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: {
                      url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
                      title: '住房和城乡建设部',
                      start_index: 0,
                      end_index: 16,
                    },
                  },
                  { type: 'url_citation', url_citation: { url: 'javascript:alert(1)', title: '危险来源' } },
                ],
                server_tool_calls: initialTools,
              },
              finish_reason: 'stop',
            },
          ],
        })
      }
      if (requests.length === 2) {
        return jsonResponse({
          model: 'deepseek-flash',
          choices: [
            {
              message: {
                content: '追问也核对了另一份官方来源。',
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: { url: 'https://www.gov.cn/zhengce/', title: '中国政府网' },
                  },
                ],
                server_tool_calls: followUpTools,
              },
              finish_reason: 'stop',
            },
          ],
        })
      }
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '第二轮追问无需继续搜索。' }, finish_reason: 'stop' }],
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    const renderModal = (open: boolean) =>
      renderComponent(
        h(AiAssistantModal, {
          open,
          initialMode: 'explain',
          questionLabel: '第 1 题 · 测试题',
          triggerEl: null,
          buildPrompt: async () => '原始题目上下文',
          onClose: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
    const sendFollowUp = async (text: string) => {
      const input = dom.document.body.querySelector('#ai-assistant-follow-up-input')
      expect(input).not.toBeNull()
      input!.value = text
      input!.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
      const sendBtn = dom.document.body.querySelector('button.aiAssistantSendBtn')
      expect(sendBtn).not.toBeNull()
      sendBtn!.click()
      await flushMicrotasks()
      await flushMicrotasks()
    }
    try {
      renderModal(true)
      await flushMicrotasks()
      await flushMicrotasks()

      expect(requests).toHaveLength(1)
      expect(requests[0].tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(requests[0]).not.toHaveProperty('tool_choice')
      expect(requests[0]).not.toHaveProperty('web_search_options')
      expect(dom.document.body.textContent).toContain('根据联网核实的现行规范')
      expect(dom.document.body.textContent).toContain('已联网检索')
      expect(dom.document.body.textContent).toContain('参考来源')
      const initialLinks = dom.document.body.querySelectorAll('.aiAssistantSources a')
      expect(initialLinks).toHaveLength(1)
      expect(initialLinks[0].getAttribute('href')).toBe('https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/')
      expect(initialLinks[0].getAttribute('target')).toBe('_blank')
      expect(initialLinks[0].getAttribute('rel')).toContain('noopener')
      expect(
        dom.document.body
          .querySelectorAll('a')
          .some((link) => (link.getAttribute('href') ?? '').startsWith('javascript:')),
      ).toBe(false)

      await sendFollowUp('还有哪些现行依据？')
      expect(requests).toHaveLength(2)
      expect(requests[1].tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(requests[1].messages).toHaveLength(4)
      expect(requests[1].messages[2]).toMatchObject({
        role: 'assistant',
        content: '根据联网核实的现行规范，防火分区面积应按规范核定。',
      })
      expect(requests[1].messages[2].server_tool_calls).toEqual(initialTools)
      expect(dom.document.body.textContent).toContain('追问也核对了另一份官方来源')
      expect(dom.document.body.querySelectorAll('.aiAssistantSources')).toHaveLength(2)
      expect(
        dom.document.body.querySelectorAll('.aiAssistantSources a').map((link) => link.getAttribute('href')),
      ).toEqual(['https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/', 'https://www.gov.cn/zhengce/'])

      await sendFollowUp('再进一步说明。')
      expect(requests).toHaveLength(3)
      expect(requests[2].messages).toHaveLength(6)
      expect(requests[2].messages[2].server_tool_calls).toEqual(initialTools)
      expect(requests[2].messages[4].server_tool_calls).toEqual(followUpTools)
      expect(dom.document.body.textContent).toContain('第二轮追问无需继续搜索')
      expect(dom.document.body.querySelectorAll('.aiAssistantSearchBadge')).toHaveLength(2)
    } finally {
      dom.teardown()
    }
  })

  it('hides DeepSeek web citations when disabled while still reporting that search was used', async () => {
    await saveAiConfig(VALID_CONFIG)
    const initialTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'search', status: 'completed', sources: [] }],
      },
    ]
    const followUpTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'deep_search', status: 'completed', sources: [] }],
      },
    ]
    const requests: Array<{ tools?: unknown; messages: unknown[] }> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { tools?: unknown; messages: unknown[] }
      requests.push(body)
      const initial = requests.length === 1
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [
          {
            message: {
              content: initial ? '默认隐藏来源时仍会按需联网。' : '追问检索了新的来源但同样隐藏。',
              annotations: [
                {
                  type: 'url_citation',
                  url_citation: {
                    url: initial ? 'https://www.mohurd.gov.cn/gongkai/' : 'https://www.gov.cn/zhengce/',
                    title: initial ? '住房和城乡建设部' : '中国政府网',
                  },
                },
              ],
              server_tool_calls: initial ? initialTools : followUpTools,
            },
            finish_reason: 'stop',
          },
        ],
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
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
      await flushMicrotasks()
      await flushMicrotasks()

      expect(requests).toHaveLength(1)
      expect(requests[0].tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(dom.document.body.textContent).toContain('默认隐藏来源时仍会按需联网')
      expect(dom.document.body.textContent).toContain('已联网检索')
      expect(dom.document.body.textContent).toContain('当前已隐藏参考来源')
      expect(dom.document.body.querySelectorAll('.aiAssistantSources')).toHaveLength(0)
      expect(dom.document.body.querySelectorAll('.aiAssistantSourcesHead')).toHaveLength(0)
      expect(dom.document.body.querySelectorAll('a')).toHaveLength(0)

      const input = dom.document.body.querySelector('#ai-assistant-follow-up-input')
      expect(input).not.toBeNull()
      input!.value = '还有别的依据吗？'
      input!.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
      dom.document.body.querySelector('button.aiAssistantSendBtn')!.click()
      await flushMicrotasks()
      await flushMicrotasks()

      expect(requests).toHaveLength(2)
      expect(requests[1].tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(dom.document.body.textContent).toContain('追问检索了新的来源但同样隐藏')
      expect(dom.document.body.querySelectorAll('.aiAssistantSources')).toHaveLength(0)
      expect(dom.document.body.querySelectorAll('.aiAssistantSourcesHead')).toHaveLength(0)
      expect(dom.document.body.querySelectorAll('a')).toHaveLength(0)
    } finally {
      dom.teardown()
    }
  })
})

describe('AI grade import stale preview handling', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('clears the previous preview and keeps confirmation disabled when auto-grading fails', async () => {
    await saveAiConfig(VALID_CONFIG)
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    const question: Question = {
      id: 424242,
      canonicalId: 424242,
      sourceKey: 'fire-case|2026|grade-1',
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
    const answer = '我的作答'
    const payload = JSON.stringify({
      runId: 'run-preview',
      grades: [
        {
          questionId: question.id,
          answerDigest: computeAnswerDigest(answer),
          rubricScores: { r1: 1 },
          comment: '旧预览',
        },
      ],
    })
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiGradeImportModal, {
          open: true,
          runId: 'run-preview',
          questions: [question],
          answerTextByQid: new Map([[question.id, answer]]),
          currentScoreByQid: new Map([[question.id, { gradingStatus: 'pending' }]]),
          triggerEl: null,
          onClose: vi.fn(),
          onApply: vi.fn(),
          onBuildGradingPrompt: async () => ({ prompt: '批改提示', expectedQuestionIds: [question.id] }),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushMicrotasks()

      const textarea = dom.document.body.querySelector('#ai-grade-json-input')!
      textarea.value = payload
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
      expect(dom.document.body.querySelector('button.summarySubmit')!.disabled).toBe(false)

      const autoButton = dom.document.body.querySelector('button.ai')!
      autoButton.click()
      await flushMicrotasks()
      await flushMicrotasks()
      await flushMicrotasks()

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(dom.document.body.textContent).toContain('AI 自动批改未完成')
      expect(dom.document.body.querySelector('#ai-grade-json-input')!.value).toBe('')
      expect(dom.document.body.querySelector('button.summarySubmit')!.disabled).toBe(true)
      expect(dom.document.body.textContent).not.toContain('旧预览')
    } finally {
      dom.teardown()
    }
  })

  it('captures grading-version snapshots when copying the prompt or first pasting a receipt', async () => {
    const question: Question = {
      id: 515253,
      canonicalId: 515253,
      sourceKey: 'fire-case|2026|snapshot-1',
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
    const answer = '我的作答'
    const payload = JSON.stringify({
      runId: 'run-snapshot-copy',
      grades: [
        {
          questionId: question.id,
          answerDigest: computeAnswerDigest(answer),
          rubricScores: { r1: 1 },
          comment: '评分',
        },
      ],
    })
    const pendingVersion = computeAiGradeVersion({ gradingStatus: 'pending' })
    const dom = installMiniDom()
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => undefined) } })
    try {
      const onApply = vi.fn()
      const renderCopyModal = (scoreMap: ReadonlyMap<number, { gradingStatus?: string; selfGradedAt?: number }>) =>
        renderComponent(
          h(AiGradeImportModal, {
            open: true,
            runId: 'run-snapshot-copy',
            questions: [question],
            answerTextByQid: new Map([[question.id, answer]]),
            currentScoreByQid: scoreMap,
            triggerEl: null,
            onClose: vi.fn(),
            onApply,
            onBuildGradingPrompt: async () => ({ prompt: '批改提示', expectedQuestionIds: [question.id] }),
            onNotify: vi.fn(),
          }),
          dom.container,
        )

      renderCopyModal(new Map([[question.id, { gradingStatus: 'pending' }]]))
      await flushMicrotasks()
      const copyButton = Array.from(dom.document.body.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('复制本轮判分 Prompt'),
      )!
      copyButton.click()
      await flushMicrotasks()

      renderCopyModal(new Map([[question.id, { gradingStatus: 'self', selfGradedAt: 200 }]]))
      const textarea = dom.document.body.querySelector('#ai-grade-json-input')!
      textarea.dispatchEvent(new MiniEvent('paste', { bubbles: true }))
      textarea.value = payload
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()
      dom.document.body.querySelector('button.summarySubmit')!.click()

      expect(onApply).toHaveBeenCalledOnce()
      expect(onApply.mock.calls[0]?.[1]).toMatchObject({
        appendCommentToNote: false,
        gradingVersionSnapshot: {
          runId: 'run-snapshot-copy',
          versionsByQuestionId: new Map([[question.id, pendingVersion]]),
        },
      })
    } finally {
      dom.teardown()
    }
  })

  it('captures a grading-version snapshot at first paste when no prompt copy or request preceded it', async () => {
    const question: Question = {
      id: 515254,
      canonicalId: 515254,
      sourceKey: 'fire-case|2026|snapshot-2',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '简述排烟要求。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参考答案',
      rubric: [{ id: 'r1', text: '要点', score: 2 }],
      explanation: '解析',
      kpIds: [],
    }
    const answer = '我的作答'
    const payload = JSON.stringify({
      runId: 'run-snapshot-paste',
      grades: [
        {
          questionId: question.id,
          answerDigest: computeAnswerDigest(answer),
          rubricScores: { r1: 1 },
          comment: '评分',
        },
      ],
    })
    const pendingVersion = computeAiGradeVersion({ gradingStatus: 'pending' })
    const dom = installMiniDom()
    try {
      const onApply = vi.fn()
      const renderPasteModal = (scoreMap: ReadonlyMap<number, { gradingStatus?: string; selfGradedAt?: number }>) =>
        renderComponent(
          h(AiGradeImportModal, {
            open: true,
            runId: 'run-snapshot-paste',
            questions: [question],
            answerTextByQid: new Map([[question.id, answer]]),
            currentScoreByQid: scoreMap,
            triggerEl: null,
            onClose: vi.fn(),
            onApply,
            onNotify: vi.fn(),
          }),
          dom.container,
        )

      renderPasteModal(new Map([[question.id, { gradingStatus: 'pending' }]]))
      const textarea = dom.document.body.querySelector('#ai-grade-json-input')!
      textarea.dispatchEvent(new MiniEvent('paste', { bubbles: true }))
      textarea.value = payload
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }))
      await flushMicrotasks()

      renderPasteModal(new Map([[question.id, { gradingStatus: 'self', selfGradedAt: 300 }]]))
      dom.document.body.querySelector('button.summarySubmit')!.click()

      expect(onApply).toHaveBeenCalledOnce()
      expect(onApply.mock.calls[0]?.[1].gradingVersionSnapshot?.versionsByQuestionId.get(question.id)).toBe(
        pendingVersion,
      )
    } finally {
      dom.teardown()
    }
  })

  it('captures the grading-version snapshot when a direct AI auto-grade request starts', async () => {
    await saveAiConfig(VALID_CONFIG)
    const question: Question = {
      id: 515255,
      canonicalId: 515255,
      sourceKey: 'fire-case|2026|snapshot-3',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '简述应急照明要求。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参考答案',
      rubric: [{ id: 'r1', text: '要点', score: 2 }],
      explanation: '解析',
      kpIds: [],
    }
    const answer = '我的作答'
    const payload = JSON.stringify({
      runId: 'run-snapshot-auto',
      grades: [
        {
          questionId: question.id,
          answerDigest: computeAnswerDigest(answer),
          rubricScores: { r1: 1 },
          comment: '自动评分',
        },
      ],
    })
    const pendingVersion = computeAiGradeVersion({ gradingStatus: 'pending' })
    let resolveFetch!: (response: Response) => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const dom = installMiniDom()
    try {
      const onApply = vi.fn()
      const renderAutoModal = (scoreMap: ReadonlyMap<number, { gradingStatus?: string; selfGradedAt?: number }>) =>
        renderComponent(
          h(AiGradeImportModal, {
            open: true,
            runId: 'run-snapshot-auto',
            questions: [question],
            answerTextByQid: new Map([[question.id, answer]]),
            currentScoreByQid: scoreMap,
            triggerEl: null,
            onClose: vi.fn(),
            onApply,
            onBuildGradingPrompt: async () => ({ prompt: '自动批改提示', expectedQuestionIds: [question.id] }),
            onNotify: vi.fn(),
          }),
          dom.container,
        )

      renderAutoModal(new Map([[question.id, { gradingStatus: 'pending' }]]))
      await flushMicrotasks()
      dom.document.body.querySelector('button.ai')!.click()
      await flushMicrotasks()
      await flushMicrotasks()
      await flushMicrotasks()
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(typeof resolveFetch).toBe('function')

      renderAutoModal(new Map([[question.id, { gradingStatus: 'self', selfGradedAt: 400 }]]))
      resolveFetch(jsonResponse({ choices: [{ message: { content: payload }, finish_reason: 'stop' }] }))
      await flushMicrotasks()
      await flushMicrotasks()
      await flushMicrotasks()
      dom.document.body.querySelector('button.summarySubmit')!.click()

      expect(onApply).toHaveBeenCalledOnce()
      expect(onApply.mock.calls[0]?.[1].gradingVersionSnapshot?.versionsByQuestionId.get(question.id)).toBe(
        pendingVersion,
      )
    } finally {
      dom.teardown()
    }
  })
})
