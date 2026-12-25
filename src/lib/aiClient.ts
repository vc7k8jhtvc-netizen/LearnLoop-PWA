import {
  isAiConfigReady,
  normalizeAiBaseUrl,
  validateAiConfig,
  type AiConfig,
  type AiProviderId,
  type AiReasoningEffort,
} from './aiConfig'
import {
  AI_MAX_INPUT_CHARS,
  AI_MAX_REQUEST_BODY_CHARS,
  AI_MAX_TOOL_STATE_CHARS,
  serializedCharLength,
} from './aiBudget'

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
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
  /** Stable per-conversation identifier forwarded to OpenCode Go / Console. */
  sessionId?: string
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

export function createAiSessionId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `ses_${uuid}`
  const random = Math.random().toString(36).slice(2, 12)
  return `ses_${Date.now().toString(36)}_${random}`
}

function resolveOpenCodeSessionId(raw: unknown): string {
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  return /^[A-Za-z0-9._:-]{8,128}$/.test(candidate) ? candidate : createAiSessionId()
}

export function getAiRequestTimeoutMs(reasoningEffort?: AiReasoningEffort, webSearch = false): number {
  let timeoutMs = DEFAULT_TIMEOUT_MS
  if (reasoningEffort === 'max') timeoutMs = 180_000
  else if (reasoningEffort === 'high') timeoutMs = 120_000
  else if (reasoningEffort === 'low') timeoutMs = 60_000
  return webSearch ? timeoutMs + 60_000 : timeoutMs
}

export function getAiAssistantMaxTokens(provider: AiProviderId, reasoningEffort: AiReasoningEffort): number {
  if (provider !== 'deepseek') return 1400
  if (reasoningEffort === 'max') return 16_384
  if (reasoningEffort === 'high') return 8_192
  if (reasoningEffort === 'low') return 4_096
  return 1400
}

export function getAiGradingMaxTokens(
  provider: AiProviderId,
  questionCount: number,
  reasoningEffort?: AiReasoningEffort,
): number {
  const count = Number.isFinite(questionCount) ? Math.max(1, Math.floor(questionCount)) : 1
  if (provider !== 'deepseek') {
    // Other OpenAI-compatible providers receive a per-question budget, capped conservatively
    // because their model context/output limits vary and are user-configurable.
    return Math.min(8_192, Math.max(1_800, 800 + count * 400))
  }
  const multiplier = reasoningEffort === 'max' ? 2 : reasoningEffort === 'high' ? 1.5 : 1
  const cap = reasoningEffort === 'max' ? 131_072 : reasoningEffort === 'high' ? 65_536 : 32_768
  const floor = reasoningEffort === 'max' ? 4_096 : reasoningEffort === 'high' ? 3_072 : 2_048
  return Math.min(cap, Math.max(floor, Math.round(1_024 + count * 1_024 * multiplier)))
}

function redactSecret(text: string, secret: string): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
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
    throw new AiRequestError('bad_response', '模型渠道返回内容超过安全上限，已拒绝读取以保护设备内存。')
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (text.length > maxBytes) {
      throw new AiRequestError('bad_response', '模型渠道返回内容超过安全上限，已拒绝读取以保护设备内存。')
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
        throw new AiRequestError('bad_response', '模型渠道返回内容超过安全上限，已拒绝读取以保护设备内存。')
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

function mapHttpError(status: number, detail: string): AiRequestError {
  const suffix = detail ? `（${detail}）` : `（HTTP ${status}）`
  if (status === 401) {
    return new AiRequestError('unauthorized', 'API Key 无效或已过期，请到「设置 → AI 助手」检查 Key 与渠道。', status)
  }
  if (status === 403) {
    return new AiRequestError('forbidden', `当前 API Key 没有访问该模型的权限${suffix}`, status)
  }
  if (status === 404) {
    return new AiRequestError('not_found', `接口地址或模型名称不正确（404），请检查 Base URL 与模型名${suffix}`, status)
  }
  if (status === 402) {
    return new AiRequestError('insufficient_quota', `模型渠道账户余额或额度不足${suffix}`, status)
  }
  if (status === 429) {
    return new AiRequestError('rate_limited', `模型渠道提示请求过于频繁或额度不足（429），请稍后重试${suffix}`, status)
  }
  if (status === 400 || status === 422) {
    return new AiRequestError('http', `模型渠道拒绝了本次请求${suffix}`, status)
  }
  if (status >= 500) {
    return new AiRequestError('http', `模型服务暂时不可用${suffix}，请稍后重试`, status)
  }
  return new AiRequestError('http', `模型渠道返回错误${suffix}`, status)
}

interface ExtractedChatResponse {
  text: string
  finishReason?: string
  citations?: AiCitation[]
  serverToolCalls?: unknown[]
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
  const finishReason = typeof first?.finish_reason === 'string' ? first.finish_reason : undefined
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
  if (text.length > MAX_AI_TEXT_CHARS) {
    text = text.slice(0, MAX_AI_TEXT_CHARS)
  }
  const rawServerToolCalls = first?.message?.server_tool_calls
  const candidateTools = Array.isArray(rawServerToolCalls) ? rawServerToolCalls : undefined
  const webSearchUsed = detectWebSearchUsed(candidateTools)
  const serverToolCalls =
    candidateTools && candidateTools.length > 0 && serializedCharLength(candidateTools) <= AI_MAX_TOOL_STATE_CHARS
      ? candidateTools
      : undefined
  const citations = parseCitations(first?.message?.annotations)
  return {
    text,
    ...(finishReason ? { finishReason } : {}),
    ...(citations.length > 0 ? { citations } : {}),
    ...(serverToolCalls ? { serverToolCalls } : {}),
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
    throw new AiRequestError('invalid_config', '接口地址无效，请检查 Base URL 设置。')
  }
  const apiKey = config.apiKey.trim()
  const modelName = config.model.trim()
  if (messages.length === 0) {
    throw new AiRequestError('invalid_config', '缺少要发送给 AI 的内容')
  }

  const isDeepSeek = config.provider === 'deepseek'
  const webSearchEnabled = Boolean(isDeepSeek && opts?.webSearch)
  if (webSearchEnabled && opts?.responseFormat) {
    throw new AiRequestError('invalid_config', '联网搜索仅支持文本输出，不能与 JSON 输出模式同时使用。')
  }
  const reasoningEffort = opts?.reasoningEffort ?? (isDeepSeek ? config.reasoningEffort : undefined)
  const thinkingEnabled = Boolean(reasoningEffort && reasoningEffort !== 'none')
  const temperature = opts?.temperature ?? (isDeepSeek ? config.temperature : 0.2)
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
  const inputChars = requestMessages.reduce((total, message) => total + message.content.length, 0)
  if (inputChars > AI_MAX_INPUT_CHARS || serializedBody.length > AI_MAX_REQUEST_BODY_CHARS) {
    throw new AiRequestError('input_too_large', '本次 AI 请求内容过长，请精简作答、笔记或减少一次批改的题目后重试。')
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
        ...(config.provider === 'opencode' ? { 'x-opencode-session': resolveOpenCodeSessionId(opts?.sessionId) } : {}),
      },
      body: serializedBody,
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    if (response.redirected) {
      throw new AiRequestError('network', '模型渠道返回了重定向，已中止请求以保护 API Key。')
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
      throw new AiRequestError('bad_response', '模型渠道返回了无法解析的响应，请检查接口地址是否为 OpenAI 兼容接口。')
    }
  } catch (err) {
    if (err instanceof AiRequestError) throw err
    if (timedOut) {
      throw new AiRequestError('timeout', 'AI 请求超时，请稍后重试或换用响应更快的模型。')
    }
    if (externalSignal?.aborted || controller.signal.aborted) {
      throw new AiRequestError('aborted', '已取消 AI 请求。')
    }
    throw new AiRequestError('network', '无法连接模型渠道，请检查网络、接口地址是否正确，或该渠道是否允许浏览器直连。')
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }

  const extracted = extractContent(payload)
  if (extracted.finishReason === 'length' && !opts?.allowTruncated) {
    throw new AiRequestError(
      'bad_response',
      '模型输出达到 token 上限，返回内容不完整，请重试；如果是批量批改，请减少本次批改题目或降低思考深度。',
    )
  }
  if (!extracted.text) {
    throw new AiRequestError('bad_response', '模型返回了空内容，请更换模型或稍后重试。')
  }

  const rawUsage = (payload as { usage?: Record<string, unknown> })?.usage
  const usage =
    rawUsage && typeof rawUsage === 'object'
      ? {
          ...(typeof rawUsage.prompt_tokens === 'number' ? { promptTokens: rawUsage.prompt_tokens } : {}),
          ...(typeof rawUsage.completion_tokens === 'number' ? { completionTokens: rawUsage.completion_tokens } : {}),
          ...(typeof rawUsage.total_tokens === 'number' ? { totalTokens: rawUsage.total_tokens } : {}),
        }
      : undefined

  return {
    text: extracted.text,
    model:
      typeof (payload as { model?: unknown }).model === 'string' ? (payload as { model: string }).model : modelName,
    ...(extracted.finishReason ? { finishReason: extracted.finishReason } : {}),
    ...(extracted.citations ? { citations: extracted.citations } : {}),
    ...(extracted.serverToolCalls ? { serverToolCalls: extracted.serverToolCalls } : {}),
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
    ...(validation.config.provider === 'deepseek' ? { reasoningEffort: 'none' as const } : {}),
    timeoutMs: 20_000,
    signal: opts?.signal,
  })
}
