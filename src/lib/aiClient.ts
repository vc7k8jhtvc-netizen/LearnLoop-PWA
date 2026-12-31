import {
  buildVisionUnsupportedMessage,
  isAiConfigReady,
  modelSupportsVision,
  normalizeAiBaseUrl,
  validateAiConfig,
  type AiConfig,
  type AiReasoningEffort,
} from './aiConfig'
import {
  AI_MAX_IMAGE_REQUEST_BODY_CHARS,
  AI_MAX_INPUT_CHARS,
  AI_MAX_REQUEST_BODY_CHARS,
  AI_MAX_TOOL_STATE_CHARS,
  serializedCharLength,
} from './aiBudget'

export interface AiTextContentPart {
  type: 'text'
  text: string
}

export interface AiImageContentPart {
  type: 'image_url'
  image_url: {
    url: string
    detail?: 'low' | 'high' | 'original' | 'auto'
  }
}

export type AiMessageContentPart = AiTextContentPart | AiImageContentPart
export type AiMessageContent = string | AiMessageContentPart[]

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: AiMessageContent
  /** DeepSeek server-side tool state that must be returned unchanged in later turns. */
  serverToolCalls?: unknown[]
  /** Raw DeepSeek wire alias accepted when replaying a provider response. */
  server_tool_calls?: unknown[]
}

export interface AiCitation {
  url: string
  title: string
  startIndex?: number
  endIndex?: number
}

export interface AiChatResult {
  text: string
  model: string
  finishReason?: string
  citations?: AiCitation[]
  serverToolCalls?: unknown[]
  serverToolCallsOmitted?: boolean
  truncated?: boolean
  webSearchUsed?: boolean
  usage?: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
  }
}

export type AiRequestErrorCode =
  | 'not_configured'
  | 'invalid_config'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'insufficient_quota'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'http'
  | 'bad_response'
  | 'input_too_large'

export class AiRequestError extends Error {
  readonly code: AiRequestErrorCode
  readonly status?: number

  constructor(code: AiRequestErrorCode, message: string, status?: number) {
    super(message)
    this.name = 'AiRequestError'
    this.code = code
    this.status = status
  }
}

export interface AiChatOptions {
  maxTokens?: number
  temperature?: number
  reasoningEffort?: AiReasoningEffort
  responseFormat?: { type: 'json_object' }
  /** Declares DeepSeek's server-side web tool; the model decides whether to search. */
  webSearch?: boolean
  /** Allows non-empty truncated replies (used only for minimal connection probes). */
  allowTruncated?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 45_000
const SERVER_MESSAGE_LIMIT = 180
const MAX_AI_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_AI_ERROR_BYTES = 64 * 1024
const MAX_AI_TEXT_CHARS = 200_000
const MAX_AI_CITATIONS = 50

export function getAiRequestTimeoutMs(reasoningEffort?: AiReasoningEffort, webSearch = false): number {
  let timeoutMs = DEFAULT_TIMEOUT_MS
  if (reasoningEffort === 'max') timeoutMs = 180_000
  else if (reasoningEffort === 'high') timeoutMs = 120_000
  else if (reasoningEffort === 'low') timeoutMs = 60_000
  return webSearch ? timeoutMs + 60_000 : timeoutMs
}

export function getAiAssistantMaxTokens(reasoningEffort: AiReasoningEffort): number {
  if (reasoningEffort === 'max') return 16_384
  if (reasoningEffort === 'high') return 8_192
  if (reasoningEffort === 'low') return 4_096
  return 1400
}

export function getAiGradingMaxTokens(questionCount: number, reasoningEffort?: AiReasoningEffort): number {
  const count = Number.isFinite(questionCount) ? Math.max(1, Math.floor(questionCount)) : 1
  const multiplier = reasoningEffort === 'max' ? 2 : reasoningEffort === 'high' ? 1.5 : 1
  const cap = reasoningEffort === 'max' ? 131_072 : reasoningEffort === 'high' ? 65_536 : 32_768
  const floor = reasoningEffort === 'max' ? 4_096 : reasoningEffort === 'high' ? 3_072 : 2_048
  return Math.min(cap, Math.max(floor, Math.round(1_024 + count * 1_024 * multiplier)))
}

function redactSecret(text: string, secret: string): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
}

function getMessageTextLength(content: AiMessageContent): number {
  if (typeof content === 'string') return content.length
  return content.reduce((total, part) => (part.type === 'text' ? total + part.text.length : total), 0)
}

function cleanServerMessage(raw: unknown, apiKey: string): string {
  if (typeof raw !== 'string') return ''
  const collapsed = redactSecret(raw, apiKey)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return ''
  return collapsed.length > SERVER_MESSAGE_LIMIT ? `${collapsed.slice(0, SERVER_MESSAGE_LIMIT)}…` : collapsed
}

async function readResponseTextWithinLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    throw new AiRequestError('bad_response', 'DeepSeek 返回内容超过安全上限，已拒绝读取以保护设备内存。')
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (text.length > maxBytes) {
      throw new AiRequestError('bad_response', 'DeepSeek 返回内容超过安全上限，已拒绝读取以保护设备内存。')
    }
    return text
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new AiRequestError('bad_response', 'DeepSeek 返回内容超过安全上限，已拒绝读取以保护设备内存。')
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } finally {
    reader.releaseLock()
  }
}

async function readErrorDetail(response: Response, apiKey: string): Promise<string> {
  try {
    const contentType = response.headers?.get?.('content-type') ?? ''
    const text = await readResponseTextWithinLimit(response, MAX_AI_ERROR_BYTES)
    if (contentType.includes('application/json')) {
      const data = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown }
      const err = data?.error
      const detail =
        typeof err === 'string'
          ? err
          : err && typeof err === 'object' && typeof err.message === 'string'
            ? err.message
            : typeof data?.message === 'string'
              ? data.message
              : ''
      return cleanServerMessage(detail, apiKey)
    }
    return cleanServerMessage(text, apiKey)
  } catch {
    return ''
  }
}

/**
 * DeepSeek may report failures inside a HTTP 200 JSON body (`{"error": {...}}`).
 * Convert those into a typed error instead of treating them as an empty reply.
 */
function mapBodyError(payload: unknown, apiKey: string): AiRequestError | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const rawError = (payload as { error?: unknown }).error
  if (rawError === undefined || rawError === null || rawError === '') return null
  let rawMessage = ''
  let rawCode = ''
  if (typeof rawError === 'string') {
    rawMessage = rawError
  } else if (typeof rawError === 'object') {
    const record = rawError as Record<string, unknown>
    if (typeof record.message === 'string') rawMessage = record.message
    if (typeof record.code === 'string' || typeof record.code === 'number') rawCode = String(record.code)
    else if (typeof record.code === 'object' && record.code !== null) rawCode = JSON.stringify(record.code)
    else if (typeof record.type === 'string') rawCode = record.type
  }
  const message = cleanServerMessage(rawMessage, apiKey)
  const code = cleanServerMessage(rawCode, apiKey)
  const detail = [code, message].filter(Boolean).join('：')
  const suffix = detail ? `（${detail}）` : ''
  if (/insufficient_system_resource|server[_ -]?busy|overloaded/i.test(detail)) {
    return new AiRequestError('bad_response', `DeepSeek 服务资源暂时不足，未返回完整内容，请稍后重试${suffix}。`)
  }
  if (/content[_ -]?filter|safety/i.test(detail)) {
    return new AiRequestError(
      'bad_response',
      `DeepSeek 因内容安全策略拒绝了本次请求，未返回讲解内容；请调整题目或提问内容后重试${suffix}。`,
    )
  }
  return new AiRequestError('bad_response', `DeepSeek 返回了错误，未返回讲解内容，请稍后重试${suffix}。`)
}

function mapHttpError(status: number, detail: string): AiRequestError {
  const suffix = detail ? `（${detail}）` : `（HTTP ${status}）`
  if (status === 401) {
    return new AiRequestError('unauthorized', 'API Key 无效或已过期，请到「设置 → AI 助手」检查 API Key。', status)
  }
  if (status === 403) {
    return new AiRequestError('forbidden', `当前 API Key 没有访问该模型的权限${suffix}`, status)
  }
  if (status === 404) {
    return new AiRequestError('not_found', `模型名称不正确（404），请到「设置 → AI 助手」检查模型名称${suffix}`, status)
  }
  if (status === 402) {
    return new AiRequestError('insufficient_quota', `DeepSeek 账户余额或额度不足${suffix}`, status)
  }
  if (status === 429) {
    return new AiRequestError('rate_limited', `DeepSeek 提示请求过于频繁或额度不足（429），请稍后重试${suffix}`, status)
  }
  if (status === 400 || status === 422) {
    return new AiRequestError('http', `DeepSeek 拒绝了本次请求${suffix}`, status)
  }
  if (status >= 500) {
    return new AiRequestError('http', `DeepSeek 服务暂时不可用${suffix}，请稍后重试`, status)
  }
  return new AiRequestError('http', `DeepSeek 返回错误${suffix}`, status)
}

interface ExtractedChatResponse {
  text: string
  finishReason?: string
  citations?: AiCitation[]
  serverToolCalls?: unknown[]
  serverToolCallsOmitted?: boolean
  truncated?: boolean
  webSearchUsed?: boolean
}

function sanitizeCitationUrl(raw: unknown): string | null {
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

function sanitizeCitationTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return fallback
  return cleaned.length > 200 ? `${cleaned.slice(0, 199)}…` : cleaned
}

function parseCitations(raw: unknown): AiCitation[] {
  if (!Array.isArray(raw)) return []
  const citations: AiCitation[] = []
  for (const entry of raw) {
    if (citations.length >= MAX_AI_CITATIONS) break
    if (!entry || typeof entry !== 'object') continue
    const annotation = entry as Record<string, unknown>
    if (annotation.type !== 'url_citation') continue
    const nested =
      annotation.url_citation && typeof annotation.url_citation === 'object' && !Array.isArray(annotation.url_citation)
        ? (annotation.url_citation as Record<string, unknown>)
        : annotation
    const url = sanitizeCitationUrl(nested.url)
    if (!url) continue
    const citation: AiCitation = { url, title: sanitizeCitationTitle(nested.title, url) }
    if (typeof nested.start_index === 'number' && Number.isInteger(nested.start_index) && nested.start_index >= 0) {
      citation.startIndex = nested.start_index
    }
    if (typeof nested.end_index === 'number' && Number.isInteger(nested.end_index) && nested.end_index >= 0) {
      citation.endIndex = nested.end_index
    }
    citations.push(citation)
  }
  return citations
}

function detectWebSearchUsed(serverToolCalls: unknown[] | undefined): boolean {
  if (!serverToolCalls) return false
  for (const step of serverToolCalls) {
    if (!step || typeof step !== 'object') continue
    const rawCalls = (step as { calls?: unknown }).calls
    const calls = Array.isArray(rawCalls) ? rawCalls : [step]
    for (const call of calls) {
      if (!call || typeof call !== 'object') continue
      const { type, kind } = call as { type?: unknown; kind?: unknown }
      if (
        type === 'deepseek_web_search' ||
        kind === 'search' ||
        kind === 'deep_search' ||
        kind === 'image_search' ||
        kind === 'deep_image_search'
      ) {
        return true
      }
    }
  }
  return false
}

function extractContent(payload: unknown): ExtractedChatResponse {
  if (!payload || typeof payload !== 'object') return { text: '' }
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return { text: '' }
  const first = choices[0] as {
    message?: { content?: unknown; annotations?: unknown; server_tool_calls?: unknown }
    text?: unknown
    finish_reason?: unknown
  }
  const content = first?.message?.content ?? first?.text
  const rawFinishReason = first?.finish_reason
  const finishReason =
    typeof rawFinishReason === 'string' && rawFinishReason.trim() ? rawFinishReason.trim() : undefined
  let text = ''
  if (typeof content === 'string') {
    text = content.trim()
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text
        }
        return ''
      })
      .join('')
      .trim()
  }
  let truncated = false
  if (text.length > MAX_AI_TEXT_CHARS) {
    text = text.slice(0, MAX_AI_TEXT_CHARS)
    truncated = true
  }
  const rawServerToolCalls = first?.message?.server_tool_calls
  const candidateTools = Array.isArray(rawServerToolCalls) ? rawServerToolCalls : undefined
  const webSearchUsed = detectWebSearchUsed(candidateTools)
  let serverToolCalls: unknown[] | undefined
  let serverToolCallsOmitted = false
  if (candidateTools && candidateTools.length > 0) {
    if (serializedCharLength(candidateTools) <= AI_MAX_TOOL_STATE_CHARS) serverToolCalls = candidateTools
    else serverToolCallsOmitted = true
  }
  const citations = parseCitations(first?.message?.annotations)
  return {
    text,
    ...(finishReason ? { finishReason } : {}),
    ...(citations.length > 0 ? { citations } : {}),
    ...(serverToolCalls ? { serverToolCalls } : {}),
    ...(serverToolCallsOmitted ? { serverToolCallsOmitted: true } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(webSearchUsed ? { webSearchUsed: true } : {}),
  }
}

/**
 * Calls an OpenAI-compatible `/chat/completions` endpoint directly from the browser.
 * The API key is only sent in the Authorization header to the user-configured origin;
 * error messages redact the key and response bodies are never logged.
 */
export async function requestAiChat(
  config: AiConfig,
  messages: readonly AiChatMessage[],
  opts?: AiChatOptions,
): Promise<AiChatResult> {
  if (!isAiConfigReady(config)) {
    throw new AiRequestError('not_configured', '尚未配置 AI 助手，请先在「设置 → AI 助手」填写 API Key 与模型。')
  }
  const baseUrl = normalizeAiBaseUrl(config.baseUrl)
  if (!baseUrl) {
    throw new AiRequestError('invalid_config', 'AI 配置无效，请到「设置 → AI 助手」重新保存配置。')
  }
  const apiKey = config.apiKey.trim()
  const modelName = config.model.trim()
  if (messages.length === 0) {
    throw new AiRequestError('invalid_config', '缺少要发送给 AI 的内容')
  }

  const webSearchEnabled = Boolean(opts?.webSearch)
  if (webSearchEnabled && opts?.responseFormat) {
    throw new AiRequestError('invalid_config', '联网搜索仅支持文本输出，不能与 JSON 输出模式同时使用。')
  }
  const reasoningEffort = opts?.reasoningEffort ?? config.reasoningEffort
  const thinkingEnabled = Boolean(reasoningEffort && reasoningEffort !== 'none')
  const temperature = opts?.temperature ?? config.temperature
  const timeoutMs = opts?.timeoutMs ?? getAiRequestTimeoutMs(reasoningEffort, webSearchEnabled)
  const fetchImpl = opts?.fetchImpl ?? fetch
  const requestMessages = messages.map(({ role, content, serverToolCalls, server_tool_calls }) => {
    const toolState = serverToolCalls ?? server_tool_calls
    return {
      role,
      content,
      ...(webSearchEnabled && Array.isArray(toolState) && toolState.length > 0 ? { server_tool_calls: toolState } : {}),
    }
  })
  const requestBody = {
    model: modelName,
    messages: requestMessages,
    ...(opts?.temperature !== undefined || !thinkingEnabled ? { temperature } : {}),
    max_tokens: opts?.maxTokens ?? 1200,
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(opts?.responseFormat && !webSearchEnabled ? { response_format: opts.responseFormat } : {}),
    ...(webSearchEnabled
      ? {
          tools: [{ type: 'deepseek_web_search' }],
          thinking: { type: thinkingEnabled ? 'enabled' : 'disabled' },
          safety_check: { level: 'high' },
        }
      : {}),
    stream: false,
  }
  const serializedBody = JSON.stringify(requestBody)
  const inputChars = requestMessages.reduce((total, message) => total + getMessageTextLength(message.content), 0)
  const hasImages = requestMessages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url'),
  )
  if (hasImages && !modelSupportsVision(modelName)) {
    throw new AiRequestError('invalid_config', buildVisionUnsupportedMessage(modelName))
  }
  const maxRequestBodyChars = hasImages ? AI_MAX_IMAGE_REQUEST_BODY_CHARS : AI_MAX_REQUEST_BODY_CHARS
  if (inputChars > AI_MAX_INPUT_CHARS || serializedBody.length > maxRequestBodyChars) {
    throw new AiRequestError(
      'input_too_large',
      '本次 AI 请求内容过长，已停止发送。若为已交卷主观题批改，已交卷作答不可修改；请分批批改或手动自评（或将单题复制到外部 AI 批改后粘贴回执）；其他场景请精简作答、笔记或减少题目后重试。',
    )
  }
  const controller = new AbortController()
  let timedOut = false
  const externalSignal = opts?.signal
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
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: serializedBody,
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    if (response.redirected) {
      throw new AiRequestError('network', 'DeepSeek 返回了重定向，已中止请求以保护 API Key。')
    }

    if (!response.ok) {
      const detail = await readErrorDetail(response, apiKey)
      if (timedOut || controller.signal.aborted) {
        throw new Error('AI request aborted while reading error response')
      }
      throw mapHttpError(response.status, detail)
    }

    try {
      const bodyText = await readResponseTextWithinLimit(response, MAX_AI_RESPONSE_BYTES)
      payload = JSON.parse(bodyText) as unknown
    } catch (err) {
      if (err instanceof AiRequestError) throw err
      if (timedOut || controller.signal.aborted) throw err
      throw new AiRequestError('bad_response', 'DeepSeek 返回了无法解析的响应，请稍后重试。')
    }
  } catch (err) {
    if (err instanceof AiRequestError) throw err
    if (timedOut) {
      throw new AiRequestError('timeout', 'AI 请求超时，请稍后重试，或在「设置 → AI 助手」降低思考深度。')
    }
    if (externalSignal?.aborted || controller.signal.aborted) {
      throw new AiRequestError('aborted', '已取消 AI 请求。')
    }
    throw new AiRequestError('network', '无法连接 DeepSeek，请检查网络连接或浏览器扩展/代理是否拦截请求。')
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }

  const bodyError = mapBodyError(payload, apiKey)
  if (bodyError) throw bodyError

  const extracted = extractContent(payload)
  const finishReason = extracted.finishReason?.trim().toLowerCase()
  if (!finishReason) {
    throw new AiRequestError('bad_response', '模型响应缺少结束原因（finish_reason），返回内容可能不完整，请重试。')
  }
  if (finishReason === 'content_filter') {
    throw new AiRequestError(
      'bad_response',
      'DeepSeek 因内容安全策略拒绝了本次生成（content_filter），未返回讲解内容；请调整题目或提问内容后重试。',
    )
  }
  if (finishReason === 'insufficient_system_resource') {
    throw new AiRequestError(
      'bad_response',
      'DeepSeek 系统资源暂时不足（insufficient_system_resource），本次回复可能不完整，请稍后重试。',
    )
  }
  if (finishReason === 'aborted') {
    throw new AiRequestError('bad_response', '模型回复被中断（aborted），内容不完整，请重试。')
  }
  if (finishReason === 'length') {
    if (!opts?.allowTruncated) {
      throw new AiRequestError(
        'bad_response',
        '模型输出达到 token 上限，返回内容不完整，请重试；若仍失败，可在「设置 → AI 助手」降低思考深度（批量批改时若已交卷作答不可修改，请分批批改或手动自评，或将单题复制到外部 AI 批改）。',
      )
    }
  } else if (finishReason !== 'stop') {
    throw new AiRequestError(
      'bad_response',
      `模型未正常结束响应（${extracted.finishReason}），返回内容可能不完整，请重试。`,
    )
  }
  if (extracted.truncated && !opts?.allowTruncated) {
    throw new AiRequestError(
      'bad_response',
      `模型返回内容超过 ${MAX_AI_TEXT_CHARS.toLocaleString()} 字符安全上限，已拒绝截断后的不完整内容，请重试。`,
    )
  }
  if (!extracted.text) {
    throw new AiRequestError('bad_response', '模型返回了空内容，请稍后重试；若仍失败，请检查模型名称是否正确。')
  }

  const parseUsageToken = (raw: unknown): number | undefined => {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined
    return Math.round(raw)
  }
  const rawUsage = (payload as { usage?: Record<string, unknown> })?.usage
  const usage =
    rawUsage && typeof rawUsage === 'object'
      ? (() => {
          const promptTokens = parseUsageToken(rawUsage.prompt_tokens)
          const completionTokens = parseUsageToken(rawUsage.completion_tokens)
          const totalTokens = parseUsageToken(rawUsage.total_tokens)
          return promptTokens === undefined && completionTokens === undefined && totalTokens === undefined
            ? undefined
            : {
                ...(promptTokens !== undefined ? { promptTokens } : {}),
                ...(completionTokens !== undefined ? { completionTokens } : {}),
                ...(totalTokens !== undefined ? { totalTokens } : {}),
              }
        })()
      : undefined

  return {
    text: extracted.text,
    model:
      typeof (payload as { model?: unknown }).model === 'string' ? (payload as { model: string }).model : modelName,
    ...(extracted.finishReason ? { finishReason: extracted.finishReason } : {}),
    ...(extracted.citations ? { citations: extracted.citations } : {}),
    ...(extracted.serverToolCalls ? { serverToolCalls: extracted.serverToolCalls } : {}),
    ...(extracted.serverToolCallsOmitted ? { serverToolCallsOmitted: true } : {}),
    ...(extracted.truncated ? { truncated: true } : {}),
    ...(webSearchEnabled ? { webSearchUsed: Boolean(extracted.webSearchUsed) } : {}),
    ...(usage ? { usage } : {}),
  }
}

/**
 * Validates the current form values and performs a minimal chat request to verify
 * the API key, base URL, and model name without exposing the key in errors.
 */
export async function testAiConnection(input: unknown, opts?: { signal?: AbortSignal }): Promise<AiChatResult> {
  const validation = validateAiConfig(input)
  if (!validation.ok) {
    throw new AiRequestError('invalid_config', validation.error)
  }
  return requestAiChat(validation.config, [{ role: 'user', content: '请只回复：OK' }], {
    maxTokens: 32,
    temperature: 0,
    allowTruncated: true,
    reasoningEffort: 'none' as const,
    timeoutMs: 20_000,
    signal: opts?.signal,
  })
}
