import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_MAX_INPUT_CHARS, AI_MAX_REQUEST_BODY_CHARS, AI_MAX_TOOL_STATE_CHARS } from '../lib/aiBudget'
import { isAiConfigReady, validateAiConfig, type AiConfig } from '../lib/aiConfig'
import {
  AiRequestError,
  getAiAssistantMaxTokens,
  getAiGradingMaxTokens,
  getAiRequestTimeoutMs,
  requestAiChat,
  testAiConnection,
} from '../lib/aiClient'
import { VALID_CONFIG, jsonResponse } from './helpers/aiAssistantTestSupport'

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

  it('requires a non-empty finish_reason and only treats stop/length(probe) as normal completion', async () => {
    const makeFetch = (finishReason?: unknown) =>
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: { content: '完整正文' },
              ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
            },
          ],
        }),
      )
    for (const badFinish of [undefined, null, '']) {
      await expect(
        requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
          fetchImpl: makeFetch(badFinish) as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('finish_reason') })
      await expect(
        requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
          allowTruncated: true,
          fetchImpl: makeFetch(badFinish) as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'bad_response' })
    }
    const upper = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: 'ok' }, finish_reason: ' STOP ' }],
        })) as unknown as typeof fetch,
    })
    expect(upper.text).toBe('ok')
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: '半截' }, finish_reason: 'length' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response' })
    const probeTruncated = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      allowTruncated: true,
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: '半截' }, finish_reason: 'length' }],
        })) as unknown as typeof fetch,
    })
    expect(probeTruncated.text).toBe('半截')
  })

  it('rejects silent 200k-character truncation unless allowTruncated and sanitizes usage counters', async () => {
    const hugeText = '字'.repeat(200_001)
    await expect(
      requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: (async () =>
          jsonResponse({
            choices: [{ message: { content: hugeText }, finish_reason: 'stop' }],
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('字符安全上限') })

    const probe = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      allowTruncated: true,
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: hugeText }, finish_reason: 'stop' }],
        })) as unknown as typeof fetch,
    })
    expect(probe.truncated).toBe(true)
    expect(probe.text.length).toBe(200_000)

    const usageResult = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: -5, completion_tokens: 12.8, total_tokens: '20' },
        })) as unknown as typeof fetch,
    })
    expect(usageResult.usage).toEqual({ completionTokens: 13 })
    const usageResult2 = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: Number.NaN, completion_tokens: Infinity, total_tokens: 3 },
        })) as unknown as typeof fetch,
    })
    // Non-finite numbers cannot appear after JSON.parse, so test the direct validator path too.
    expect(usageResult2.usage).toEqual({ totalTokens: 3 })
  })

  it('normalizes finish_reason casing so callers can compare against stop/length', async () => {
    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: '完成' }, finish_reason: '  STOP  ' }],
        })) as unknown as typeof fetch,
    })
    expect(result.text).toBe('完成')
    expect(result.finishReason).toBe('stop')
  })

  it('reports when oversized server tool state is omitted instead of silently dropping it', async () => {
    const oversizedTools = [
      {
        index: 0,
        calls: [{ type: 'deepseek_web_search', kind: 'search', payload: 't'.repeat(AI_MAX_TOOL_STATE_CHARS) }],
      },
    ]
    const result = await requestAiChat(VALID_CONFIG, [{ role: 'user', content: 'hi' }], {
      webSearch: true,
      fetchImpl: (async () =>
        jsonResponse({
          choices: [
            {
              message: { content: '已联网回答', server_tool_calls: oversizedTools },
              finish_reason: 'stop',
            },
          ],
        })) as unknown as typeof fetch,
    })
    expect(result.text).toBe('已联网回答')
    expect(result.serverToolCalls).toBeUndefined()
    expect(result.serverToolCallsOmitted).toBe(true)
    expect(result.webSearchUsed).toBe(true)
  })
})
