import {
  AI_PROVIDER_PRESETS,
  DEFAULT_AI_REASONING_EFFORT,
  DEFAULT_AI_SHOW_CITATIONS,
  DEFAULT_AI_TEMPERATURE,
  DEFAULT_AI_WEB_SEARCH_ENABLED,
  getAiProviderPreset,
  normalizeAiBaseUrl,
  validateAiConfig,
  type AiConfig,
  type AiProviderId,
} from './aiConfig'
import { OPENCODE_CONSOLE_BASE_URL, OPENCODE_GO_BASE_URL } from './openCodeEndpoint'

export const MAX_OPENCODE_CONFIG_CHARS = 64 * 1024

type JsonRecord = Record<string, unknown>
type ImportPreferences = Partial<
  Pick<AiConfig, 'reasoningEffort' | 'temperature' | 'showCitations' | 'webSearchEnabled' | 'searchApiKey'>
>

export type OpenCodeConfigImportResult =
  | {
      ok: true
      config: AiConfig
      providerId: string
      needsApiKey: boolean
      envKey?: string
    }
  | { ok: false; error: string }

const PROVIDER_ALIASES: Readonly<Record<string, AiProviderId>> = {
  deepseek: 'deepseek',
  opencode: 'opencode',
  'opencode-go': 'opencode',
  'opencode-zen': 'opencode',
  'opencode-console': 'opencode',
  qwen: 'qwen',
  dashscope: 'qwen',
  aliyun: 'qwen',
  alibaba: 'qwen',
  tongyi: 'qwen',
  moonshot: 'moonshot',
  kimi: 'moonshot',
  zhipu: 'zhipu',
  zhipuai: 'zhipu',
  glm: 'zhipu',
  siliconflow: 'siliconflow',
  openai: 'openai',
  openrouter: 'openrouter',
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function pickString(obj: JsonRecord, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = nonEmptyString(obj[key])
    if (value) return value
  }
  return undefined
}

function stripJsonc(source: string): string {
  let withoutComments = ''
  let inString = false
  let escaped = false
  let lineComment = false
  let blockComment = false

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (lineComment) {
      if (ch === '\n' || ch === '\r') {
        lineComment = false
        withoutComments += ch
      }
      continue
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false
        i += 1
      } else if (ch === '\n' || ch === '\r') {
        withoutComments += ch
      }
      continue
    }
    if (inString) {
      withoutComments += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      withoutComments += ch
      continue
    }
    if (ch === '/' && next === '/') {
      lineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      blockComment = true
      i += 1
      continue
    }
    withoutComments += ch
  }

  let cleaned = ''
  inString = false
  escaped = false
  for (let i = 0; i < withoutComments.length; i += 1) {
    const ch = withoutComments[i]
    if (inString) {
      cleaned += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ',') {
      let lookahead = i + 1
      while (lookahead < withoutComments.length && /\s/.test(withoutComments[lookahead])) lookahead += 1
      if (withoutComments[lookahead] === '}' || withoutComments[lookahead] === ']') continue
    }
    cleaned += ch
  }
  return cleaned
}

function parseEnvReference(value: string): { matched: boolean; name?: string } {
  const trimmed = value.trim()
  const braced = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed)
  if (braced) return { matched: true, name: braced[1] }
  const dollar = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(trimmed)
  if (dollar) return { matched: true, name: dollar[1] }
  if (/^\{env:/i.test(trimmed) || /^\$\{?[A-Za-z_]/.test(trimmed)) return { matched: true }
  return { matched: false }
}

function readBaseUrl(entry: JsonRecord): string | undefined {
  for (const container of [entry.settings, entry.options]) {
    if (!isRecord(container)) continue
    const value = pickString(container, ['baseURL', 'baseUrl', 'baseurl'])
    if (value) return value
  }
  return pickString(entry, ['baseURL', 'baseUrl', 'baseurl', 'api'])
}

function readApiKey(entry: JsonRecord): { apiKey: string; envKey?: string } {
  let envKey: string | undefined
  for (const container of [entry.settings, entry.options, entry]) {
    if (!isRecord(container)) continue
    const raw = pickString(container, ['apiKey', 'apikey'])
    if (!raw) continue
    const ref = parseEnvReference(raw)
    if (ref.matched) {
      if (!envKey && ref.name) envKey = ref.name
      continue
    }
    return { apiKey: raw }
  }
  if (Array.isArray(entry.env)) {
    for (const item of entry.env) {
      const name = nonEmptyString(item)
      if (name) {
        envKey = name
        break
      }
    }
  }
  return { apiKey: '', ...(envKey ? { envKey } : {}) }
}

function collectProviderEntries(
  root: JsonRecord,
): { ok: true; entries: Array<{ id: string; entry: JsonRecord }> } | { ok: false; error: string } {
  for (const key of ['provider', 'providers']) {
    if (root[key] !== undefined && !isRecord(root[key])) {
      return { ok: false, error: `OpenCode 配置中的 ${key} 必须是 JSON 对象。` }
    }
  }
  const merged = new Map<string, JsonRecord>()
  for (const section of ['provider', 'providers']) {
    const providers = root[section]
    if (!isRecord(providers)) continue
    for (const [id, value] of Object.entries(providers)) {
      if (isRecord(value)) merged.set(id, value)
    }
  }
  return { ok: true, entries: Array.from(merged, ([id, entry]) => ({ id, entry })) }
}

function mapProviderId(id: string, baseUrl?: string): AiProviderId | undefined {
  const normalizedUrl = normalizeAiBaseUrl(baseUrl)
  if (normalizedUrl) {
    const origin = new URL(normalizedUrl).origin
    const originMatches = AI_PROVIDER_PRESETS.filter((preset) => new URL(preset.baseUrl).origin === origin)
    if (originMatches.length === 1) return originMatches[0].id
  }
  const normalizedId = id.trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(PROVIDER_ALIASES, normalizedId)
    ? PROVIDER_ALIASES[normalizedId]
    : undefined
}

function defaultBaseUrlForImport(providerId: string, mapped: AiProviderId): string {
  if (mapped !== 'opencode') return getAiProviderPreset(mapped).baseUrl
  const normalizedId = providerId.trim().toLowerCase()
  if (normalizedId.includes('go')) return OPENCODE_GO_BASE_URL
  if (normalizedId === 'opencode' || normalizedId.includes('console') || normalizedId.includes('zen')) {
    return OPENCODE_CONSOLE_BASE_URL
  }
  return getAiProviderPreset('opencode').baseUrl
}

function resolveModelId(entry: JsonRecord, requestedKey: string | undefined, fallback: string): string {
  const models = isRecord(entry.models) ? entry.models : undefined
  let key = requestedKey
  if (!key && models) key = Object.keys(models)[0]
  const modelEntry = key && models ? models[key] : undefined
  if (isRecord(modelEntry)) {
    const modelId = pickString(modelEntry, ['modelID', 'modelId'])
    if (modelId) return modelId
  }
  return key ?? fallback
}

function selectProvider(
  root: JsonRecord,
  entries: Array<{ id: string; entry: JsonRecord }>,
):
  | { ok: true; providerId: string; entry: JsonRecord; mapped: AiProviderId; requestedModel?: string }
  | { ok: false; error: string } {
  const rawModel = nonEmptyString(root.model)
  if (rawModel && parseEnvReference(rawModel).matched) {
    return { ok: false, error: 'OpenCode 配置中的 model 使用了环境变量占位符，浏览器无法解析，请填写实际模型 ID。' }
  }

  if (rawModel) {
    const slash = rawModel.indexOf('/')
    const prefix = slash > 0 ? rawModel.slice(0, slash) : undefined
    const requestedModel = slash > 0 ? rawModel.slice(slash + 1) : rawModel
    if (prefix && requestedModel) {
      const exact = entries.find((item) => item.id === prefix)
      if (exact) {
        const mapped = mapProviderId(exact.id, readBaseUrl(exact.entry))
        if (!mapped) {
          return {
            ok: false,
            error: `暂不支持 OpenCode 配置中的渠道「${exact.id}」；当前仅支持内置的 8 家官方渠道。`,
          }
        }
        return { ok: true, providerId: exact.id, entry: exact.entry, mapped, requestedModel }
      }
      const mappedPrefix = mapProviderId(prefix)
      if (mappedPrefix) {
        const matchedEntry = entries.find((item) => mapProviderId(item.id, readBaseUrl(item.entry)) === mappedPrefix)
        return {
          ok: true,
          providerId: prefix,
          entry: matchedEntry?.entry ?? {},
          mapped: mappedPrefix,
          requestedModel,
        }
      }
    }

    if (entries.length === 1) {
      const only = entries[0]
      const mapped = mapProviderId(only.id, readBaseUrl(only.entry))
      if (!mapped) {
        return {
          ok: false,
          error: `暂不支持 OpenCode 配置中的渠道「${only.id}」；当前仅支持内置的 8 家官方渠道。`,
        }
      }
      return { ok: true, providerId: only.id, entry: only.entry, mapped, requestedModel: rawModel }
    }

    return {
      ok: false,
      error: 'OpenCode 配置的 model 必须为「provider/model」格式，并对应受支持的渠道。',
    }
  }

  for (const item of entries) {
    const mapped = mapProviderId(item.id, readBaseUrl(item.entry))
    if (mapped) return { ok: true, providerId: item.id, entry: item.entry, mapped }
  }
  return { ok: false, error: '未找到受支持的 OpenCode 模型渠道，请检查 provider(s) 与 model 配置。' }
}

/**
 * Parses an OpenCode `opencode.json` / `opencode.jsonc` document entirely in the browser
 * and maps its selected provider, endpoint, model, and optional API key into LearnLoop's
 * stricter allowlisted AI configuration. Environment placeholders are never resolved.
 */
export function parseOpenCodeConfig(rawText: string, preferences?: ImportPreferences): OpenCodeConfigImportResult {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: '请粘贴 OpenCode 配置内容或选择 opencode.json / opencode.jsonc 文件。' }
  }
  if (rawText.length > MAX_OPENCODE_CONFIG_CHARS) {
    return { ok: false, error: 'OpenCode 配置过长（上限 64 KiB），请只粘贴需要的配置内容。' }
  }

  let root: unknown
  try {
    root = JSON.parse(stripJsonc(rawText.replace(/^\uFEFF/, ''))) as unknown
  } catch {
    return { ok: false, error: '无法解析 OpenCode 配置：请确认内容是有效的 JSON 或 JSONC。' }
  }
  if (!isRecord(root)) {
    return { ok: false, error: 'OpenCode 配置根节点必须是 JSON 对象。' }
  }

  const collected = collectProviderEntries(root)
  if (!collected.ok) return collected
  const selected = selectProvider(root, collected.entries)
  if (!selected.ok) return selected

  const explicitBaseUrl = readBaseUrl(selected.entry)
  if (explicitBaseUrl && parseEnvReference(explicitBaseUrl).matched) {
    return {
      ok: false,
      error: 'OpenCode 配置中的 baseURL 使用了环境变量占位符，浏览器无法解析，请填写完整的 HTTPS 接口地址。',
    }
  }
  const baseUrl = explicitBaseUrl ?? defaultBaseUrlForImport(selected.providerId, selected.mapped)
  const preset = getAiProviderPreset(selected.mapped)
  const model = resolveModelId(selected.entry, selected.requestedModel, preset.defaultModel)
  const { apiKey, envKey } = readApiKey(selected.entry)

  const validation = validateAiConfig({
    provider: selected.mapped,
    baseUrl,
    model,
    apiKey: apiKey || 'import-placeholder-key',
    reasoningEffort: preferences?.reasoningEffort ?? DEFAULT_AI_REASONING_EFFORT,
    temperature: preferences?.temperature ?? DEFAULT_AI_TEMPERATURE,
    showCitations: preferences?.showCitations ?? DEFAULT_AI_SHOW_CITATIONS,
    webSearchEnabled: preferences?.webSearchEnabled ?? DEFAULT_AI_WEB_SEARCH_ENABLED,
    searchApiKey: preferences?.searchApiKey ?? '',
  })
  if (!validation.ok) return { ok: false, error: validation.error }

  return {
    ok: true,
    config: { ...validation.config, apiKey },
    providerId: selected.providerId,
    needsApiKey: !apiKey,
    ...(!apiKey && envKey ? { envKey } : {}),
  }
}
