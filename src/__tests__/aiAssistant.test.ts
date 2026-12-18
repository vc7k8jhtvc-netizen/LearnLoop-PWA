import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_ALLOWED_ORIGINS,
  AI_CONFIG_KEY,
  AI_PROVIDER_PRESETS,
  clearAiConfig,
  createEmptyAiConfig,
  isAiConfigReady,
  loadAiConfig,
  normalizeAiBaseUrl,
  sanitizeAiConfig,
  saveAiConfig,
  validateAiConfig,
  type AiConfig,
} from '../lib/aiConfig'
import { AiRequestError, requestAiChat, testAiConnection } from '../lib/aiClient'
import { AI_GRADING_SYSTEM_PROMPT, AI_TUTOR_SYSTEM_PROMPT, buildAiQuestionPrompt } from '../lib/aiPrompts'
import type { ReviewEntry } from '../lib/prompt'
import type { KnowledgePoint, Question } from '../types'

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
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: 'sk-test-secret-key',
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
  })

  it('validates key, model, and base URL and sanitizes stored fallbacks', () => {
    expect(validateAiConfig({ ...VALID_CONFIG, apiKey: '   ' }).ok).toBe(false)
    expect(validateAiConfig({ ...VALID_CONFIG, model: '' }).ok).toBe(false)
    const ok = validateAiConfig({ ...VALID_CONFIG, baseUrl: 'https://api.deepseek.com/v1/', apiKey: '  sk-a  ' })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.config.baseUrl).toBe('https://api.deepseek.com/v1')
      expect(ok.config.apiKey).toBe('sk-a')
    }

    const fallback = sanitizeAiConfig({ provider: 'unknown', baseUrl: 'http://bad', model: '  ', apiKey: 123 })
    expect(fallback.provider).toBe('deepseek')
    expect(fallback.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(fallback.model).toBe('deepseek-chat')
    expect(fallback.apiKey).toBe('')
    expect(isAiConfigReady(fallback)).toBe(false)
  })

  it('stores only sanitized config in IndexedDB ai-config-v1 and clears it completely', async () => {
    expect(await loadAiConfig()).toEqual(createEmptyAiConfig())
    const saved = await saveAiConfig({ ...VALID_CONFIG, apiKey: '  sk-test-secret-key  ' })
    expect(saved.apiKey).toBe('sk-test-secret-key')
    expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(true)
    const raw = fakeIdb.get(AI_CONFIG_KEY) as { data: AiConfig }
    expect(raw.data).toEqual(VALID_CONFIG)
    expect(await loadAiConfig()).toEqual(VALID_CONFIG)

    await clearAiConfig()
    expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
    expect(await loadAiConfig()).toEqual(createEmptyAiConfig())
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
      }
      expect(body.model).toBe('deepseek-chat')
      expect(body.messages[0]).toEqual({ role: 'user', content: '讲解这道题' })
      expect(body.stream).toBe(false)
      expect(body.max_tokens).toBe(400)
      return jsonResponse({
        model: 'deepseek-chat',
        choices: [{ message: { content: '  这是讲解正文  ' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      })
    })

    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: '讲解这道题' }], {
      maxTokens: 400,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(result).toEqual({
      text: '这是讲解正文',
      model: 'deepseek-chat',
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
    })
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

  it('rejects unconfigured, empty, malformed, and empty-content responses', async () => {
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
  })

  it('validates form values before testing a connection', async () => {
    await expect(testAiConnection({ ...VALID_CONFIG, baseUrl: 'http://bad' })).rejects.toMatchObject({
      code: 'invalid_config',
    })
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
    expect(AI_GRADING_SYSTEM_PROMPT).toContain('runId')
    expect(AI_GRADING_SYSTEM_PROMPT).toContain('answerDigest')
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
    expect(card).not.toContain("'保存配置'")
    expect(card).not.toContain("'测试连接'")
    const panel = read('src/components/practice/ResultExplanationPanel.tsx')
    expect(panel).toContain('onOpenAiAssistant')
    expect(panel).toContain('AI 讲解')
    const importModal = read('src/components/practice/AiGradeImportModal.tsx')
    expect(importModal).toContain('onBuildGradingPrompt')
    expect(importModal).toContain('AI 自动批改')
    expect(importModal).toContain('AI_GRADING_SYSTEM_PROMPT')
    const practiceView = read('src/components/PracticeView.tsx')
    expect(practiceView).toContain('AiAssistantModal')
    expect(practiceView).toContain('buildGradingPrompt')
    expect(practiceView).toContain('buildSingleAiPrompt')
  })
})
