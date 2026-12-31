import { hasIndexedDb, idbGetRaw, idbPutRaw, idbUpdateRaw, unwrapEnvelope, type StorageEnvelope } from './idbClient'
import { broadcastStorageUpdated } from './storageBroadcast'
import { AI_CONFIG_KEY } from './storageSettings'
import {
  DELETE_SENTINEL,
  bumpRevision,
  enqueueSerializedWrite,
  enqueueWrite,
  observeRevision,
} from './storageWriteQueue'

export { AI_CONFIG_KEY }

export type AiReasoningEffort = 'none' | 'low' | 'high' | 'max'

export interface AiReasoningEffortOption {
  id: AiReasoningEffort
  label: string
  hint: string
}

export const AI_REASONING_EFFORT_OPTIONS: readonly AiReasoningEffortOption[] = [
  { id: 'none', label: '关闭', hint: '关闭思考模式，模型温度设置生效，响应更快。' },
  { id: 'low', label: '低', hint: '轻度思考，速度更快。' },
  { id: 'high', label: '高（默认）', hint: '深度思考，兼顾质量与耗时。' },
  { id: 'max', label: '最高', hint: '最深入思考，耗时与 token 消耗更高。' },
]

export const AI_PROVIDER_LABEL = 'DeepSeek'
export const AI_DEFAULT_BASE_URL = 'https://api.deepseek.com'
export const AI_DEFAULT_MODEL = 'deepseek-flash'
export const AI_ALLOWED_ORIGINS: readonly string[] = [new URL(AI_DEFAULT_BASE_URL).origin]

export const DEFAULT_AI_REASONING_EFFORT: AiReasoningEffort = 'high'
export const DEFAULT_AI_TEMPERATURE = 0.3
export const DEFAULT_AI_SHOW_CITATIONS = true
const MIN_AI_TEMPERATURE = 0
const MAX_AI_TEMPERATURE = 2

const LEGACY_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1'
const LEGACY_DEEPSEEK_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner'])

export interface AiConfig {
  baseUrl: string
  model: string
  apiKey: string
  reasoningEffort: AiReasoningEffort
  temperature: number
  /** Whether replies list server-returned web citations; on by default. */
  showCitations: boolean
}

export function createEmptyAiConfig(): AiConfig {
  return {
    baseUrl: AI_DEFAULT_BASE_URL,
    model: AI_DEFAULT_MODEL,
    apiKey: '',
    reasoningEffort: DEFAULT_AI_REASONING_EFFORT,
    temperature: DEFAULT_AI_TEMPERATURE,
    showCitations: DEFAULT_AI_SHOW_CITATIONS,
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
 * Normalizes an HTTPS API base URL. Rejects non-HTTPS schemes, embedded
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

function isAllowedAiBaseUrl(raw: unknown): boolean {
  const normalized = normalizeAiBaseUrl(raw)
  if (!normalized) return false
  return AI_ALLOWED_ORIGINS.includes(new URL(normalized).origin)
}

export interface SanitizeAiConfigOptions {
  /** Only legacy unversioned records migrate DeepSeek /v1 & chat/reasoner defaults. */
  migrateLegacyDeepSeek?: boolean
}

export function sanitizeAiConfig(raw: unknown, opts?: SanitizeAiConfigOptions): AiConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  // Removed channels must never inherit a key that belonged to another vendor.
  if (obj.provider !== undefined && obj.provider !== 'deepseek') return createEmptyAiConfig()
  const normalizedUrl = normalizeAiBaseUrl(obj.baseUrl)
  if (!normalizedUrl || !isAllowedAiBaseUrl(normalizedUrl)) return createEmptyAiConfig()
  let baseUrl = normalizedUrl
  let model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim().slice(0, 120) : AI_DEFAULT_MODEL
  if (opts?.migrateLegacyDeepSeek !== false) {
    if (baseUrl === LEGACY_DEEPSEEK_BASE_URL) baseUrl = AI_DEFAULT_BASE_URL
    if (LEGACY_DEEPSEEK_MODELS.has(model)) model = AI_DEFAULT_MODEL
  }
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim().slice(0, 512) : ''
  const reasoningEffort = normalizeReasoningEffort(obj.reasoningEffort, DEFAULT_AI_REASONING_EFFORT)
  const temperature = sanitizeTemperature(obj.temperature)
  const showCitations = typeof obj.showCitations === 'boolean' ? obj.showCitations : DEFAULT_AI_SHOW_CITATIONS
  return {
    baseUrl,
    model,
    apiKey,
    reasoningEffort,
    temperature,
    showCitations,
  }
}

export type AiConfigValidation = { ok: true; config: AiConfig } | { ok: false; error: string }

export function validateAiConfig(raw: unknown): AiConfigValidation {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  if (obj.provider !== undefined && obj.provider !== 'deepseek') {
    return { ok: false, error: 'AI 助手仅支持 DeepSeek，请重新填写配置' }
  }
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : ''
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''
  const normalizedUrl = normalizeAiBaseUrl(obj.baseUrl ?? AI_DEFAULT_BASE_URL)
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

  if (!apiKey) return { ok: false, error: '请填写 API Key' }
  if (apiKey.length > 512) return { ok: false, error: 'API Key 过长，请检查是否粘贴了多余内容' }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    return { ok: false, error: 'API Key 包含空格、换行或非 ASCII 字符，请重新粘贴' }
  }
  if (!reasoningEffort) return { ok: false, error: '思考深度档位无效，请重新选择' }
  if (!temperature.ok) return { ok: false, error: '模型温度必须在 0 到 2 之间' }
  if (showCitations === null) return { ok: false, error: '参考来源显示设置无效，请重新切换开关' }
  if (!model) return { ok: false, error: '请填写模型名称' }
  if (model.length > 120) return { ok: false, error: '模型名称过长' }
  if (!normalizedUrl) {
    return { ok: false, error: '接口地址必须是有效的 HTTPS 地址，且不能包含账号密码、查询参数或锚点' }
  }
  if (!isAllowedAiBaseUrl(normalizedUrl)) {
    return { ok: false, error: `接口地址必须使用 DeepSeek 官方域名（${AI_DEFAULT_BASE_URL}）` }
  }

  return {
    ok: true,
    config: {
      baseUrl: normalizedUrl,
      model,
      apiKey,
      reasoningEffort,
      temperature: temperature.value,
      showCitations,
    },
  }
}

export function isAiConfigReady(config: AiConfig): boolean {
  const apiKey = config.apiKey.trim()
  return Boolean(apiKey && /^[\x21-\x7e]+$/.test(apiKey) && config.model.trim() && isAllowedAiBaseUrl(config.baseUrl))
}

// Explicit allow-list of DeepSeek models whose documented API accepts image_url content.
const VISION_MODEL_WHITELIST = new Set(['deepseek-flash'])
const VISION_MODEL_PREFIX_RE = /^(?:(?:deepseek|openrouter|siliconflow|volcengine)[/:])+/i

function normalizeVisionModelId(model: string): string {
  let normalized = model.trim().toLowerCase()
  normalized = normalized.replace(VISION_MODEL_PREFIX_RE, '')
  const slash = normalized.lastIndexOf('/')
  if (slash !== -1) normalized = normalized.slice(slash + 1)
  const colon = normalized.indexOf(':')
  if (colon !== -1) normalized = normalized.slice(0, colon)
  return normalized.trim()
}

/**
 * Only an explicit allow-list of DeepSeek models is treated as vision-capable.
 * Unknown or non-listed model names are rejected for image input.
 */
export function modelSupportsVision(model: string): boolean {
  return VISION_MODEL_WHITELIST.has(normalizeVisionModelId(model))
}

export function buildVisionUnsupportedMessage(model: string): string {
  const label = model.trim() || '未知模型'
  return `当前模型 ${label} 不支持图片输入，无法讲解带图题目；请到「设置 → AI 助手」改用 ${AI_DEFAULT_MODEL} 后重试。`
}

export interface AiConfigSnapshot {
  config: AiConfig
  revision: number
  hasStored: boolean
}

/** Loads the persisted AI config together with its storage revision baseline. */
export async function loadAiConfigSnapshot(): Promise<AiConfigSnapshot> {
  try {
    const raw = await idbGetRaw(AI_CONFIG_KEY)
    const unwrapped = unwrapEnvelope<unknown>(raw)
    if (unwrapped) {
      observeRevision(AI_CONFIG_KEY, unwrapped.revision)
      const isLegacyUnversioned = (unwrapped.schemaVersion ?? 1) < 2
      return {
        config: sanitizeAiConfig(unwrapped.data, { migrateLegacyDeepSeek: isLegacyUnversioned }),
        revision: unwrapped.revision,
        hasStored: true,
      }
    }
  } catch {
    // Fall back to an empty configuration when IndexedDB is unavailable.
  }
  return { config: createEmptyAiConfig(), revision: 0, hasStored: false }
}

export async function loadAiConfig(): Promise<AiConfig> {
  return (await loadAiConfigSnapshot()).config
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

export type GuardedAiConfigSaveResult =
  { ok: true; config: AiConfig; revision: number } | { ok: false; snapshot: AiConfigSnapshot }

/**
 * Saves an AI config only if the persisted revision and API key still match the
 * baseline this tab loaded. Prevents a stale dirty form from resurrecting a key
 * cleared in another tab or overwriting a rotated key.
 */
export async function saveAiConfigGuarded(
  input: AiConfig,
  expected: { revision: number; apiKey: string },
): Promise<GuardedAiConfigSaveResult> {
  const validation = validateAiConfig(input)
  if (!validation.ok) {
    throw new Error(validation.error)
  }
  if (!hasIndexedDb()) {
    throw new Error('当前浏览器无法使用 IndexedDB，暂时无法安全保存 AI 配置')
  }
  return enqueueSerializedWrite(async () => {
    const raw = await idbGetRaw(AI_CONFIG_KEY)
    const unwrapped = unwrapEnvelope<unknown>(raw)
    const currentRevision = unwrapped?.revision ?? 0
    const isLegacyUnversioned = unwrapped ? (unwrapped.schemaVersion ?? 1) < 2 : false
    const currentConfig = unwrapped
      ? sanitizeAiConfig(unwrapped.data, { migrateLegacyDeepSeek: isLegacyUnversioned })
      : createEmptyAiConfig()
    if (currentRevision !== expected.revision || currentConfig.apiKey !== expected.apiKey) {
      if (unwrapped) observeRevision(AI_CONFIG_KEY, unwrapped.revision)
      return {
        ok: false,
        snapshot: { config: currentConfig, revision: currentRevision, hasStored: Boolean(unwrapped) },
      }
    }
    const nextRevision = Math.max(bumpRevision(AI_CONFIG_KEY), currentRevision + 1)
    const envelope: StorageEnvelope<AiConfig> = {
      __v: 1,
      revision: nextRevision,
      savedAt: Date.now(),
      data: validation.config,
      schemaVersion: 2,
    }
    await idbPutRaw(AI_CONFIG_KEY, envelope)
    observeRevision(AI_CONFIG_KEY, nextRevision)
    broadcastStorageUpdated(AI_CONFIG_KEY, nextRevision)
    return { ok: true, config: validation.config, revision: nextRevision }
  })
}

export async function clearAiConfig(): Promise<void> {
  if (!hasIndexedDb()) return
  await enqueueWrite(AI_CONFIG_KEY, DELETE_SENTINEL)
}

/**
 * Atomically flips only the `showCitations` preference on the freshest persisted
 * config inside a single IndexedDB read-modify-write transaction. This prevents a
 * stale tab from resurrecting a key cleared elsewhere or overwriting a rotated key.
 * Returns null without writing when the config was cleared or is not usable.
 */
export async function updateAiShowCitationsPreference(showCitations: boolean): Promise<AiConfig | null> {
  if (!hasIndexedDb()) {
    throw new Error('当前浏览器无法使用 IndexedDB，暂时无法保存参考来源偏好')
  }
  return enqueueSerializedWrite(async () => {
    const result: { config: AiConfig | null; revision: number } = { config: null, revision: 0 }
    await idbUpdateRaw(AI_CONFIG_KEY, (current) => {
      const unwrapped = unwrapEnvelope<unknown>(current)
      if (!unwrapped) return current
      const isLegacyUnversioned = (unwrapped.schemaVersion ?? 1) < 2
      const currentConfig = sanitizeAiConfig(unwrapped.data, { migrateLegacyDeepSeek: isLegacyUnversioned })
      if (!isAiConfigReady(currentConfig)) return current
      const validation = validateAiConfig({ ...currentConfig, showCitations })
      if (!validation.ok) throw new Error(validation.error)
      const nextRevision = Math.max(bumpRevision(AI_CONFIG_KEY), unwrapped.revision + 1)
      result.config = validation.config
      result.revision = nextRevision
      const envelope: StorageEnvelope<AiConfig> = {
        __v: 1,
        revision: nextRevision,
        savedAt: Date.now(),
        data: validation.config,
        schemaVersion: 2,
      }
      return envelope
    })
    if (!result.config) return null
    observeRevision(AI_CONFIG_KEY, result.revision)
    broadcastStorageUpdated(AI_CONFIG_KEY, result.revision)
    return result.config
  })
}
