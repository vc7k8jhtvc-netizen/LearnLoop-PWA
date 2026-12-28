import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownContent } from '../components/MarkdownContent'
import { AiAssistantModal } from '../components/practice/AiAssistantModal'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import {
  AI_MAX_FOLLOW_UP_HISTORY_CHARS,
  AI_MAX_FOLLOW_UP_HISTORY_MESSAGES,
  AI_MAX_INPUT_CHARS,
  AI_TUTOR_PROMPT_BUDGET_CHARS,
} from '../lib/aiBudget'
import {
  AI_ALLOWED_ORIGINS,
  AI_CONFIG_KEY,
  AI_PROVIDER_PRESETS,
  AI_REASONING_EFFORT_OPTIONS,
  DEFAULT_AI_REASONING_EFFORT,
  DEFAULT_AI_SHOW_CITATIONS,
  DEFAULT_AI_TEMPERATURE,
  changeAiProvider,
  clearAiConfig,
  createEmptyAiConfig,
  isAiBaseUrlAllowedForProvider,
  isAiConfigReady,
  loadAiConfig,
  normalizeAiBaseUrl,
  sanitizeAiConfig,
  saveAiConfig,
  validateAiConfig,
  type AiConfig,
} from '../lib/aiConfig'
import { computeAnswerDigest } from '../lib/aiGradeBinding'
import {
  AiRequestError,
  getAiAssistantMaxTokens,
  getAiGradingMaxTokens,
  getAiRequestTimeoutMs,
  requestAiChat,
  testAiConnection,
} from '../lib/aiClient'
import { requestAiChatWithSearch } from '../lib/aiWebSearch'
import { DEEPSEEK_SEARCH_ENDPOINT } from '../lib/webSearchClient'
import {
  AI_DEEPSEEK_GRADING_SYSTEM_PROMPT,
  AI_GRADING_SYSTEM_PROMPT,
  AI_TUTOR_SYSTEM_PROMPT,
  buildAiFollowUpMessages,
  buildAiQuestionPrompt,
} from '../lib/aiPrompts'
import { parseLatex } from '../lib/latex'
import { parseMarkdown, sanitizeMarkdownHref } from '../lib/markdown'
import type { ReviewEntry } from '../lib/prompt'
import type { KnowledgePoint, Question } from '../types'
import { flushMicrotasks, installMiniDom, MiniEvent, renderComponent } from './helpers/miniDom'

const { fakeIdb } = vi.hoisted(() => ({ fakeIdb: new Map<string, unknown>() }))

vi.mock('../lib/idbClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/idbClient')>('../lib/idbClient')
  return {
    ...actual,
    hasIndexedDb: () => true,
    idbGetRaw: async (key: string) => fakeIdb.get(key),
    idbPutRaw: async (key: string, value: unknown) => {
      fakeIdb.set(key, value)
    },
    idbDeleteRaw: async (key: string) => {
      fakeIdb.delete(key)
    },
  }
})

const ROOT = process.cwd()
const VALID_CONFIG: AiConfig = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: 'sk-test-secret-key',
  reasoningEffort: 'high',
  temperature: 0.3,
  showCitations: false,
  webSearchEnabled: false,
  searchApiKey: '',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('AI config validation and persistence', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps provider preset origins in sync with CSP and excludes wildcards', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8')
    expect(AI_ALLOWED_ORIGINS.length).toBe(AI_PROVIDER_PRESETS.length)
    for (const origin of AI_ALLOWED_ORIGINS) {
      expect(html).toContain(origin)
    }
    expect(html).toMatch(/connect-src[^;]*https:\/\/api\.deepseek\.com/)
    expect(html).not.toMatch(/connect-src[^;]*\*/)
    expect(html).not.toContain('unsafe-eval')
  })

  it('normalizes HTTPS base URLs and rejects unsafe or unsupported values', () => {
    expect(normalizeAiBaseUrl(' https://api.deepseek.com/v1/ ')).toBe('https://api.deepseek.com/v1')
    expect(normalizeAiBaseUrl('http://api.deepseek.com/v1')).toBeNull()
    expect(normalizeAiBaseUrl('https://user:pass@api.deepseek.com/v1')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1?x=1')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1#frag')).toBeNull()
    expect(normalizeAiBaseUrl('https://evil.example.com/v1')).not.toBeNull()
    expect(normalizeAiBaseUrl('javascript:alert(1)')).toBeNull()

    const validation = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://evil.example.com/v1' })
    expect(validation.ok).toBe(false)
    if (!validation.ok) expect(validation.error).toContain('域名')

    expect(isAiBaseUrlAllowedForProvider('deepseek', 'https://api.deepseek.com/custom/v2')).toBe(true)
    expect(isAiBaseUrlAllowedForProvider('deepseek', 'https://api.openai.com/v1')).toBe(false)
    const crossed = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://api.openai.com/v1' })
    expect(crossed.ok).toBe(false)
    if (!crossed.ok) expect(crossed.error).toContain('当前所选渠道')
    expect(
      isAiConfigReady({
        ...VALID_CONFIG,
        baseUrl: 'https://api.openai.com/v1',
      }),
    ).toBe(false)
  })

  it('validates key, model, and base URL and sanitizes stored fallbacks', () => {
    expect(validateAiConfig({ ...VALID_CONFIG, apiKey: '   ' }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, model: '' }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, reasoningEffort: 'turbo' }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, temperature: 2.1 }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, temperature: -0.1 }).ok).toBe(false)
    const ok = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://api.deepseek.com/v1/', apiKey: '  sk-a  ' })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.config.baseUrl).toBe('https://api.deepseek.com/v1')
      expect(ok.config.apiKey).toBe('sk-a')
      expect(ok.config.reasoningEffort).toBe('high')
      expect(ok.config.temperature).toBe(0.3)
      expect(ok.config.showCitations).toBe(false)
    }

    const fallback = sanitizeAiConfig({ provider: 'unknown', baseUrl: 'http://bad', model: '  ', apiKey: 123 })
    expect(fallback.provider).toBe('deepseek')
    expect(fallback.baseUrl).toBe('https://api.deepseek.com')
    expect(fallback.model).toBe('deepseek-flash')
    expect(fallback.apiKey).toBe('')
    expect(fallback.reasoningEffort).toBe(DEFAULT_AI_REASONING_EFFORT)
    expect(fallback.temperature).toBe(DEFAULT_AI_TEMPERATURE)
    expect(fallback.showCitations).toBe(DEFAULT_AI_SHOW_CITATIONS)
    const clamped = sanitizeAiConfig({ ...VALID_CONFIG, reasoningEffort: 'turbo', temperature: 9 })
    expect(clamped.reasoningEffort).toBe(DEFAULT_AI_REASONING_EFFORT)
    expect(clamped.temperature).toBe(2)
    expect(sanitizeAiConfig({ ...VALID_CONFIG, showCitations: true }).showCitations).toBe(true)
    expect(sanitizeAiConfig({ ...VALID_CONFIG, showCitations: 'yes' }).showCitations).toBe(false)
    const crossProviderSanitized = sanitizeAiConfig({
      ...VALID_CONFIG,
      provider: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'gpt-4o-mini',
    })
    expect(crossProviderSanitized).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    })
    expect(isAiConfigReady(fallback)).toBe(false)
  })

  it('clears the prior provider API key when switching channels', () => {
    const changed = changeAiProvider(VALID_CONFIG, 'openai')
    expect(changed).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: '',
    })
  })

  it('uses current DeepSeek defaults and migrates legacy stored DeepSeek config', async () => {
    expect(createEmptyAiConfig()).toMatchObject({
      provider: 'deepseek',
      reasoningEffort: 'high',
      temperature: 0.3,
      showCitations: false,
      webSearchEnabled: true,
      searchApiKey: '',
    })
    expect(AI_REASONING_EFFORT_OPTIONS.map((option) => option.id)).toEqual(['none', 'low', 'high', 'max'])
    const deepseekPreset = AI_PROVIDER_PRESETS.find((item) => item.id === 'deepseek')
    expect(deepseekPreset).toMatchObject({
      baseUrl: 'https://api.deepseek.com',
      defaultModel: 'deepseek-flash',
    })

    const legacy = {
      provider: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-legacy-key',
    }
    const migrated = {
      provider: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      apiKey: 'sk-legacy-key',
      reasoningEffort: DEFAULT_AI_REASONING_EFFORT,
      temperature: DEFAULT_AI_TEMPERATURE,
      showCitations: DEFAULT_AI_SHOW_CITATIONS,
      webSearchEnabled: true,
      searchApiKey: '',
    }
    expect(sanitizeAiConfig(legacy)).toEqual(migrated)

    fakeIdb.set(AI_CONFIG_KEY, { __v: 1, revision: 1, savedAt: 1, data: legacy })
    expect(await loadAiConfig()).toEqual(migrated)
  })

  it('stores only sanitized config in IndexedDB ai-config-v1 with schemaVersion 2 and clears it completely', async () => {
    expect(await loadAiConfig()).toEqual(createEmptyAiConfig())
    const saved = await saveAiConfig({ ...VALID_CONFIG, apiKey: '  sk-test-secret-key  ' })
    expect(saved.apiKey).toBe('sk-test-secret-key')
    expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(true)
    const raw = fakeIdb.get(AI_CONFIG_KEY) as { data: AiConfig; revision: number; schemaVersion?: number }
    expect(raw.data).toEqual(VALID_CONFIG)
    expect(raw.schemaVersion).toBe(2)
    expect(raw.revision).toBeGreaterThanOrEqual(1)
    expect(await loadAiConfig()).toEqual(VALID_CONFIG)

    // Explicitly saved DeepSeek /v1 baseUrl & deepseek-chat / deepseek-reasoner survive reload intact
    const explicitDeepSeek: AiConfig = {
      ...VALID_CONFIG,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner',
    }
    await saveAiConfig(explicitDeepSeek)
    const secondRaw = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; schemaVersion?: number }
    expect(secondRaw.schemaVersion).toBe(2)
    expect(secondRaw.revision).toBeGreaterThan(raw.revision)
    expect(await loadAiConfig()).toEqual(explicitDeepSeek)

    // Serialized FIFO queue ensures a save followed immediately by clear leaves no stale entry
    await Promise.all([saveAiConfig(VALID_CONFIG), clearAiConfig()])
    expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
    expect(await loadAiConfig()).toEqual(createEmptyAiConfig())
  })

  it('keeps web citation display off by default and persists an explicit opt-in', async () => {
    expect(DEFAULT_AI_SHOW_CITATIONS).toBe(false)
    const validated = validateAiConfig({ ...VALID_CONFIG, showCitations: true })
    expect(validated.ok).toBe(true)
    if (validated.ok) expect(validated.config.showCitations).toBe(true)
    expect(validateAiConfig({ ...VALID_CONFIG, showCitations: 'yes' }).ok).toBe(false)
    const searchConfig = validateAiConfig({
      ...VALID_CONFIG,
      webSearchEnabled: true,
      searchApiKey: 'sk-search-key',
    })
    expect(searchConfig.ok).toBe(true)
    if (searchConfig.ok) {
      expect(searchConfig.config.webSearchEnabled).toBe(true)
      expect(searchConfig.config.searchApiKey).toBe('sk-search-key')
    }
    expect(validateAiConfig({ ...VALID_CONFIG, webSearchEnabled: 'yes' }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, searchApiKey: 'sk-搜索' }).ok).toBe(false)

    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    expect((await loadAiConfig()).showCitations).toBe(true)
  })

  it('documents that AI credentials stay out of backups and cloud sync', () => {
    const security = fs.readFileSync(path.join(ROOT, 'docs/SECURITY.md'), 'utf-8')
    expect(security).toContain('ai-config-v1')
    expect(security).toContain('AI')
    const recovery = fs.readFileSync(path.join(ROOT, 'src/lib/storageRecovery.ts'), 'utf-8')
    expect(recovery).not.toContain('ai-config-v1')
    expect(recovery).not.toContain('loadAiConfig')
  })
})

describe('AI client request handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sends an OpenAI-compatible chat request with no cookies or referrer', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer sk-test-secret-key')
      expect(init?.credentials).toBe('omit')
      expect(init?.referrerPolicy).toBe('no-referrer')
      const body = JSON.parse(String(init?.body)) as {
        model: string
        messages: Array<{ role: string; content: string }>
        stream: boolean
        max_tokens: number
        temperature?: number
        reasoning_effort: string
        response_format: { type: string }
      }
      expect(body.model).toBe('deepseek-flash')
      expect(body.messages[0]).toEqual({ role: 'user', content: '讲解这道题' })
      expect(body.stream).toBe(false)
      expect(body.max_tokens).toBe(400)
      expect(body.temperature).toBeUndefined()
      expect(body.reasoning_effort).toBe('low')
      expect(body.response_format).toEqual({ type: 'json_object' })
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '  这是讲解正文  ' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      })
    })

    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: '讲解这道题' }], {
      maxTokens: 400,
      reasoningEffort: 'low',
      responseFormat: { type: 'json_object' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/chat/completions')
    expect(result).toEqual({
      text: '这是讲解正文',
      model: 'deepseek-flash',
      finishReason: 'stop',
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
    })
  })

  it('refuses to route a retained key to another provider origin', async () => {
    const fetchMock = vi.fn()
    await expect(
      requestAiChat(
        { ...VALID_CONFIG, baseUrl: 'https://api.openai.com/v1' },
        [{ role: 'user', content: '不要发送密钥' }],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ code: 'not_configured' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('applies configured DeepSeek thinking depth and temperature rules', async () => {
    const requests: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return jsonResponse({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    })

    await requestAiChat(
      { ...VALID_CONFIG, reasoningEffort: 'high', temperature: 0.7 },
      [{ role: 'user', content: 'hi' }],
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )
    await requestAiChat(
      { ...VALID_CONFIG, reasoningEffort: 'none', temperature: 0.7 },
      [{ role: 'user', content: 'hi' }],
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )

    expect(requests[0].reasoning_effort).toBe('high')
    expect(requests[0]).not.toHaveProperty('temperature')
    expect(requests[1].reasoning_effort).toBe('none')
    expect(requests[1].temperature).toBe(0.7)
  })

  it('does not attach provider-specific search tools to ordinary model requests', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return jsonResponse({ choices: [{ message: { content: '正常回答' }, finish_reason: 'stop' }] })
    })
    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: '解释这道题' }], {
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(result.text).toBe('正常回答')
    expect(bodies[0]).not.toHaveProperty('tools')
    expect(bodies[0]).not.toHaveProperty('thinking')
    expect(bodies[0]).not.toHaveProperty('safety_check')
  })

  it('lets the model request search and then resumes with DeepSeek Search results', async () => {
    const modelBodies: Array<{ messages: Array<{ role: string; content: string }>; [key: string]: unknown }> = []
    const seenUrls: string[] = []
    const modelFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seenUrls.push(String(url))
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>
        [key: string]: unknown
      }
      modelBodies.push(body)
      if (modelBodies.length === 1) {
        return jsonResponse({
          choices: [
            {
              message: { content: '<learnloop_web_search>现行 建筑设计防火规范 防火分区</learnloop_web_search>' },
              finish_reason: 'stop',
            },
          ],
        })
      }
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '根据联网核实，应按现行规范核定。' }, finish_reason: 'stop' }],
      })
    })
    const searchFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seenUrls.push(String(url))
      expect(url).toBe(DEEPSEEK_SEARCH_ENDPOINT)
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-secret-key')
      expect(JSON.parse(String(init?.body))).toMatchObject({
        query: '现行 建筑设计防火规范 防火分区',
        count: 5,
        need_content: false,
      })
      return jsonResponse({
        results: [
          {
            title: '住房和城乡建设部',
            url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
            summary: '现行规范查询结果摘要。',
            site_name: '住房和城乡建设部',
            authority: 4,
          },
        ],
      })
    })

    const result = await requestAiChatWithSearch(
      { ...VALID_CONFIG, webSearchEnabled: true },
      [
        { role: 'system', content: '系统提示' },
        { role: 'user', content: '请核实这道题的依据' },
      ],
      {
        webSearch: true,
        fetchImpl: modelFetch as unknown as typeof fetch,
        searchFetchImpl: searchFetch as unknown as typeof fetch,
      },
    )

    expect(seenUrls).toEqual([
      'https://api.deepseek.com/chat/completions',
      DEEPSEEK_SEARCH_ENDPOINT,
      'https://api.deepseek.com/chat/completions',
    ])
    expect(modelBodies[0].messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('独立联网搜索协议') })]),
    )
    expect(modelBodies[0]).not.toHaveProperty('tools')
    expect(modelBodies[1].messages[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining('独立联网搜索结果'),
    })
    expect(modelBodies[1].messages[0]).toMatchObject({
      content: expect.stringContaining('现行规范查询结果摘要'),
    })
    expect(result.text).toBe('根据联网核实，应按现行规范核定。')
    expect(result.webSearchUsed).toBe(true)
    expect(result.citations).toEqual([
      { url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/', title: '住房和城乡建设部' },
    ])
    expect(searchFetch).toHaveBeenCalledTimes(1)
  })

  it('does not search when the model answers directly', async () => {
    const modelFetch = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '无需联网即可回答。' }, finish_reason: 'stop' }] }),
    )
    const searchFetch = vi.fn()
    const result = await requestAiChatWithSearch(VALID_CONFIG, [{ role: 'user', content: '解释这道题' }], {
      webSearch: true,
      fetchImpl: modelFetch as unknown as typeof fetch,
      searchFetchImpl: searchFetch as unknown as typeof fetch,
    })
    expect(result.text).toBe('无需联网即可回答。')
    expect(result.webSearchUsed).toBeUndefined()
    expect(result.citations).toBeUndefined()
    expect(modelFetch).toHaveBeenCalledTimes(1)
    expect(searchFetch).not.toHaveBeenCalled()
  })

  it('uses a dedicated search key for non-DeepSeek models and reports a missing key only when needed', async () => {
    const openAiConfig: AiConfig = {
      ...VALID_CONFIG,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-model-key',
      searchApiKey: 'sk-search-key',
    }
    const authHeaders: string[] = []
    const modelFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      authHeaders.push((init?.headers as Record<string, string>).Authorization)
      if (authHeaders.length === 1) {
        return jsonResponse({
          choices: [
            {
              message: { content: '<learnloop_web_search>最新规范</learnloop_web_search>' },
              finish_reason: 'stop',
            },
          ],
        })
      }
      return jsonResponse({ choices: [{ message: { content: '完成回答' }, finish_reason: 'stop' }] })
    })
    const searchFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      authHeaders.push((init?.headers as Record<string, string>).Authorization)
      return jsonResponse({ results: [] })
    })
    const result = await requestAiChatWithSearch(openAiConfig, [{ role: 'user', content: '最新要求是什么？' }], {
      webSearch: true,
      fetchImpl: modelFetch as unknown as typeof fetch,
      searchFetchImpl: searchFetch as unknown as typeof fetch,
    })
    expect(result.webSearchUsed).toBe(true)
    expect(authHeaders).toEqual(['Bearer sk-model-key', 'Bearer sk-search-key', 'Bearer sk-model-key'])

    const missingKeyConfig: AiConfig = { ...openAiConfig, searchApiKey: '' }
    const askFetch = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: '<learnloop_web_search>最新规范</learnloop_web_search>' },
            finish_reason: 'stop',
          },
        ],
      }),
    )
    await expect(
      requestAiChatWithSearch(missingKeyConfig, [{ role: 'user', content: '最新要求是什么？' }], {
        webSearch: true,
        fetchImpl: askFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'not_configured', message: expect.stringContaining('搜索 API Key') })
  })

  it('keeps search-independent timeout and response-format behavior', async () => {
    expect(getAiRequestTimeoutMs('none')).toBe(45_000)
    expect(getAiRequestTimeoutMs('high')).toBe(120_000)
    expect(getAiRequestTimeoutMs('max')).toBe(180_000)
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body.response_format).toEqual({ type: 'json_object' })
      return jsonResponse({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] })
    })
    await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      responseFormat: { type: 'json_object' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
  })
  it('sizes DeepSeek assistant and grading output by thinking depth', () => {
    expect(getAiAssistantMaxTokens('deepseek', 'none')).toBe(1400)
    expect(getAiAssistantMaxTokens('deepseek', 'low')).toBe(4096)
    expect(getAiAssistantMaxTokens('deepseek', 'high')).toBe(8192)
    expect(getAiAssistantMaxTokens('deepseek', 'max')).toBe(16_384)
    expect(getAiAssistantMaxTokens('openai', 'max')).toBe(1400)

    expect(getAiGradingMaxTokens('deepseek', 1)).toBe(2048)
    expect(getAiGradingMaxTokens('deepseek', 18)).toBe(19_456)
    expect(getAiGradingMaxTokens('deepseek', 100)).toBe(32_768)
    expect(getAiGradingMaxTokens('deepseek', 18, 'high')).toBe(28_672)
    expect(getAiGradingMaxTokens('deepseek', 18, 'max')).toBe(37_888)
    expect(getAiGradingMaxTokens('deepseek', 100, 'max')).toBe(131_072)
    expect(getAiGradingMaxTokens('openai', 1)).toBe(1800)
    expect(getAiGradingMaxTokens('openai', 4)).toBe(2400)
    expect(getAiGradingMaxTokens('openai', 18)).toBe(8000)
    expect(getAiGradingMaxTokens('moonshot', 100)).toBe(8192)
    expect(getAiGradingMaxTokens('qwen', Number.NaN)).toBe(1800)
  })

  it('maps authentication, rate limit, and network failures to safe errors without leaking the key', async () => {
    const unauthorized = vi.fn(async () =>
      jsonResponse({ error: { message: 'Incorrect API key provided: sk-test-secret-key' } }, 401),
    )
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: unauthorized as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' })
    try {
      await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: unauthorized as unknown as typeof fetch,
      })
    } catch (err) {
      expect(err).toBeInstanceOf(AiRequestError)
      expect((err as Error).message).not.toContain(VALID_CONFIG.apiKey)
    }

    const limited = vi.fn(async () =>
      jsonResponse({ error: { message: 'quota exceeded for sk-test-secret-key' } }, 429),
    )
    try {
      await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: limited as unknown as typeof fetch,
      })
      throw new Error('expected rejection')
    } catch (err) {
      expect((err as AiRequestError).code).toBe('rate_limited')
      expect((err as Error).message).not.toContain(VALID_CONFIG.apiKey)
      expect((err as Error).message).toContain('[redacted]')
    }

    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: offline as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'network' })
  })

  it('rejects unconfigured, empty, malformed, and truncated responses even when text is present', async () => {
    await expect(
      requestAiChat({ ...VALID_CONFIG, apiKey: '' }, [{ role: 'user', content: 'hi' }]),
    ).rejects.toMatchObject({ code: 'not_configured' })
    await expect(requestAiChat(VALID_CONFIG, [])).rejects.toMatchObject({ code: 'invalid_config' })
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response' })
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({ choices: [{ message: { content: '   ' } }] })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response' })
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: '', reasoning_content: '思考中' }, finish_reason: 'length' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow('token 上限')
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: '已经输出一半的讲解正文' }, finish_reason: 'length' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('token 上限') })
  })

  it('rejects oversized model input before issuing a request', async () => {
    const fetchMock = vi.fn()
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'x'.repeat(AI_MAX_INPUT_CHARS + 1) }], {
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'input_too_large' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('validates form values before testing a connection', async () => {
    await expect(testAiConnection({ ...VALID_CONFIG, baseUrl: 'http://bad' })).rejects.toMatchObject({
      code: 'invalid_config',
    })
  })

  it('rejects API keys containing whitespace, newlines, or non-ASCII characters', () => {
    for (const badKey of ['sk-key with space', 'sk-key\nline2', 'sk-密钥123', 'sk-key\u200b']) {
      expect(validateAiConfig({ ...VALID_CONFIG, apiKey: badKey })).toEqual({
        ok: false,
        error: 'API Key 包含空格、换行或非 ASCII 字符，请重新粘贴',
      })
      expect(isAiConfigReady({ ...VALID_CONFIG, apiKey: badKey })).toBe(false)
    }
  })

  it('normalizes trailing slash on baseUrl before calling chat/completions', async () => {
    let requestedUrl = ''
    const fetchMock = vi.fn(async (url: string | URL) => {
      requestedUrl = String(url)
      return jsonResponse({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    })
    const result = await requestAiChat(
      { ...VALID_CONFIG, baseUrl: 'https://api.deepseek.com/' },
      [{ role: 'user', content: 'hi' }],
      { fetchImpl: fetchMock as typeof fetch },
    )
    expect(requestedUrl).toBe('https://api.deepseek.com/chat/completions')
    expect(result.text).toBe('OK')
  })

  it('uses non-thinking mode for the DeepSeek connection test and allows truncated non-empty probes', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        max_tokens: number
        temperature: number
        reasoning_effort: string
      }
      expect(body.max_tokens).toBe(32)
      expect(body.temperature).toBe(0)
      expect(body.reasoning_effort).toBe('none')
      return jsonResponse({ choices: [{ message: { content: 'OK' }, finish_reason: 'length' }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await testAiConnection({ ...VALID_CONFIG, reasoningEffort: 'max', temperature: 1.2 })
    expect(result.text).toBe('OK')
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

describe('AI prompt construction', () => {
  const question: Question = {
    id: 900001,
    canonicalId: 900001,
    sourceKey: 'fire_technical:2026:1',
    year: '2026',
    questionNo: 1,
    sourceLabel: '2026 年真题 · 第1题',
    type: 'single_choice',
    stem: '关于防火分区面积的说法，正确的是？',
    options: [
      { id: 'A', text: '选项 A' },
      { id: 'B', text: '选项 B' },
    ],
    correctOptionIds: ['A'],
    explanation: '依据规范条文。',
    kpIds: [1],
  }
  const kp: KnowledgePoint = {
    id: 1,
    code: '1.1',
    title: '防火分区',
    kind: 'section',
    group: '建筑防火',
    sourceTitle: '2026 教材精讲班',
    pageStart: 10,
    pageEnd: 12,
  }
  const entry: ReviewEntry = {
    index: 2,
    question,
    selected: ['B'],
    outcome: 'wrong',
    earnedScore: 0,
    maxScore: 1,
    note: '我混淆了设自喷后的面积折减',
    reviewNote: '复盘补记',
    mistakeAnnotation: { reasons: ['concept_confused'], note: '概念混淆', updatedAt: 1 },
    historyStat: {
      canonicalId: 900001,
      attemptCount: 2,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 2,
      consecutiveCorrect: 0,
      reviewStage: 'wrong',
      isDueForReview: false,
      hasWrong: true,
      hasOmission: false,
    },
  }

  it('builds explain and mistake prompts with question context, notes, and untrusted-input guards', () => {
    const explain = buildAiQuestionPrompt({
      mode: 'explain',
      subjectName: '消防安全技术实务',
      runTitle: '2026 真题',
      entry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(explain).toContain('关于防火分区面积的说法')
    expect(explain).toContain('我的作答')
    expect(explain).toContain('我混淆了设自喷后的面积折减')
    expect(explain).toContain('题眼与考点')
    expect(explain).toContain('防火分区（P10–P12）')

    const mistake = buildAiQuestionPrompt({
      mode: 'mistake',
      subjectName: '消防安全技术实务',
      runTitle: '2026 真题',
      entry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(mistake).toContain('任务：错因归纳')
    expect(mistake).toContain('概念混淆')
    expect(mistake).toContain('复盘补记')
    expect(mistake).toContain('1 道口头追问')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不可信输入')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('自行决定是否请求检索')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('联网搜索返回的网页内容')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不要编造条文号、数据、链接或来源')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不要输出 LaTeX 命令')
    expect(AI_GRADING_SYSTEM_PROMPT).toContain('runId')
    expect(AI_GRADING_SYSTEM_PROMPT).toContain('answerDigest')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('每个题目块')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('合法 JSON 对象')
  })

  it('bounds oversized tutor prompts while preserving the question, answer excerpt, and instructions', () => {
    const hugeQuestion: Question = {
      ...question,
      id: 900099,
      canonicalId: 900099,
      type: 'short_answer',
      stem: '题'.repeat(10_000),
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参'.repeat(20_000),
      rubric: [{ id: 'r1', text: '要'.repeat(5_000), score: 4 }],
      explanation: '解'.repeat(30_000),
    }
    const hugeEntry: ReviewEntry = {
      ...entry,
      question: hugeQuestion,
      selected: [],
      maxScore: 4,
      textAnswer: '答'.repeat(50_000),
      note: '笔'.repeat(12_000),
      reviewNote: '复'.repeat(12_000),
      mistakeAnnotation: { reasons: ['concept_unclear'], note: '注'.repeat(5_000), updatedAt: 1 },
    }
    const prompt = buildAiQuestionPrompt({
      mode: 'explain',
      subjectName: '消防安全案例分析',
      runTitle: '超长输入测试',
      entry: hugeEntry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(prompt.length).toBeLessThanOrEqual(AI_TUTOR_PROMPT_BUDGET_CHARS)
    expect(prompt).toContain('答'.repeat(1_000))
    expect(prompt).not.toContain('答'.repeat(20_001))
    expect(prompt).toContain('题眼与考点')
    expect(prompt).toContain('…')
  })

  it('fails closed when fixed question fields alone exceed the tutor prompt budget', () => {
    const overflowQuestion: Question = {
      ...question,
      id: 900098,
      canonicalId: 900098,
      type: 'single_choice',
      stem: '题'.repeat(4_000),
      options: Array.from({ length: 50 }, (_, index) => ({
        id: `O${index}`,
        text: `选项${index}${'选'.repeat(600)}`,
      })),
      correctOptionIds: ['O0'],
      explanation: '解'.repeat(6_000),
    }
    expect(() =>
      buildAiQuestionPrompt({
        mode: 'explain',
        subjectName: '消防安全技术实务',
        runTitle: '超长元信息测试',
        entry: { ...entry, question: overflowQuestion, textAnswer: '', note: '' },
        kpById: new Map([[kp.id, kp]]),
      }),
    ).toThrow(/安全预算/)
  })

  it('builds multi-turn follow-up messages with the original question context and history', () => {
    const history = [
      { role: 'user' as const, content: '第一轮追问' },
      { role: 'assistant' as const, content: '第一轮回复' },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialAnswer: '初始讲解',
      history,
      question: '第二轮追问',
    })
    expect(messages).toEqual([
      { role: 'system', content: '系统提示' },
      { role: 'user', content: '原始题目上下文' },
      { role: 'assistant', content: '初始讲解' },
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复' },
      { role: 'user', content: '第二轮追问' },
    ])
    expect(history).toEqual([
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复' },
    ])
  })

  it('bounds long follow-up histories while retaining the newest turns', () => {
    const history = Array.from({ length: 40 }, (_, index) => [
      { role: 'user' as const, content: `问题${index}-${'u'.repeat(1_000)}` },
      { role: 'assistant' as const, content: `回复${index}-${'a'.repeat(1_000)}` },
    ]).flat()
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系'.repeat(5_000),
      initialPrompt: '题'.repeat(40_000),
      initialAnswer: '答'.repeat(30_000),
      history,
      question: '问'.repeat(5_000),
    })
    expect(messages.length).toBeLessThanOrEqual(3 + AI_MAX_FOLLOW_UP_HISTORY_MESSAGES + 1)
    expect(messages.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(AI_MAX_INPUT_CHARS)
    const historyMessages = messages.slice(3, -1)
    expect(historyMessages.length).toBeGreaterThan(0)
    expect(historyMessages.length).toBeLessThanOrEqual(AI_MAX_FOLLOW_UP_HISTORY_MESSAGES)
    expect(historyMessages.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(
      AI_MAX_FOLLOW_UP_HISTORY_CHARS,
    )
    expect(messages.map((message) => message.content).join('\n')).toContain('回复39-')
    expect(messages.map((message) => message.content).join('\n')).not.toContain('问题0-')
  })
})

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
    expect(card).toContain("form.provider === 'deepseek'")
    expect(card).toContain('id="ai-web-search-enabled"')
    expect(card).toContain('form.webSearchEnabled')
    expect(card).toContain('id="ai-search-api-key"')
    expect(card).toContain('form.searchApiKey')
    expect(card).toContain('DeepSeek Search API')
    expect(card).toContain('模型判断题目确实需要核实现行规范')
    expect(card).toContain('id="ai-show-citations"')
    expect(card).toContain('form.showCitations')
    expect(card).toContain('在回复下方显示参考来源')
    expect(card).toContain('默认关闭')
    expect(card).toContain('独立联网搜索链路')
    expect(card).not.toContain("'保存配置'")
    expect(card).not.toContain("'测试连接'")
    const panel = read('src/components/practice/ResultExplanationPanel.tsx')
    expect(panel).toContain('onOpenAiAssistant')
    expect(panel).toContain('AI 讲解')
    const importModal = read('src/components/practice/AiGradeImportModal.tsx')
    expect(importModal).toContain('onBuildGradingPrompt')
    expect(importModal).toContain('findMissingAiGradeQuestionIds')
    expect(importModal).toContain('aiAutoGradeIncomplete')
    expect(importModal).toContain("responseFormat: { type: 'json_object'")
    expect(importModal).toContain('config.reasoningEffort')
    expect(importModal).not.toContain("reasoningEffort: 'low'")
    expect(importModal).not.toContain('webSearch')
    expect(importModal).toContain('AI 自动批改')
    expect(importModal).toContain('buildAiGradingSystemPrompt')
    expect(importModal).toContain('buildAiDeepSeekGradingSystemPrompt')
    expect(importModal).toContain('subjectName')
    const assistantModal = read('src/components/practice/AiAssistantModal.tsx')
    const assistantConversation = read('src/components/practice/AiAssistantConversation.tsx')
    expect(assistantModal).toContain('getAiAssistantMaxTokens')
    expect(assistantModal).toContain('buildAiFollowUpMessages')
    expect(assistantModal).toContain('ai-assistant-follow-up-input')
    expect(assistantConversation).toContain('aiAssistantUserMessage')
    expect(assistantModal).toContain('followUpDrafts')
    expect(assistantModal).toContain('MAX_FOLLOW_UP_CHARS')
    expect(assistantModal).toContain('requestAiChatWithSearch')
    expect(assistantModal).toContain('webSearch: useWebSearch')
    expect(assistantModal).toContain('id="ai-assistant-web-search"')
    expect(assistantModal).toContain('webSearchEnabled')
    expect(assistantConversation).toContain('webSearchEnabled')
    expect(assistantConversation).toContain('AiCitationList')
    expect(assistantConversation).toContain('已联网检索')
    expect(assistantModal).toContain('showCitations')
    expect(assistantModal).toContain('参考来源默认不展示')
    const practiceView = read('src/components/PracticeView.tsx')
    const practiceOverlays = read('src/components/practice/PracticeOverlays.tsx')
    const promptActions = read('src/components/practice/usePracticePromptActions.ts')
    expect(practiceView).toContain('<PracticeOverlays')
    expect(practiceView).toContain('aiAssistantMounted={aiAssistantMounted}')
    expect(practiceOverlays).toContain('AiAssistantModal')
    expect(practiceOverlays).toContain('open={aiAssistantState.open}')
    expect(promptActions).toContain('buildGradingPrompt')
    expect(promptActions).toContain('buildSingleAiPrompt')

    // 旧版 AI 复盘复制入口已彻底删除，仅保留站内直连 AI 与判分 JSON 回填
    expect(settingsView).not.toContain('PromptTemplateCard')
    expect(settingsView).not.toContain('settings-review')
    for (const removedFile of [
      'src/components/home/homeReviewExport.ts',
      'src/components/practice/practiceReviewCopy.ts',
      'src/components/settings/PromptTemplateCard.tsx',
    ]) {
      expect(fs.existsSync(path.join(ROOT, removedFile))).toBe(false)
    }
    expect(read('src/components/practice/SettledOverviewCard.tsx')).not.toContain('onCopyReviewScope')
    expect(read('src/components/practice/ResultExplanationPanel.tsx')).not.toContain('onCopySingleReview')
    expect(read('src/components/practice/PracticeHeaderBar.tsx')).not.toContain('onCopyWrongReview')
    expect(read('src/components/practice/QuestionReadingCard.tsx')).not.toContain('onCopyReview')
    expect(read('src/components/practice/PracticeMobileDockAndDrawer.tsx')).not.toContain('onCopyDockSettledReview')
    expect(read('src/components/practice/AiGradeImportModal.tsx')).not.toContain('onCopyGradingPrompt')
    expect(read('src/components/HomeView.tsx')).not.toContain('copyQuestionsForReview')
    expect(read('src/components/home/WrongBankTab.tsx')).not.toContain('复制 AI 复盘')
    expect(read('src/components/home/search/SearchControlsPanel.tsx')).not.toContain('复制 AI 横向复盘')
    expect(read('src/components/HistoryView.tsx')).not.toContain('handleCopyWrong')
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
      await flushMicrotasks()
      expect(requests).toHaveLength(3)
      expect(dom.document.body.textContent).toContain('重新生成内容')
      expect(dom.document.body.textContent).not.toContain('为什么 B 选项不对？')
      expect(dom.document.body.textContent).not.toContain('追问回复内容')
    } finally {
      dom.teardown()
    }
  })

  it('lets the model request search on demand and renders search citations across follow-ups', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true, webSearchEnabled: true })
    const modelRequests: Array<{ messages: Array<{ role: string; content: string }>; [key: string]: unknown }> = []
    const searchRequests: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (String(url) === DEEPSEEK_SEARCH_ENDPOINT) {
        searchRequests.push(body)
        const query = String(body.query)
        return jsonResponse({
          results: [
            {
              title: query.includes('补充') ? '中国政府网' : '住房和城乡建设部',
              url: query.includes('补充')
                ? 'https://www.gov.cn/zhengce/'
                : 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
              summary: query.includes('补充') ? '补充官方依据摘要。' : '现行规范查询结果摘要。',
            },
          ],
        })
      }
      modelRequests.push(body as { messages: Array<{ role: string; content: string }>; [key: string]: unknown })
      const call = modelRequests.length
      if (call === 1) {
        return jsonResponse({
          choices: [
            {
              message: { content: '<learnloop_web_search>现行规范 防火分区</learnloop_web_search>' },
              finish_reason: 'stop',
            },
          ],
        })
      }
      if (call === 2) {
        return jsonResponse({
          model: 'deepseek-flash',
          choices: [
            { message: { content: '根据联网核实的现行规范，防火分区面积应按规范核定。' }, finish_reason: 'stop' },
          ],
        })
      }
      if (call === 3) {
        return jsonResponse({
          choices: [
            {
              message: { content: '<learnloop_web_search>官方 补充依据</learnloop_web_search>' },
              finish_reason: 'stop',
            },
          ],
        })
      }
      if (call === 4) {
        return jsonResponse({
          model: 'deepseek-flash',
          choices: [{ message: { content: '追问也核对了另一份官方来源。' }, finish_reason: 'stop' }],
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

      expect(modelRequests).toHaveLength(2)
      expect(searchRequests).toHaveLength(1)
      expect(modelRequests[0]).not.toHaveProperty('tools')
      expect(modelRequests[0].messages[0].content).toContain('独立联网搜索协议')
      expect(modelRequests[1].messages[0].content).toContain('独立联网搜索结果')
      expect(dom.document.body.textContent).toContain('根据联网核实的现行规范')
      expect(dom.document.body.textContent).toContain('已联网检索')
      expect(dom.document.body.querySelectorAll('.aiAssistantSources')).toHaveLength(1)
      const initialLinks = dom.document.body.querySelectorAll('.aiAssistantSources a')
      expect(initialLinks).toHaveLength(1)
      expect(initialLinks[0].getAttribute('href')).toBe('https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/')
      expect(initialLinks[0].getAttribute('target')).toBe('_blank')
      expect(initialLinks[0].getAttribute('rel')).toContain('noopener')

      await sendFollowUp('还有别的依据吗？')
      expect(modelRequests).toHaveLength(4)
      expect(searchRequests).toHaveLength(2)
      expect(dom.document.body.textContent).toContain('追问也核对了另一份官方来源')
      expect(dom.document.body.querySelectorAll('.aiAssistantSources')).toHaveLength(2)
      expect(
        dom.document.body.querySelectorAll('.aiAssistantSources a').map((link) => link.getAttribute('href')),
      ).toEqual(['https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/', 'https://www.gov.cn/zhengce/'])

      await sendFollowUp('再进一步说明。')
      expect(modelRequests).toHaveLength(5)
      expect(searchRequests).toHaveLength(2)
      expect(dom.document.body.textContent).toContain('第二轮追问无需继续搜索')
      expect(dom.document.body.querySelectorAll('.aiAssistantSearchBadge')).toHaveLength(2)
    } finally {
      dom.teardown()
    }
  })

  it('hides search citations by default while still reporting model-requested searches', async () => {
    await saveAiConfig({ ...VALID_CONFIG, webSearchEnabled: true, showCitations: false })
    const modelRequests: Array<Record<string, unknown>> = []
    const searchRequests: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (String(url) === DEEPSEEK_SEARCH_ENDPOINT) {
        searchRequests.push(body)
        return jsonResponse({
          results: [
            {
              title: '住房和城乡建设部',
              url: 'https://www.mohurd.gov.cn/gongkai/',
              summary: '官方公开摘要。',
            },
          ],
        })
      }
      modelRequests.push(body)
      if (modelRequests.length === 1 || modelRequests.length === 3) {
        return jsonResponse({
          choices: [
            { message: { content: '<learnloop_web_search>现行依据</learnloop_web_search>' }, finish_reason: 'stop' },
          ],
        })
      }
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [
          {
            message: {
              content: modelRequests.length === 2 ? '默认隐藏来源时仍会按需联网。' : '追问检索了新的来源但同样隐藏。',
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

      expect(modelRequests).toHaveLength(2)
      expect(searchRequests).toHaveLength(1)
      expect(dom.document.body.textContent).toContain('默认隐藏来源时仍会按需联网')
      expect(dom.document.body.textContent).toContain('已联网检索')
      expect(dom.document.body.textContent).toContain('参考来源默认不展示')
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

      expect(modelRequests).toHaveLength(4)
      expect(searchRequests).toHaveLength(2)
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
})

describe('AI Markdown rendering', () => {
  const NL = String.fromCharCode(10)

  it('parses headings, nested lists, emphasis, inline code, fenced code, and tables', () => {
    const source = [
      '## 1. 题眼与考点',
      '',
      '- **真正考的是**：燃烧三要素',
      '  直接减少或消除这一要素。',
      '  - A 看着“极端”',
      '  - C 是常识',
      '- **关键限制词**：不包括',
      '',
      '1. 第一项',
      '2. 第二项',
      '',
      '```json',
      '{"a":1}',
      '```',
      '',
      '| 项目 | 数值 |',
      '| --- | --- |',
      '| **防火分区** | `3h` |',
    ].join(NL)

    const blocks = parseMarkdown(source)
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2 })
    const list = blocks[1]
    expect(list.type).toBe('list')
    if (list.type !== 'list') throw new Error('expected unordered list')
    expect(list.ordered).toBe(false)
    expect(list.items).toHaveLength(2)
    expect(list.items[0].children[0]).toMatchObject({ type: 'paragraph' })
    expect(list.items[0].children[1]).toMatchObject({ type: 'list', ordered: false })
    const firstParagraph = list.items[0].children[0]
    if (firstParagraph.type !== 'paragraph') throw new Error('expected item paragraph')
    expect(firstParagraph.children.some((node) => node.type === 'break')).toBe(true)
    const ordered = blocks[2]
    expect(ordered).toMatchObject({ type: 'list', ordered: true, start: 1 })
    if (ordered.type !== 'list') throw new Error('expected ordered list')
    expect(ordered.items).toHaveLength(2)
    expect(blocks[3]).toMatchObject({ type: 'code', lang: 'json', text: '{"a":1}' })
    const table = blocks[4]
    expect(table).toMatchObject({ type: 'table' })
    if (table.type !== 'table') throw new Error('expected table')
    expect(table.headers).toHaveLength(2)
    expect(table.rows).toHaveLength(1)
  })

  it('renders inline emphasis, code spans, safe links, and keeps unsafe links as text', () => {
    const blocks = parseMarkdown(
      '**加粗** 与 *斜体*、`code`、[安全](https://example.com/a?b=1) 和 [危险](javascript:alert(1))',
    )
    const paragraph = blocks[0]
    expect(paragraph.type).toBe('paragraph')
    if (paragraph.type !== 'paragraph') throw new Error('expected paragraph')
    expect(paragraph.children.some((node) => node.type === 'strong')).toBe(true)
    expect(paragraph.children.some((node) => node.type === 'emphasis')).toBe(true)
    expect(paragraph.children.some((node) => node.type === 'code')).toBe(true)
    const links = paragraph.children.filter((node) => node.type === 'link')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ type: 'link', href: 'https://example.com/a?b=1' })
    expect(paragraph.children.some((node) => node.type === 'text' && node.text.includes('[危险]'))).toBe(true)

    expect(sanitizeMarkdownHref('https://example.com/a')).toBe('https://example.com/a')
    expect(sanitizeMarkdownHref('mailto:study@example.com')).toBe('mailto:study@example.com')
    expect(sanitizeMarkdownHref('javascript:alert(1)')).toBeNull()
    expect(sanitizeMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull()
  })

  it('renders MarkdownContent as semantic DOM without interpreting raw HTML', () => {
    const dom = installMiniDom()
    try {
      renderComponent(
        h(MarkdownContent, {
          text: ['## 标题', '', '- **重点**：内容', '', '<img src=x onerror=alert(1)>'].join(NL),
        }),
        dom.container,
      )
      expect(dom.container.querySelector('h2')?.textContent).toBe('标题')
      expect(dom.container.querySelector('strong')?.textContent).toBe('重点')
      expect(dom.container.querySelector('li')).not.toBeNull()
      expect(dom.container.querySelector('img')).toBeNull()
      expect(dom.container.textContent).toContain('<img src=x onerror=alert(1)>')
    } finally {
      dom.teardown()
    }
  })

  it('keeps the AI modal wired to safe Markdown rendering with typography styles', () => {
    const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')
    const modal = read('src/components/practice/AiAssistantModal.tsx')
    const conversation = read('src/components/practice/AiAssistantConversation.tsx')
    expect(modal).toContain('AiAssistantConversation')
    expect(conversation).toContain('MarkdownContent')
    expect(conversation).toContain('className="aiAssistantResultText"')
    expect(modal).not.toContain('dangerouslySetInnerHTML')
    const css = read('src/styles/practice-ai.css')
    expect(css).toContain('.aiAssistantResultText h2')
    expect(css).toContain('.aiAssistantResultText ul')
    expect(css).toContain('.aiAssistantUserMessage')
    const userMessageRule = css.match(/\.aiAssistantUserMessage\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(userMessageRule).toContain('background: var(--brand-solid)')
    expect(userMessageRule).toContain('color: var(--brand-ink)')
    expect(userMessageRule).toContain('font-weight: 600')
    expect(userMessageRule).not.toMatch(/background:\s*var\(--brand\)/)
    expect(css).toContain('.aiAssistantChatInput')
    expect(css).toContain('.aiAssistantComposer')
    expect(css).toContain('.aiAssistantResultHead .aiAssistantSearchBadge')
    expect(css).toContain('.aiAssistantSources')
    expect(css).toContain('.aiAssistantSourcesList a')
    expect(css).toContain('white-space: normal')
  })

  it('prevents nested links, rejects credentialed URLs, parses trailing hashes linearly, and supports headingOffset (H3)', () => {
    expect(sanitizeMarkdownHref('https://user:pass@example.com/path')).toBeNull()
    const nested = parseMarkdown('[外层 [内层](https://example.com/inner)](https://example.com/outer)')
    const nestedPara = nested[0]
    expect(nestedPara?.type).toBe('paragraph')
    if (nestedPara?.type === 'paragraph') {
      const hasNestedLink = nestedPara.children.some(
        (node) => node.type === 'link' && node.children.some((child) => child.type === 'link'),
      )
      expect(hasNestedLink).toBe(false)
    }

    const hashes = parseMarkdown(`## 标题 ${'#'.repeat(5000)}`)
    expect(hashes[0]).toMatchObject({ type: 'heading', level: 2 })

    const brackets = parseMarkdown(`${'['.repeat(500)}plain`)
    expect(brackets[0]?.type).toBe('paragraph')

    const dom = installMiniDom()
    try {
      renderComponent(h(MarkdownContent, { text: '# 章节标题', headingOffset: 2 }), dom.container)
      expect(dom.container.querySelector('h3')?.textContent).toBe('章节标题')
      expect(dom.container.querySelector('h1')).toBeNull()
    } finally {
      dom.teardown()
    }
  })

  it('converts common LaTeX fragments into readable Unicode math runs', () => {
    const flatten = (runs: ReturnType<typeof parseLatex>): string =>
      runs
        .map((run) =>
          run.type === 'text'
            ? run.text
            : run.type === 'sub'
              ? `_{${flatten(run.children)}}`
              : `^{${flatten(run.children)}}`,
        )
        .join('')
    expect(flatten(parseLatex('R_{串}=R_A \\times R_B', { raw: true }))).toBe('R_{串}=R_{A} × R_{B}')
    expect(flatten(parseLatex('\\frac{R_A R_B}{R_A R_B + R_C R_D}'))).toBe('(R_{A} R_{B})/(R_{A} R_{B} + R_{C} R_{D})')
    expect(flatten(parseLatex('\\sqrt{x^2 + y^2} \\le \\frac{a}{b}'))).toBe('√(x^{2} + y^{2}) ≤ a/b')
    expect(flatten(parseLatex('90^\\circ \\pm 5^{\\circ} \\alpha'))).toBe('90° ± 5° α')
    expect(flatten(parseLatex('P(M)=1-(1-R_1)(1-R_2) \\approx 0.99', { raw: true }))).toBe(
      'P(M)=1-(1-R_{1})(1-R_{2}) ≈ 0.99',
    )
    expect(flatten(parseLatex('file_name and C:\\Users', { raw: true }))).toBe('file_name and C:\\Users')
    expect(flatten(parseLatex('\\text{串联} \\left( x \\right)'))).toBe('串联 ( x )')
  })

  it('parses inline/display dollar and backslash math while keeping currency as text', () => {
    const blocks = parseMarkdown(
      [
        '串联公式 $R_{串}=R_A \\times R_B$ 与 \\(x^2\\)',
        '',
        '$$',
        '\\frac{a}{b} = R',
        '$$',
        '',
        '价格 $100 和 $200 不变。',
        '',
        '直接写作 R_{串}=R_A \\times R_B',
      ].join(NL),
    )
    expect(blocks[0]).toMatchObject({ type: 'paragraph' })
    const first = blocks[0]
    if (first.type !== 'paragraph') throw new Error('expected paragraph')
    expect(first.children.filter((node) => node.type === 'math')).toHaveLength(2)
    expect(blocks[1]).toMatchObject({ type: 'math', text: '\\frac{a}{b} = R' })
    const currency = blocks[2]
    expect(currency).toMatchObject({ type: 'paragraph' })
    if (currency.type !== 'paragraph') throw new Error('expected paragraph')
    expect(currency.children.some((node) => node.type === 'math')).toBe(false)
    expect(currency.children.some((node) => node.type === 'text' && node.text.includes('$100'))).toBe(true)
    const rawMath = blocks[3]
    expect(rawMath).toMatchObject({ type: 'paragraph' })
    if (rawMath.type !== 'paragraph') throw new Error('expected paragraph')
    expect(rawMath.children).toEqual([{ type: 'math', text: '直接写作 R_{串}=R_A \\times R_B', raw: true }])
  })

  it('renders LaTeX formulas as sub/sup DOM instead of raw commands', () => {
    const dom = installMiniDom()
    try {
      renderComponent(
        h(MarkdownContent, {
          text: ['可靠度 (R_{串}=R_A \\times R_B)，且 $\\frac{a}{b}$', '', '$$\\sqrt{x^2}$$'].join(NL),
        }),
        dom.container,
      )
      expect(dom.container.querySelector('sub')?.textContent).toBe('串')
      expect(dom.container.querySelector('sup')?.textContent).toBe('2')
      expect(dom.container.textContent).toContain('×')
      expect(dom.container.textContent).toContain('√')
      expect(dom.container.querySelector('.aiMarkdownMathDisplay')).not.toBeNull()
      expect(dom.container.textContent).not.toContain('\\times')
      expect(dom.container.textContent).not.toContain('_{')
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

  it('blocks bad baseUrls, filters noisy JSON candidates, and rejects objective IDs in grade payloads (M4)', async () => {
    expect(normalizeAiBaseUrl('https://api.deepseek.com/%2e%2e')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1\\evil')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/../v1')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1\nevil')).toBeNull()

    const { extractJsonCandidates, parseAiGradePayload } = await import('../lib/aiGradeImport')
    const noisy = `${'参考[1] '.repeat(70)}{"runId":"r1","grades":[]}`
    const candidates = extractJsonCandidates(noisy)
    expect(candidates).toEqual(['{"runId":"r1","grades":[]}'])

    const subjective: Question = {
      id: 1001,
      canonicalId: 1001,
      sourceKey: 's|2026|1',
      year: '2026',
      questionNo: 1,
      sourceLabel: '主观1',
      type: 'short_answer',
      stem: '简述',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参考',
      rubric: [{ id: 'r1', text: '要点', score: 2 }],
      explanation: '解析',
      kpIds: [],
    }
    const objective: Question = {
      id: 1002,
      canonicalId: 1002,
      sourceKey: 's|2026|2',
      year: '2026',
      questionNo: 2,
      sourceLabel: '客观2',
      type: 'single_choice',
      stem: '单选',
      options: [{ id: 'A', text: 'A' }],
      correctOptionIds: ['A'],
      explanation: '解析',
      kpIds: [],
    }
    const parsed = parseAiGradePayload(
      JSON.stringify({
        runId: 'r1',
        grades: [{ questionId: 1002, rubricScores: { r1: 1 } }],
      }),
      [subjective, objective],
      {
        runId: 'r1',
        answerDigests: new Map([[1001, computeAnswerDigest('答')]]),
      },
    )
    expect(parsed.items).toHaveLength(0)
    expect(parsed.errors.some((err) => err.includes('1002'))).toBe(true)
  })
})
