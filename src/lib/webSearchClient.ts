import { AiRequestError } from './aiError'

export const DEEPSEEK_SEARCH_ENDPOINT = 'https://api.deepseek.com/v1/tools/search'
export const DEFAULT_WEB_SEARCH_COUNT = 5
export const MAX_WEB_SEARCH_COUNT = 8

const DEFAULT_SEARCH_TIMEOUT_MS = 20_000
const MAX_SEARCH_RESPONSE_BYTES = 1024 * 1024
const MAX_SEARCH_QUERY_CHARS = 10_000
const MAX_SEARCH_ERROR_CHARS = 180

export interface WebSearchResult {
  title: string
  url: string
  summary: string
  snippet?: string
  date?: string
  siteName?: string
  authority?: number
}

export interface WebSearchOptions {
  count?: number
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

function cleanText(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned
}

function sanitizeResultUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}

function redactSecret(text: string, secret: string): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
}

function cleanErrorDetail(raw: unknown, apiKey: string): string {
  if (!raw || typeof raw !== 'object') return ''
  const error = (raw as { error?: unknown }).error
  const message =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : ''
  const cleaned = cleanText(redactSecret(message, apiKey), MAX_SEARCH_ERROR_CHARS)
  return cleaned ? `（${cleaned}）` : ''
}

function mapSearchHttpError(status: number, detail: string): AiRequestError {
  if (status === 401) {
    return new AiRequestError(
      'unauthorized',
      'DeepSeek 搜索 API Key 无效或已过期，请在「设置 → AI 助手」检查搜索 Key。',
      status,
    )
  }
  if (status === 402) {
    return new AiRequestError('insufficient_quota', `DeepSeek 搜索账户余额不足，无法完成联网搜索${detail}`, status)
  }
  if (status === 429) {
    return new AiRequestError('rate_limited', `DeepSeek 搜索请求过于频繁，请稍后重试${detail}`, status)
  }
  if (status >= 500) {
    return new AiRequestError('http', `DeepSeek 搜索服务暂时不可用${detail}，请稍后重试`, status)
  }
  return new AiRequestError('http', `DeepSeek 搜索请求失败${detail || `（HTTP ${status}）`}`, status)
}

async function readSearchResponse(response: Response, apiKey: string): Promise<unknown> {
  const contentLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_SEARCH_RESPONSE_BYTES) {
    await response.body?.cancel?.().catch(() => {})
    throw new AiRequestError('bad_response', 'DeepSeek 搜索返回内容超过安全上限，已拒绝读取。')
  }
  const text = await response.text()
  if (text.length > MAX_SEARCH_RESPONSE_BYTES) {
    throw new AiRequestError('bad_response', 'DeepSeek 搜索返回内容超过安全上限，已拒绝读取。')
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!response.ok) {
      throw mapSearchHttpError(response.status, cleanErrorDetail(parsed, apiKey))
    }
    return parsed
  } catch (err) {
    if (err instanceof AiRequestError) throw err
    if (!response.ok) throw mapSearchHttpError(response.status, '')
    throw new AiRequestError('bad_response', 'DeepSeek 搜索返回了无法解析的响应。')
  }
}

/**
 * Calls DeepSeek's standalone Search API. Unlike `deepseek_web_search`, this endpoint
 * returns plain search results and is independent of the model that consumes them.
 */
export async function searchWeb(query: string, apiKey: string, opts?: WebSearchOptions): Promise<WebSearchResult[]> {
  const trimmedQuery = query.trim()
  if (!trimmedQuery || trimmedQuery.length > MAX_SEARCH_QUERY_CHARS) {
    throw new AiRequestError('invalid_config', '联网搜索查询为空或超过长度上限。')
  }
  const trimmedKey = apiKey.trim()
  if (!trimmedKey) {
    throw new AiRequestError(
      'not_configured',
      '已开启联网搜索，但尚未配置 DeepSeek 搜索 API Key。请到「设置 → AI 助手」填写搜索 Key。',
    )
  }
  if (trimmedKey.length > 512 || !/^[\x21-\x7e]+$/.test(trimmedKey)) {
    throw new AiRequestError('invalid_config', 'DeepSeek 搜索 API Key 格式无效，请重新粘贴。')
  }

  if (opts?.signal?.aborted) throw new AiRequestError('aborted', '已取消联网搜索。')

  const requestedCount = opts?.count ?? DEFAULT_WEB_SEARCH_COUNT
  const count = Math.min(
    MAX_WEB_SEARCH_COUNT,
    Math.max(1, Math.floor(Number.isFinite(requestedCount) ? requestedCount : 5)),
  )
  const timeoutMs =
    opts?.timeoutMs && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_SEARCH_TIMEOUT_MS
  const fetchImpl = opts?.fetchImpl ?? fetch
  const controller = new AbortController()
  const externalSignal = opts?.signal
  let timedOut = false
  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  let payload: unknown
  try {
    const response = await fetchImpl(DEEPSEEK_SEARCH_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        type: 'text',
        query: trimmedQuery,
        ori_question: trimmedQuery,
        count,
        need_content: false,
      }),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    if (response.redirected) {
      throw new AiRequestError('network', 'DeepSeek 搜索返回了重定向，已中止请求以保护搜索 Key。')
    }
    payload = await readSearchResponse(response, trimmedKey)
  } catch (err) {
    if (err instanceof AiRequestError) {
      if (err.code === 'network' || err.code === 'bad_response') throw err
      if (!timedOut && !externalSignal?.aborted) throw err
    }
    if (timedOut) {
      throw new AiRequestError('timeout', 'DeepSeek 联网搜索超时，请稍后重试。')
    }
    if (externalSignal?.aborted || controller.signal.aborted) {
      throw new AiRequestError('aborted', '已取消联网搜索。')
    }
    throw new AiRequestError('network', '无法连接 DeepSeek 搜索服务，请检查网络或搜索服务状态。')
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }

  const rawResults = payload && typeof payload === 'object' ? (payload as { results?: unknown }).results : undefined
  if (!Array.isArray(rawResults)) return []

  const results: WebSearchResult[] = []
  const seenUrls = new Set<string>()
  for (const raw of rawResults) {
    if (results.length >= count) break
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const url = sanitizeResultUrl(item.url)
    if (!url || seenUrls.has(url)) continue
    seenUrls.add(url)
    const title = cleanText(item.title, 200) || new URL(url).hostname
    const summary =
      cleanText(item.summary, 900) || cleanText(item.snippet, 600) || cleanText(item.content, 900) || title
    const snippet = cleanText(item.snippet, 300)
    const date = cleanText(item.date, 64)
    const siteName = cleanText(item.site_name, 100)
    const authorityValue =
      typeof item.authority === 'number' && Number.isFinite(item.authority) ? item.authority : undefined
    results.push({
      title,
      url,
      summary,
      ...(snippet ? { snippet } : {}),
      ...(date ? { date } : {}),
      ...(siteName ? { siteName } : {}),
      ...(authorityValue !== undefined ? { authority: Math.max(-1, Math.min(4, Math.round(authorityValue))) } : {}),
    })
  }
  return results
}
