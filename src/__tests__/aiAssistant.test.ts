import './aiAssistantUx.cases'
import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownContent } from '../components/MarkdownContent'
import { AiAssistantModal, type AiAssistantSessionSnapshot } from '../components/practice/AiAssistantModal'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import { AiAssistantSettingsCard } from '../components/settings/AiAssistantSettingsCard'
import {
  AI_MAX_FOLLOW_UP_HISTORY_CHARS,
  AI_MAX_FOLLOW_UP_HISTORY_MESSAGES,
  AI_MAX_INPUT_CHARS,
  AI_MAX_REQUEST_BODY_CHARS,
  AI_MAX_TOOL_STATE_CHARS,
  AI_TUTOR_PROMPT_BUDGET_CHARS,
} from '../lib/aiBudget'
import {
  AI_ALLOWED_ORIGINS,
  AI_CONFIG_KEY,
  AI_DEFAULT_BASE_URL,
  AI_DEFAULT_MODEL,
  AI_REASONING_EFFORT_OPTIONS,
  DEFAULT_AI_REASONING_EFFORT,
  DEFAULT_AI_SHOW_CITATIONS,
  DEFAULT_AI_TEMPERATURE,
  clearAiConfig,
  createEmptyAiConfig,
  isAiConfigReady,
  loadAiConfig,
  normalizeAiBaseUrl,
  sanitizeAiConfig,
  saveAiConfig,
  updateAiShowCitationsPreference,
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
import {
  AI_DEEPSEEK_GRADING_SYSTEM_PROMPT,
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
    idbUpdateRaw: async (key: string, update: (current: unknown) => unknown) => {
      const current = fakeIdb.get(key)
      const next = update(current)
      if (next === current) return
      if (next === undefined) fakeIdb.delete(key)
      else fakeIdb.set(key, next)
    },
    idbDeleteRaw: async (key: string) => {
      fakeIdb.delete(key)
    },
  }
})

const ROOT = process.cwd()
const VALID_CONFIG: AiConfig = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: 'sk-test-secret-key',
  reasoningEffort: 'high',
  temperature: 0.3,
  showCitations: false,
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushAllMicrotasks(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await flushMicrotasks()
}

describe('AI config validation and persistence', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the DeepSeek origin in sync with CSP and excludes wildcards', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8')
    expect(AI_ALLOWED_ORIGINS).toEqual(['https://api.deepseek.com'])
    for (const origin of AI_ALLOWED_ORIGINS) {
      expect(html).toContain(origin)
    }
    expect(html).toMatch(/connect-src[^;]*https:\/\/api\.deepseek\.com/)
    expect(html).not.toMatch(/connect-src[^;]*\*/)
    expect(html).not.toContain('unsafe-eval')
    expect(html).not.toMatch(/connect-src[^;]*(?:opencode|dashscope|moonshot|bigmodel|siliconflow|openai|openrouter)/)
  })

  it('normalizes HTTPS base URLs and rejects unsafe or non-DeepSeek values', () => {
    expect(normalizeAiBaseUrl(' https://api.deepseek.com/v1/ ')).toBe('https://api.deepseek.com/v1')
    expect(normalizeAiBaseUrl('http://api.deepseek.com/v1')).toBeNull()
    expect(normalizeAiBaseUrl('https://user:pass@api.deepseek.com/v1')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1?x=1')).toBeNull()
    expect(normalizeAiBaseUrl('https://api.deepseek.com/v1#frag')).toBeNull()
    expect(normalizeAiBaseUrl('https://evil.example.com/v1')).not.toBeNull()
    expect(normalizeAiBaseUrl('javascript:alert(1)')).toBeNull()

    const validation = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://evil.example.com/v1' })
    expect(validation.ok).toBe(false)
    if (!validation.ok) expect(validation.error).toContain('DeepSeek')

    const crossed = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://api.openai.com/v1' })
    expect(crossed.ok).toBe(false)
    if (!crossed.ok) expect(crossed.error).toContain('DeepSeek')
    expect(
      isAiConfigReady({
        ...VALID_CONFIG,
        baseUrl: 'https://api.openai.com/v1',
      }),
    ).toBe(false)
    const customPath = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://api.deepseek.com/custom/v2' })
    expect(customPath.ok).toBe(true)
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
    expect(fallback).toEqual(createEmptyAiConfig())
    expect(fallback.apiKey).toBe('')
    expect(fallback.reasoningEffort).toBe(DEFAULT_AI_REASONING_EFFORT)
    expect(fallback.temperature).toBe(DEFAULT_AI_TEMPERATURE)
    expect(fallback.showCitations).toBe(DEFAULT_AI_SHOW_CITATIONS)
    const clamped = sanitizeAiConfig({ ...VALID_CONFIG, reasoningEffort: 'turbo', temperature: 9 })
    expect(clamped.reasoningEffort).toBe(DEFAULT_AI_REASONING_EFFORT)
    expect(clamped.temperature).toBe(2)
    expect(sanitizeAiConfig({ ...VALID_CONFIG, showCitations: true }).showCitations).toBe(true)
    expect(sanitizeAiConfig({ ...VALID_CONFIG, showCitations: 'yes' }).showCitations).toBe(true)
    expect(sanitizeAiConfig({ ...VALID_CONFIG, showCitations: false }).showCitations).toBe(false)
    // Removed channels and standalone search fields never carry keys or into the new config
    const removedVendor = sanitizeAiConfig({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-other',
      webSearchEnabled: true,
      searchApiKey: 'sk-search',
    })
    expect(removedVendor).toEqual(createEmptyAiConfig())
    expect(sanitizeAiConfig({ ...VALID_CONFIG, webSearchEnabled: true, searchApiKey: 'sk-search' })).toEqual(
      VALID_CONFIG,
    )
    expect(isAiConfigReady(fallback)).toBe(false)
  })

  it('uses balanced DeepSeek defaults and migrates legacy stored config', async () => {
    expect(createEmptyAiConfig()).toEqual({
      baseUrl: AI_DEFAULT_BASE_URL,
      model: AI_DEFAULT_MODEL,
      apiKey: '',
      reasoningEffort: 'high',
      temperature: 0.3,
      showCitations: true,
    })
    expect(AI_REASONING_EFFORT_OPTIONS.map((option) => option.id)).toEqual(['none', 'low', 'high', 'max'])

    const legacy = {
      provider: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-legacy-key',
    }
    const migrated = {
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      apiKey: 'sk-legacy-key',
      reasoningEffort: DEFAULT_AI_REASONING_EFFORT,
      temperature: DEFAULT_AI_TEMPERATURE,
      showCitations: DEFAULT_AI_SHOW_CITATIONS,
    }
    expect(migrated.reasoningEffort).toBe('high')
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

  it('shows web citation sources by default and persists an explicit opt-out', async () => {
    expect(DEFAULT_AI_SHOW_CITATIONS).toBe(true)
    const validated = validateAiConfig({ ...VALID_CONFIG, showCitations: false })
    expect(validated.ok).toBe(true)
    if (validated.ok) expect(validated.config.showCitations).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, showCitations: 'yes' }).ok).toBe(false)

    await saveAiConfig({ ...VALID_CONFIG, showCitations: false })
    expect((await loadAiConfig()).showCitations).toBe(false)
  })

  it('atomically updates showCitations on the freshest config without resurrecting a cleared key', async () => {
    fakeIdb.delete(AI_CONFIG_KEY)
    expect(await updateAiShowCitationsPreference(false)).toBeNull()
    expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)

    fakeIdb.set(AI_CONFIG_KEY, {
      __v: 1,
      revision: 7,
      savedAt: 1,
      data: { ...VALID_CONFIG, apiKey: 'sk-rotated-key', showCitations: true },
      schemaVersion: 2,
    })
    const updated = await updateAiShowCitationsPreference(false)
    expect(updated).toMatchObject({ apiKey: 'sk-rotated-key', showCitations: false })
    const raw = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig; schemaVersion?: number }
    expect(raw.revision).toBeGreaterThan(7)
    expect(raw.data.apiKey).toBe('sk-rotated-key')
    expect(raw.data.showCitations).toBe(false)
    expect(raw.schemaVersion).toBe(2)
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

  it('sends image content parts with the DeepSeek vision request shape', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: unknown }>
      }
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: '请分析题目图片' },
        { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' } },
      ])
      return jsonResponse({ choices: [{ message: { content: '已读取题图' }, finish_reason: 'stop' }] })
    })

    const result = await requestAiChat(
      VALID_CONFIG,
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: '请分析题目图片' },
            { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' } },
          ],
        },
      ],
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )

    expect(result.text).toBe('已读取题图')
  })

  it('blocks image payloads for non-vision models while keeping text-only requests working (issue #42 P3-12)', async () => {
    const v4Config: AiConfig = { ...VALID_CONFIG, model: 'deepseek-v4-pro' }
    const fetchMock = vi.fn()
    await expect(
      requestAiChat(
        v4Config,
        [
          {
            role: 'user',
            content: [
              { type: 'text', text: '请分析题目图片' },
              { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' } },
            ],
          },
        ],
        { fetchImpl: fetchMock as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({
      code: 'invalid_config',
      message: expect.stringContaining('不支持图片输入'),
    })
    expect(fetchMock).not.toHaveBeenCalled()

    const textFetch = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '纯文字讲解' }, finish_reason: 'stop' }] }),
    )
    const result = await requestAiChat(v4Config, [{ role: 'user', content: '讲解这道题' }], {
      fetchImpl: textFetch as unknown as typeof fetch,
    })
    expect(result.text).toBe('纯文字讲解')
  })

  it('refuses to route a retained key outside DeepSeek', async () => {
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

  it('declares DeepSeek web search without forcing it and parses citations and tool state', async () => {
    const serverToolCalls = [
      {
        index: 0,
        reasoning_content: '需要核实现行规范条文。',
        calls: [
          {
            index: 0,
            id: 'srvtoolu_s_00_test',
            type: 'deepseek_web_search',
            kind: 'search',
            action: { type: 'search', queries: ['现行 建筑设计防火规范 防火分区'] },
            status: 'completed',
            sources: [
              {
                type: 'url',
                url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
                title: '住房和城乡建设部',
              },
            ],
          },
        ],
      },
    ]
    const annotation = {
      type: 'url_citation',
      url_citation: {
        url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
        title: '住房和城乡建设部',
        start_index: 0,
        end_index: 12,
      },
    }
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body.model).toBe('deepseek-flash')
      expect(body.tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(body.thinking).toEqual({ type: 'enabled' })
      expect(body.safety_check).toEqual({ level: 'high' })
      expect(body).not.toHaveProperty('tool_choice')
      expect(body).not.toHaveProperty('web_search_options')
      expect(body).not.toHaveProperty('forced_search')
      expect(body).not.toHaveProperty('response_format')
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [
          {
            message: {
              content: '根据现行规范，防火分区应按规范核定。',
              annotations: [
                annotation,
                { type: 'url_citation', url_citation: { url: 'javascript:alert(1)', title: '不安全来源' } },
              ],
              server_tool_calls: serverToolCalls,
            },
            finish_reason: 'stop',
          },
        ],
      })
    })

    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: '请核实这道题的依据' }], {
      webSearch: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(result.text).toBe('根据现行规范，防火分区应按规范核定。')
    expect(result.webSearchUsed).toBe(true)
    expect(result.serverToolCalls).toEqual(serverToolCalls)
    expect(result.citations).toEqual([
      {
        url: 'https://www.mohurd.gov.cn/gongkai/fdzdgknr/zqyj/',
        title: '住房和城乡建设部',
        startIndex: 0,
        endIndex: 12,
      },
    ])
  })

  it('lets DeepSeek skip search when the model decides it is unnecessary', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body.tools).toEqual([{ type: 'deepseek_web_search' }])
      expect(body).not.toHaveProperty('tool_choice')
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '这道题无需联网。' }, finish_reason: 'stop' }],
      })
    })
    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: '解释这道题' }], {
      webSearch: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(result.text).toBe('这道题无需联网。')
    expect(result.webSearchUsed).toBe(false)
    expect(result.citations).toBeUndefined()
    expect(result.serverToolCalls).toBeUndefined()
  })

  it('reserves longer time for search-enabled requests', () => {
    expect(getAiRequestTimeoutMs('none')).toBe(45_000)
    expect(getAiRequestTimeoutMs('none', true)).toBe(105_000)
    expect(getAiRequestTimeoutMs('high', true)).toBe(180_000)
    expect(getAiRequestTimeoutMs('max', true)).toBe(240_000)
  })

  it('rejects combining DeepSeek web search with JSON response mode', async () => {
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        webSearch: true,
        responseFormat: { type: 'json_object' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_config' })
  })

  it('sizes DeepSeek assistant and grading output by thinking depth', () => {
    expect(getAiAssistantMaxTokens('none')).toBe(1400)
    expect(getAiAssistantMaxTokens('low')).toBe(4096)
    expect(getAiAssistantMaxTokens('high')).toBe(8192)
    expect(getAiAssistantMaxTokens('max')).toBe(16_384)

    expect(getAiGradingMaxTokens(1)).toBe(2048)
    expect(getAiGradingMaxTokens(18)).toBe(19_456)
    expect(getAiGradingMaxTokens(100)).toBe(32_768)
    expect(getAiGradingMaxTokens(18, 'high')).toBe(28_672)
    expect(getAiGradingMaxTokens(18, 'max')).toBe(37_888)
    expect(getAiGradingMaxTokens(100, 'max')).toBe(131_072)
    expect(getAiGradingMaxTokens(Number.NaN)).toBe(2048)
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

    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [
              { message: { content: '已经输出一半的讲解正文' }, finish_reason: 'insufficient_system_resource' },
            ],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('系统资源暂时不足') })

    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: '' }, finish_reason: 'content_filter' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'bad_response',
      message: expect.stringMatching(/内容安全策略.*拒绝/),
    })

    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: '半截回复' }, finish_reason: 'aborted' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('中断') })

    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            error: { message: 'upstream boom sk-test-secret-key', type: 'server_error' },
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'bad_response',
      message: expect.stringMatching(/返回了错误.*\[redacted\]/),
    })

    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            error: { code: 'insufficient_system_resource', message: 'busy' },
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('服务资源暂时不足') })
  })

  it('rejects oversized input and serialized tool state before issuing a request', async () => {
    const fetchMock = vi.fn()
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'x'.repeat(AI_MAX_INPUT_CHARS + 1) }], {
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'input_too_large',
      message: expect.stringMatching(/已交卷作答不可修改.*分批批改或手动自评/),
    })
    const hugeToolState = [{ index: 0, payload: 't'.repeat(AI_MAX_REQUEST_BODY_CHARS) }]
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'assistant', content: 'ok', server_tool_calls: hugeToolState }], {
        webSearch: true,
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
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('自主决定是否联网检索')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('联网搜索返回的网页内容')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不要编造条文号、数据、链接或来源')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('简单 LaTeX')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('\\frac')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('runId')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('answerDigest')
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

  it('retains image content in the original user message for follow-up requests', () => {
    const imageParts = [
      { type: 'text' as const, text: '[题干图示：接线图]' },
      { type: 'image_url' as const, image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' as const } },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialImageParts: imageParts,
      initialAnswer: '初始讲解',
      history: [],
      question: '第二轮追问',
    })

    expect(messages[1]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '原始题目上下文' }, ...imageParts],
    })
  })

  it('passes DeepSeek server tool state through follow-up assistant turns', () => {
    const initialTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'search', status: 'completed' }],
      },
    ]
    const followUpTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'deep_search', status: 'completed' }],
      },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialAnswer: '初始讲解',
      initialServerToolCalls: initialTools,
      history: [
        { role: 'user', content: '第一轮追问' },
        { role: 'assistant', content: '第一轮回复', serverToolCalls: followUpTools },
      ],
      question: '第二轮追问',
    })
    expect(messages).toEqual([
      { role: 'system', content: '系统提示' },
      { role: 'user', content: '原始题目上下文' },
      { role: 'assistant', content: '初始讲解', serverToolCalls: initialTools },
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复', serverToolCalls: followUpTools },
      { role: 'user', content: '第二轮追问' },
    ])
  })

  it('bounds long follow-up histories and tool state while retaining the newest turns', () => {
    const history = Array.from({ length: 40 }, (_, index) => [
      { role: 'user' as const, content: `问题${index}-${'u'.repeat(1_000)}` },
      {
        role: 'assistant' as const,
        content: `回复${index}-${'a'.repeat(1_000)}`,
        serverToolCalls: [{ index, payload: 't'.repeat(1_000) }],
      },
    ]).flat()
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系'.repeat(5_000),
      initialPrompt: '题'.repeat(40_000),
      initialAnswer: '答'.repeat(30_000),
      initialServerToolCalls: [{ index: 'initial', payload: 'i'.repeat(2_000) }],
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
    const toolChars = messages.reduce((sum, message) => {
      const tools = message.serverToolCalls ?? message.server_tool_calls
      return sum + (tools ? JSON.stringify(tools).length + 24 : 0)
    }, 0)
    expect(toolChars).toBeGreaterThan(0)
    expect(toolChars).toBeLessThanOrEqual(AI_MAX_TOOL_STATE_CHARS)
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
})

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
})

describe('AI settings draft persistence', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function makeMemoryStorage(): Storage & { dump: () => Record<string, string> } {
    const map = new Map<string, string>()
    return {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (key: string) => map.get(key) ?? null,
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      removeItem: (key: string) => {
        map.delete(key)
      },
      setItem: (key: string, value: string) => {
        map.set(key, String(value))
      },
      dump: () => Object.fromEntries(map),
    }
  }

  it('restores non-sensitive drafts from sessionStorage, never stores API Key, clears on save, and warns before unload', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const storage = makeMemoryStorage()
    dom.window.sessionStorage = storage
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const modelInput = dom.container.querySelector('#ai-model') as unknown as HTMLInputElement
      const effortSelect = dom.container.querySelector('#ai-reasoning-effort') as unknown as HTMLSelectElement
      const tempInput = dom.container.querySelector('#ai-temperature') as unknown as HTMLInputElement
      const citationsCheckbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      const apiKeyInput = dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement

      modelInput.value = 'deepseek-draft-model'
      modelInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      effortSelect.value = 'max'
      effortSelect.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      tempInput.value = '1.1'
      tempInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      citationsCheckbox.checked = false
      citationsCheckbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      apiKeyInput.value = 'sk-never-persist-me'
      apiKeyInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()

      const stored = JSON.stringify(storage.dump())
      expect(stored).toContain('deepseek-draft-model')
      expect(stored).not.toContain('sk-never-persist-me')
      expect(stored).not.toContain('sk-test-secret-key')

      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-model') as unknown as HTMLInputElement).value).toBe(
        'deepseek-draft-model',
      )
      expect((dom.container.querySelector('#ai-reasoning-effort') as unknown as HTMLSelectElement).value).toBe('max')
      expect((dom.container.querySelector('#ai-temperature') as unknown as HTMLInputElement).value).toBe('1.1')
      expect((dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement).checked).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )
      expect(dom.container.textContent).toContain('有未保存更改')

      const beforeUnloadEvent = new MiniEvent('beforeunload', { cancelable: true })
      ;(dom.window.dispatchEvent as (event: Event) => boolean)(beforeUnloadEvent as unknown as Event)
      expect(beforeUnloadEvent.defaultPrevented).toBe(true)

      const saveButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('保存 AI 配置'),
      )!
      saveButton.click()
      await flushAllMicrotasks()
      expect(storage.getItem('learnloop:ai-config-draft-v1')).toBeNull()
      expect(JSON.stringify(storage.dump())).not.toContain('sk-test-secret-key')

      const afterSaveEvent = new MiniEvent('beforeunload', { cancelable: true })
      ;(dom.window.dispatchEvent as (event: Event) => boolean)(afterSaveEvent as unknown as Event)
      expect(afterSaveEvent.defaultPrevented).toBe(false)
      expect(dom.container.textContent).not.toContain('有未保存更改')
    } finally {
      dom.teardown()
    }
  })

  it('never writes back a cleared API key or overwrites a rotated key when toggling citations (issue #42 P2-8)', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )

      // Another tab cleared the config without this tab receiving a broadcast.
      fakeIdb.delete(AI_CONFIG_KEY)
      const checkbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      checkbox.checked = false
      checkbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('未配置')

      // Another tab rotated the key; toggling citations keeps the rotated key intact.
      fakeIdb.set(AI_CONFIG_KEY, {
        __v: 1,
        revision: 9,
        savedAt: 2,
        data: { ...VALID_CONFIG, apiKey: 'sk-rotated-key', showCitations: true },
        schemaVersion: 2,
      })
      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const rotatedCheckbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      rotatedCheckbox.checked = false
      rotatedCheckbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      const raw = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig }
      expect(raw.revision).toBeGreaterThan(9)
      expect(raw.data.apiKey).toBe('sk-rotated-key')
      expect(raw.data.showCitations).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('sk-rotated-key')
    } finally {
      dom.teardown()
    }
  })

  it('reloads the form when another tab broadcasts an AI config change', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)
    const dom = installMiniDom()
    const notify = vi.fn()
    const external = new MockBroadcastChannel('learnloop-progress-sync')
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )
      fakeIdb.delete(AI_CONFIG_KEY)
      external.postMessage({ type: 'storage-updated', key: AI_CONFIG_KEY, revision: 42, senderId: 'other-tab' })
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('未配置')
    } finally {
      external.close()
      dom.teardown()
      vi.unstubAllGlobals()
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
      expect(css).toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantFooter\s*\{[^}]*display:\s*none/)
      expect(css).toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantDisclosure[^{]*\{[^}]*display:\s*none/)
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
    expect(flatten(parseLatex('\\frac{1}{2}mv^2'))).toBe('(1/2)mv^{2}')
    expect(flatten(parseLatex('\\frac{1}{2mv^2}'))).toBe('1/2mv^{2}')
    expect(flatten(parseLatex('1\\frac{1}{2}'))).toBe('1(1/2)')
    expect(flatten(parseLatex('\\frac{1}{2}\\pi r^2'))).toBe('(1/2)π r^{2}')
    expect(flatten(parseLatex('\\frac{1}{2} \\times mv^2'))).toBe('1/2 × mv^{2}')
    expect(flatten(parseLatex('\\sqrt{2x}'))).toBe('√(2x)')
    expect(flatten(parseLatex('\\sqrt{x^2}'))).toBe('√(x^{2})')
    expect(flatten(parseLatex('\\sqrt{x} + \\sqrt{100}'))).toBe('√x + √100')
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

  it('adds common math symbols, keeps multi-digit scripts consistent, and exposes accessible math labels', () => {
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
    expect(flatten(parseLatex('\\because \\therefore \\leqslant \\geqslant \\triangle \\cong \\odot'))).toBe(
      '∵ ∴ ⩽ ⩾ △ ≅ ⊙',
    )
    expect(flatten(parseLatex('x^12'))).toBe('x^{12}')
    expect(flatten(parseLatex('x_12'))).toBe('x_{12}')
    expect(flatten(parseLatex('x^12', { raw: true }))).toBe('x^{12}')
    expect(flatten(parseLatex('x_12', { raw: true }))).toBe('x_{12}')
    const para = parseMarkdown('$x^12$')
    expect(para[0]?.type).toBe('paragraph')
    if (para[0]?.type === 'paragraph') {
      const math = para[0].children.find((node) => node.type === 'math')
      expect(math).toMatchObject({ type: 'math', text: 'x^12' })
      if (math?.type === 'math') expect(flatten(parseLatex(math.text))).toBe('x^{12}')
    }

    const dom = installMiniDom()
    try {
      renderComponent(h(MarkdownContent, { text: ['行内 $x^2$ 公式', '', '$$', 'a+b', '$$'].join(NL) }), dom.container)
      const mathNodes = dom.container.querySelectorAll('[role="math"]')
      expect(mathNodes).toHaveLength(2)
      expect(mathNodes[0].getAttribute('aria-label')).toBe('x^2')
      expect(mathNodes[1].getAttribute('aria-label')).toBe('a+b')
      expect(mathNodes[0].querySelector('sup')?.textContent).toBe('2')
    } finally {
      dom.teardown()
    }
  })

  it('guards against currency false positives and pathological LaTeX/Markdown nesting without throwing', () => {
    const currency = parseMarkdown('$100-$200，价格$100和$200元，以及$100.50$与$x_1$、$a+b$')
    const para = currency[0]
    expect(para?.type).toBe('paragraph')
    if (para?.type === 'paragraph') {
      const mathNodes = para.children.filter((node) => node.type === 'math')
      expect(mathNodes.map((node) => node.text)).toEqual(['x_1', 'a+b'])
      const text = para.children
        .filter((node): node is { type: 'text'; text: string } => node.type === 'text')
        .map((node) => node.text)
        .join('')
      expect(text).toContain('$100-$200')
      expect(text).toContain('价格$100和$200元')
      expect(text).toContain('$100.50$')
    }
    const inlineCurrency = parseMarkdown('价格$100和$200元')
    const currencyPara = inlineCurrency[0]
    if (currencyPara?.type === 'paragraph') {
      expect(currencyPara.children.some((node) => node.type === 'math')).toBe(false)
      expect(
        currencyPara.children.every(
          (node) => node.type !== 'text' || !node.text.includes('$100') || !node.text.includes('$200'),
        ) ||
          currencyPara.children.some(
            (node) => node.type === 'text' && node.text.includes('$100') && node.text.includes('$200'),
          ),
      ).toBe(true)
    }

    const deepBraces = `${'{'.repeat(10_000)}x${'}'.repeat(10_000)}`
    expect(() => parseLatex(deepBraces)).not.toThrow()
    const deepFrac = `${'\\frac{1}{'.repeat(3_000)}1${'}'.repeat(3_000)}`
    expect(() => parseLatex(deepFrac)).not.toThrow()
    expect(() => parseLatex(deepFrac, { raw: true })).not.toThrow()

    const dom = installMiniDom()
    try {
      const markdownMath = `$${'\\frac{1}{'.repeat(1_500)}1${'}'.repeat(1_500)}$`
      expect(() => renderComponent(h(MarkdownContent, { text: markdownMath }), dom.container)).not.toThrow()
      expect(dom.container.textContent?.length).toBeGreaterThan(0)
    } finally {
      dom.teardown()
    }
  })

  it('stays linear on repeated unmatched math and malformed link patterns', () => {
    const startedAt = Date.now()
    const dollars = parseMarkdown('$a '.repeat(20_000))
    expect(dollars.length).toBeGreaterThan(0)
    const links = parseMarkdown('[x]((a) '.repeat(20_000))
    expect(links.length).toBeGreaterThan(0)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
  })

  it('preserves raw-mode paths, URLs, identifiers and escaped double backslashes while still typesetting math', () => {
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
    expect(flatten(parseLatex('file_1 and a_b', { raw: true }))).toBe('file_1 and a_b')
    expect(flatten(parseLatex('C:\\Users\\pi', { raw: true }))).toBe('C:\\Users\\pi')
    expect(flatten(parseLatex('见 C:\\Users\\pi\\文档', { raw: true }))).toBe('见 C:\\Users\\pi\\文档')
    expect(flatten(parseLatex('\\\\server\\share\\times', { raw: true }))).toBe('\\\\server\\share\\times')
    expect(flatten(parseLatex('\\\\times', { raw: true }))).toBe('\\\\times')
    expect(flatten(parseLatex('https://example.com/a_b?x=\\pi', { raw: true }))).toBe('https://example.com/a_b?x=\\pi')
    expect(flatten(parseLatex('file_1 \\text{ 正常} \\frac{1}{2} x^2', { raw: true }))).toBe('file_1  正常 1/2 x^{2}')
    expect(flatten(parseLatex('R_{串}=R_A \\times R_B', { raw: true }))).toBe('R_{串}=R_{A} × R_{B}')
    expect(flatten(parseLatex('x_1 + y^2', { raw: true }))).toBe('x_{1} + y^{2}')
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
