import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeIdb } from './helpers/aiAssistantIdbMock'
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
  modelSupportsVision,
  normalizeAiBaseUrl,
  sanitizeAiConfig,
  saveAiConfig,
  updateAiShowCitationsPreference,
  validateAiConfig,
  type AiConfig,
} from '../lib/aiConfig'
import { computeAnswerDigest } from '../lib/aiGradeBinding'
import type { Question } from '../types'
import { ROOT, VALID_CONFIG } from './helpers/aiAssistantTestSupport'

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

  it('clears stored keys when provider is missing or the base URL is not whitelisted, and allow-lists vision models', () => {
    const externalWithoutProvider = sanitizeAiConfig({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-other-vendor',
    })
    expect(externalWithoutProvider).toEqual(createEmptyAiConfig())
    expect(externalWithoutProvider.apiKey).toBe('')
    expect(sanitizeAiConfig({ baseUrl: 'http://bad', model: 'deepseek-flash', apiKey: 'sk-http' })).toEqual(
      createEmptyAiConfig(),
    )
    expect(sanitizeAiConfig({ apiKey: 'sk-no-url', model: 'deepseek-flash' })).toEqual(createEmptyAiConfig())
    // Provider-less records with the whitelisted DeepSeek URL remain supported (existing stored shape).
    expect(sanitizeAiConfig({ ...VALID_CONFIG }).apiKey).toBe('sk-test-secret-key')

    expect(modelSupportsVision('deepseek-flash')).toBe(true)
    expect(modelSupportsVision(' DeepSeek/DeepSeek-Flash ')).toBe(true)
    expect(modelSupportsVision('deepseek:deepseek-flash')).toBe(true)
    expect(modelSupportsVision('openrouter/deepseek/deepseek-flash')).toBe(true)
    for (const nonVision of [
      'deepseek-v4-pro',
      'deepseek-v4-flash',
      'deepseek-chat',
      'deepseek-reasoner',
      'deepseek/deepseek-chat',
      'unknown-model',
      'unknown/flash',
      '',
    ]) {
      expect(modelSupportsVision(nonVision)).toBe(false)
    }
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

describe('AI grade payload validation guards', () => {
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
