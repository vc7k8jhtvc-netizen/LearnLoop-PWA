import { hasIndexedDb, idbGetRaw, unwrapEnvelope } from './idbClient'
import { AI_CONFIG_KEY } from './storageSettings'
import { DELETE_SENTINEL, enqueueWrite, observeRevision } from './storageWriteQueue'
import { OPENCODE_GO_BASE_URL, canonicalizeOpenCodeBaseUrl } from './openCodeEndpoint'

export { AI_CONFIG_KEY }

export type AiProviderId =
  'deepseek' | 'opencode' | 'qwen' | 'moonshot' | 'zhipu' | 'siliconflow' | 'openai' | 'openrouter'

export type AiReasoningEffort = 'none' | 'low' | 'high' | 'max'

export interface AiReasoningEffortOption {
  id: AiReasoningEffort
  label: string
  hint: string
}

export const AI_REASONING_EFFORT_OPTIONS: readonly AiReasoningEffortOption[] = [
  { id: 'none', label: '关闭', hint: '关闭思考模式，模型温度设置生效，响应更快。' },
  { id: 'low', label: '低', hint: '轻度思考，速度更快。' },
  { id: 'high', label: '高（推荐）', hint: 'DeepSeek 默认档位，兼顾质量与耗时。' },
  { id: 'max', label: '最高', hint: '最深入思考，耗时与 token 消耗更高。' },
]

export const DEFAULT_AI_REASONING_EFFORT: AiReasoningEffort = 'high'
export const DEFAULT_AI_TEMPERATURE = 0.3
export const DEFAULT_AI_SHOW_CITATIONS = false
export const DEFAULT_AI_WEB_SEARCH_ENABLED = false
const MIN_AI_TEMPERATURE = 0
const MAX_AI_TEMPERATURE = 2

export interface AiProviderPreset {
  id: AiProviderId
  label: string
  baseUrl: string
  defaultModel: string
  hint: string
}

const LEGACY_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1'
const LEGACY_DEEPSEEK_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner'])

export interface AiConfig {
  provider: AiProviderId
  baseUrl: string
  model: string
  apiKey: string
  reasoningEffort: AiReasoningEffort
  temperature: number
  /** Whether replies list server-returned web citations; off by default. */
  showCitations: boolean
  /** Standalone search capability; the model requests a search only when needed. */
  webSearchEnabled: boolean
  /** Dedicated DeepSeek Search API key; DeepSeek models fall back to apiKey when blank. */
  searchApiKey: string
}

/**
 * Curated OpenAI-compatible channels. Every origin here must stay in sync with the
 * `connect-src` allowlist in index.html (guarded by tests).
 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    hint: 'OpenAI 兼容接口；默认 deepseek-flash，AI 讲解与追问由模型按需自主联网检索（官方推荐使用 deepseek-flash），也可手动改为 deepseek-v4-pro',
  },
  {
    id: 'opencode',
    label: 'OpenCode（Go / Console）',
    baseUrl: OPENCODE_GO_BASE_URL,
    defaultModel: 'deepseek-v4.1-flash',
    hint: 'OpenCode Go 的 OpenAI 兼容接口；官方协议不返回浏览器所需的 CORS 预检，需通过同源中转 Worker 或改用其他直连渠道。Go / Console 地址会自动规范化并携带稳定会话头',
  },
  {
    id: 'qwen',
    label: '通义千问（兼容模式）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    hint: '阿里云百炼 OpenAI 兼容接口',
  },
  {
    id: 'moonshot',
    label: 'Kimi（Moonshot）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    hint: 'Moonshot OpenAI 兼容接口',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    hint: '智谱开放平台 OpenAI 兼容接口',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    hint: 'SiliconFlow OpenAI 兼容接口',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    hint: '需网络环境可访问 OpenAI',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    hint: 'OpenRouter 多模型聚合接口',
  },
] as const

export const AI_ALLOWED_ORIGINS: readonly string[] = Array.from(
  new Set(AI_PROVIDER_PRESETS.map((preset) => new URL(preset.baseUrl).origin)),
)

export const DEFAULT_AI_PROVIDER_ID: AiProviderId = 'deepseek'

export function isKnownAiProviderId(id: unknown): id is AiProviderId {
  return typeof id === 'string' && AI_PROVIDER_PRESETS.some((preset) => preset.id === id)
}

export function getAiProviderPreset(id: string | undefined): AiProviderPreset {
  return (
    AI_PROVIDER_PRESETS.find((preset) => preset.id === id) ??
    AI_PROVIDER_PRESETS.find((preset) => preset.id === DEFAULT_AI_PROVIDER_ID)!
  )
}

export function createEmptyAiConfig(providerId: AiProviderId = DEFAULT_AI_PROVIDER_ID): AiConfig {
  const preset = getAiProviderPreset(providerId)
  return {
    provider: preset.id,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    apiKey: '',
    reasoningEffort: DEFAULT_AI_REASONING_EFFORT,
    temperature: DEFAULT_AI_TEMPERATURE,
    showCitations: DEFAULT_AI_SHOW_CITATIONS,
    webSearchEnabled: providerId === 'deepseek',
    searchApiKey: '',
  }
}

export function changeAiProvider(config: AiConfig, providerId: string): AiConfig {
  const preset = getAiProviderPreset(providerId)
  return {
    ...config,
    provider: preset.id,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    apiKey: '',
  }
}

function normalizeReasoningEffort(raw: unknown, fallback: AiReasoningEffort): AiReasoningEffort {
  return typeof raw === 'string' && AI_REASONING_EFFORT_OPTIONS.some((option) => option.id === raw)
    ? (raw as AiReasoningEffort)
    : fallback
}

function parseTemperatureNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string' && raw.trim()) return Number(raw)
  return Number.NaN
}

function sanitizeTemperature(raw: unknown): number {
  const value = parseTemperatureNumber(raw)
  if (!Number.isFinite(value)) return DEFAULT_AI_TEMPERATURE
  return Math.round(Math.min(MAX_AI_TEMPERATURE, Math.max(MIN_AI_TEMPERATURE, value)) * 10) / 10
}

function validateTemperature(raw: unknown): { ok: true; value: number } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: DEFAULT_AI_TEMPERATURE }
  const value = parseTemperatureNumber(raw)
  if (!Number.isFinite(value) || value < MIN_AI_TEMPERATURE || value > MAX_AI_TEMPERATURE) return { ok: false }
  return { ok: true, value: Math.round(value * 10) / 10 }
}

/**
 * Normalizes an OpenAI-compatible base URL. Rejects non-HTTPS schemes, embedded
 * credentials, query strings, fragments, and traversal-looking paths.
 */
export function normalizeAiBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.includes('%') || trimmed.includes('\\')) return null
  const schemeMatch = /^https:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(trimmed)
  if (!schemeMatch) return null
  const rawPath = schemeMatch[2] ?? ''
  if (rawPath.includes('..') || rawPath.includes('//')) return null
  if (!/^[A-Za-z0-9/_.-]*$/.test(rawPath)) return null
  if (rawPath.split('/').some((seg) => seg === '.' || seg === '..')) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.search || parsed.hash) return null
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

export function isAllowedAiBaseUrl(raw: unknown): boolean {
  const normalized = normalizeAiBaseUrl(raw)
  if (!normalized) return false
  return AI_ALLOWED_ORIGINS.includes(new URL(normalized).origin)
}

/**
 * Binds a configured endpoint to the selected provider's official origin so a
 * retained API key can never be re-routed to another allowlisted vendor merely
 * by editing the Base URL text field.
 */
export function isAiBaseUrlAllowedForProvider(providerId: string, raw: unknown): boolean {
  if (!isKnownAiProviderId(providerId)) return false
  const normalized = normalizeAiBaseUrl(raw)
  if (!normalized) return false
  const preset = getAiProviderPreset(providerId)
  return new URL(normalized).origin === new URL(preset.baseUrl).origin
}

export interface SanitizeAiConfigOptions {
  /** Only legacy unversioned records migrate DeepSeek /v1 & chat/reasoner defaults. */
  migrateLegacyDeepSeek?: boolean
}

export function sanitizeAiConfig(raw: unknown, opts?: SanitizeAiConfigOptions): AiConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  // Unknown/removed providers must not inherit a key that belonged to another vendor.
  if (obj.provider !== undefined && !isKnownAiProviderId(obj.provider)) return createEmptyAiConfig()
  const preset = getAiProviderPreset(typeof obj.provider === 'string' ? obj.provider : undefined)
  const normalizedUrl = normalizeAiBaseUrl(obj.baseUrl)
  const canonicalUrl =
    preset.id === 'opencode' && normalizedUrl ? canonicalizeOpenCodeBaseUrl(normalizedUrl) : normalizedUrl
  let baseUrl = canonicalUrl && isAiBaseUrlAllowedForProvider(preset.id, canonicalUrl) ? canonicalUrl : preset.baseUrl
  let model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim().slice(0, 120) : preset.defaultModel
  if (preset.id === 'deepseek' && opts?.migrateLegacyDeepSeek !== false) {
    if (baseUrl === LEGACY_DEEPSEEK_BASE_URL) baseUrl = preset.baseUrl
    if (LEGACY_DEEPSEEK_MODELS.has(model)) model = preset.defaultModel
  }
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim().slice(0, 512) : ''
  const reasoningEffort = normalizeReasoningEffort(obj.reasoningEffort, DEFAULT_AI_REASONING_EFFORT)
  const temperature = sanitizeTemperature(obj.temperature)
  const showCitations = typeof obj.showCitations === 'boolean' ? obj.showCitations : DEFAULT_AI_SHOW_CITATIONS
  const webSearchEnabled = typeof obj.webSearchEnabled === 'boolean' ? obj.webSearchEnabled : preset.id === 'deepseek'
  const searchApiKey = typeof obj.searchApiKey === 'string' ? obj.searchApiKey.trim().slice(0, 512) : ''
  return {
    provider: preset.id,
    baseUrl,
    model,
    apiKey,
    reasoningEffort,
    temperature,
    showCitations,
    webSearchEnabled,
    searchApiKey,
  }
}

export type AiConfigValidation = { ok: true; config: AiConfig } | { ok: false; error: string }

export function validateAiConfig(raw: unknown): AiConfigValidation {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  if (obj.provider !== undefined && !isKnownAiProviderId(obj.provider)) {
    return { ok: false, error: '模型渠道无效，请重新选择内置渠道' }
  }
  const preset = getAiProviderPreset(typeof obj.provider === 'string' ? obj.provider : undefined)
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : ''
  const searchApiKey = typeof obj.searchApiKey === 'string' ? obj.searchApiKey.trim() : ''
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''
  const rawNormalizedUrl = normalizeAiBaseUrl(obj.baseUrl)
  const normalizedUrl =
    preset.id === 'opencode' && rawNormalizedUrl ? canonicalizeOpenCodeBaseUrl(rawNormalizedUrl) : rawNormalizedUrl
  const rawReasoningEffort = obj.reasoningEffort
  const reasoningEffort =
    rawReasoningEffort === undefined || rawReasoningEffort === null
      ? DEFAULT_AI_REASONING_EFFORT
      : typeof rawReasoningEffort === 'string' &&
          AI_REASONING_EFFORT_OPTIONS.some((option) => option.id === rawReasoningEffort)
        ? (rawReasoningEffort as AiReasoningEffort)
        : null
  const temperature = validateTemperature(obj.temperature)
  const showCitations =
    obj.showCitations === undefined || obj.showCitations === null
      ? DEFAULT_AI_SHOW_CITATIONS
      : typeof obj.showCitations === 'boolean'
        ? obj.showCitations
        : null
  const webSearchEnabled =
    obj.webSearchEnabled === undefined || obj.webSearchEnabled === null
      ? DEFAULT_AI_WEB_SEARCH_ENABLED
      : typeof obj.webSearchEnabled === 'boolean'
        ? obj.webSearchEnabled
        : null

  if (!apiKey) return { ok: false, error: '请填写 API Key' }
  if (apiKey.length > 512) return { ok: false, error: 'API Key 过长，请检查是否粘贴了多余内容' }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    return { ok: false, error: 'API Key 包含空格、换行或非 ASCII 字符，请重新粘贴' }
  }
  if (searchApiKey.length > 512) return { ok: false, error: '搜索 API Key 过长，请检查是否粘贴了多余内容' }
  if (searchApiKey && !/^[\x21-\x7e]+$/.test(searchApiKey)) {
    return { ok: false, error: '搜索 API Key 包含空格、换行或非 ASCII 字符，请重新粘贴' }
  }
  if (!reasoningEffort) return { ok: false, error: '思考深度档位无效，请重新选择' }
  if (!temperature.ok) return { ok: false, error: '模型温度必须在 0 到 2 之间' }
  if (showCitations === null) return { ok: false, error: '参考来源显示设置无效，请重新切换开关' }
  if (webSearchEnabled === null) return { ok: false, error: '联网搜索开关状态无效，请重新切换开关' }
  if (!model) return { ok: false, error: '请填写模型名称' }
  if (model.length > 120) return { ok: false, error: '模型名称过长' }
  if (!normalizedUrl) {
    return { ok: false, error: '接口地址必须是有效的 HTTPS 地址，且不能包含账号密码、查询参数或锚点' }
  }
  if (!isAllowedAiBaseUrl(normalizedUrl)) {
    return { ok: false, error: '接口地址域名不在受支持渠道列表内，请选择内置渠道或使用其官方域名' }
  }
  if (!isAiBaseUrlAllowedForProvider(preset.id, normalizedUrl)) {
    return {
      ok: false,
      error: `接口地址必须属于当前所选渠道「${preset.label}」的官方域名；如需切换厂商，请先更改模型渠道`,
    }
  }

  return {
    ok: true,
    config: {
      provider: preset.id,
      baseUrl: normalizedUrl,
      model,
      apiKey,
      reasoningEffort,
      temperature: temperature.value,
      showCitations,
      webSearchEnabled,
      searchApiKey,
    },
  }
}

export function isAiConfigReady(config: AiConfig): boolean {
  const apiKey = config.apiKey.trim()
  return Boolean(
    isKnownAiProviderId(config.provider) &&
    apiKey &&
    /^[\x21-\x7e]+$/.test(apiKey) &&
    config.model.trim() &&
    isAllowedAiBaseUrl(config.baseUrl) &&
    isAiBaseUrlAllowedForProvider(config.provider, config.baseUrl),
  )
}

export async function loadAiConfig(): Promise<AiConfig> {
  try {
    const raw = await idbGetRaw(AI_CONFIG_KEY)
    const unwrapped = unwrapEnvelope<unknown>(raw)
    if (unwrapped) {
      observeRevision(AI_CONFIG_KEY, unwrapped.revision)
      const isLegacyUnversioned = (unwrapped.schemaVersion ?? 1) < 2
      return sanitizeAiConfig(unwrapped.data, { migrateLegacyDeepSeek: isLegacyUnversioned })
    }
  } catch {
    // Fall back to an empty configuration when IndexedDB is unavailable.
  }
  return createEmptyAiConfig()
}

export async function saveAiConfig(input: AiConfig): Promise<AiConfig> {
  const validation = validateAiConfig(input)
  if (!validation.ok) {
    throw new Error(validation.error)
  }
  if (!hasIndexedDb()) {
    throw new Error('当前浏览器无法使用 IndexedDB，暂时无法安全保存 AI 配置')
  }
  await enqueueWrite(AI_CONFIG_KEY, validation.config)
  return validation.config
}

export async function clearAiConfig(): Promise<void> {
  if (!hasIndexedDb()) return
  await enqueueWrite(AI_CONFIG_KEY, DELETE_SENTINEL)
}
