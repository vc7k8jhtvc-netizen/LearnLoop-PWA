import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchWeb, DEEPSEEK_SEARCH_ENDPOINT } from '../lib/webSearchClient'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('DeepSeek standalone web search client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls the Search API independently and sanitizes returned sources', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return jsonResponse({
        results: [
          {
            title: '  官方规范  ',
            url: 'https://www.mohurd.gov.cn/gongkai/',
            summary: '  规范摘要\n带换行  ',
            snippet: '较短片段',
            date: '2026-12-28T08:00:00+08:00',
            site_name: '住房和城乡建设部',
            authority: 9,
          },
          {
            title: '重复来源',
            url: 'https://www.mohurd.gov.cn/gongkai/',
            summary: '重复结果',
          },
          {
            title: '危险链接',
            url: 'javascript:alert(1)',
            summary: '应被过滤',
          },
          {
            title: '',
            url: 'https://example.com/fallback',
            snippet: '仅有片段',
          },
          null,
        ],
      })
    })

    const results = await searchWeb('  现行 防火规范  ', 'sk-search-secret', {
      count: 5,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(DEEPSEEK_SEARCH_ENDPOINT)
    expect(calls[0].init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    expect(new Headers(calls[0].init?.headers).get('Authorization')).toBe('Bearer sk-search-secret')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      type: 'text',
      query: '现行 防火规范',
      ori_question: '现行 防火规范',
      count: 5,
      need_content: false,
    })
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      title: '官方规范',
      url: 'https://www.mohurd.gov.cn/gongkai/',
      summary: '规范摘要 带换行',
      snippet: '较短片段',
      date: '2026-12-28T08:00:00+08:00',
      siteName: '住房和城乡建设部',
      authority: 4,
    })
    expect(results[1]).toMatchObject({
      title: 'example.com',
      url: 'https://example.com/fallback',
      summary: '仅有片段',
    })
  })

  it('maps search API errors and redacts the key from server details', async () => {
    const cases: Array<[number, string, string]> = [
      [401, 'unauthorized', '搜索 API Key 无效'],
      [402, 'insufficient_quota', '余额不足'],
      [429, 'rate_limited', '过于频繁'],
      [503, 'http', '暂时不可用'],
      [400, 'http', '请求失败'],
    ]
    for (const [status, code, message] of cases) {
      const fetchMock = vi.fn(async () => jsonResponse({ error: { message: `bad ${'sk-secret-key'} detail` } }, status))
      await expect(
        searchWeb('测试', 'sk-secret-key', { fetchImpl: fetchMock as unknown as typeof fetch }),
      ).rejects.toMatchObject({ code, status, message: expect.stringContaining(message) })
      try {
        await searchWeb('测试', 'sk-secret-key', { fetchImpl: fetchMock as unknown as typeof fetch })
      } catch (err) {
        expect(err instanceof Error ? err.message : '').not.toContain('sk-secret-key')
      }
    }
  })

  it('rejects malformed responses and oversized response bodies', async () => {
    await expect(
      searchWeb('测试', 'sk-key', {
        fetchImpl: vi.fn(async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response' })

    await expect(
      searchWeb('测试', 'sk-key', {
        fetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify({ results: [] }), {
              status: 200,
              headers: { 'Content-Length': String(2 * 1024 * 1024) },
            }),
        ) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', message: expect.stringContaining('安全上限') })
  })

  it('reports network failures, timeouts, and cancellation', async () => {
    await expect(
      searchWeb('测试', 'sk-key', {
        fetchImpl: vi.fn(async () => {
          throw new TypeError('Failed to fetch')
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'network' })

    const timeoutFetch = vi.fn(
      (_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    await expect(
      searchWeb('测试', 'sk-key', {
        timeoutMs: 5,
        fetchImpl: timeoutFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'timeout' })

    const controller = new AbortController()
    controller.abort()
    await expect(
      searchWeb('测试', 'sk-key', {
        signal: controller.signal,
        fetchImpl: vi.fn(async () => jsonResponse({ results: [] })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'aborted' })
  })

  it('validates query, key, and response shape before returning safe defaults', async () => {
    const unusedFetch = vi.fn()
    await expect(
      searchWeb('   ', 'sk-key', { fetchImpl: unusedFetch as unknown as typeof fetch }),
    ).rejects.toMatchObject({
      code: 'invalid_config',
    })
    await expect(searchWeb('测试', '  ', { fetchImpl: unusedFetch as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'not_configured',
    })
    await expect(
      searchWeb('测试', 'sk-密钥', { fetchImpl: unusedFetch as unknown as typeof fetch }),
    ).rejects.toMatchObject({
      code: 'invalid_config',
    })
    expect(unusedFetch).not.toHaveBeenCalled()

    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      jsonResponse({ results: [{ title: 'x', url: 'https://example.com', summary: 's' }] }),
    )
    const results = await searchWeb('测试', 'sk-key', {
      count: 99,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(results).toHaveLength(1)
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).count).toBe(8)
  })
})
