import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_PROVIDER_PRESETS, validateAiConfig, type AiConfig } from '../lib/aiConfig'
import { requestAiChat } from '../lib/aiClient'
import { parseOpenCodeConfig } from '../lib/openCodeConfig'
import { getOpenCodeRelayOrigin, resolveOpenCodeRequestBaseUrl } from '../lib/openCodeEndpoint'
import { injectOpenCodeRelayCsp, resolveOpenCodeRelayCspOrigin } from '../../vite.config'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('OpenCode configuration import', () => {
  it('parses JSONC V2 providers, resolves OpenCode Go, and keeps env key placeholders unresolved', () => {
    const raw = `{
      // OpenCode supports comments and trailing commas.
      "$schema": "https://opencode.ai/config.json",
      "model": "opencode-go/deepseek-v4.1-flash",
      "providers": {
        "opencode-go": {
          "settings": {
            "baseURL": "https://opencode.ai/inference/go/v1",
            "apiKey": "{env:OPENCODE_API_KEY}",
          },
          "models": {
            "deepseek-v4.1-flash": { "name": "DeepSeek V4.1 Flash" },
          },
        },
      },
    }`

    const result = parseOpenCodeConfig(raw, {
      reasoningEffort: 'low',
      temperature: 0.7,
      showCitations: true,
      webSearchEnabled: false,
      searchApiKey: '',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config).toEqual({
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: '',
      reasoningEffort: 'low',
      temperature: 0.7,
      showCitations: true,
      webSearchEnabled: false,
      searchApiKey: '',
    })
    expect(result.providerId).toBe('opencode-go')
    expect(result.needsApiKey).toBe(true)
    expect(result.envKey).toBe('OPENCODE_API_KEY')
  })

  it('maps legacy provider entries by endpoint, imports literal keys, and resolves modelID aliases', () => {
    const result = parseOpenCodeConfig(`{
      "model": "acme/fast",
      "provider": {
        "acme": {
          "npm": "@ai-sdk/openai-compatible",
          "api": "https://api.openai.com/v1",
          "options": { "apiKey": "sk-imported-key" },
          "models": { "fast": { "modelID": "gpt-4o-mini" } }
        }
      }
    }`)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-imported-key',
    })
    expect(result.needsApiKey).toBe(false)
    expect(result.providerId).toBe('acme')
  })

  it('derives current OpenCode Go and Console endpoints when config omits baseURL', () => {
    const go = parseOpenCodeConfig(`{
      "model": "opencode-go/kimi-k2.5",
      "providers": { "opencode-go": { "env": ["OPENCODE_API_KEY"] } }
    }`)
    expect(go.ok).toBe(true)
    if (go.ok) {
      expect(go.config).toMatchObject({
        provider: 'opencode',
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        model: 'kimi-k2.5',
      })
      expect(go.envKey).toBe('OPENCODE_API_KEY')
    }

    const consoleConfig = parseOpenCodeConfig(`{
      "model": "opencode/gpt-6.1-sol",
      "providers": { "opencode": {} }
    }`)
    expect(consoleConfig.ok).toBe(true)
    if (consoleConfig.ok) {
      expect(consoleConfig.config).toMatchObject({
        provider: 'opencode',
        baseUrl: 'https://opencode.ai/inference/openai/v1',
        model: 'gpt-6.1-sol',
      })
    }
  })

  it('rejects malformed JSON, unresolved baseURL env placeholders, and non-allowlisted origins', () => {
    expect(parseOpenCodeConfig('{ broken')).toMatchObject({ ok: false })
    expect(parseOpenCodeConfig('{"model":"constructor/x"}')).toMatchObject({ ok: false })
    expect(
      parseOpenCodeConfig(`{
        "model": "opencode-go/demo",
        "providers": { "opencode-go": { "settings": { "baseURL": "{env:OPENCODE_BASE_URL}" } } }
      }`),
    ).toMatchObject({ ok: false, error: expect.stringContaining('环境变量') })
    expect(
      parseOpenCodeConfig(`{
        "model": "deepseek/deepseek-flash",
        "provider": { "deepseek": { "options": { "baseURL": "https://evil.example.com/v1", "apiKey": "sk-x" } } }
      }`),
    ).toMatchObject({ ok: false, error: expect.stringContaining('域名') })
  })
})

describe('OpenCode provider request integration', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('exposes OpenCode in presets and keeps its origin inside the CSP allowlist', () => {
    expect(AI_PROVIDER_PRESETS.find((preset) => preset.id === 'opencode')).toMatchObject({
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      defaultModel: 'deepseek-v4.1-flash',
    })
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8')
    expect(html).toContain('https://opencode.ai')
  })

  it('sends a stable x-opencode-session header for OpenCode conversations', async () => {
    const config: AiConfig = {
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: 'oc_sk_test_key',
      reasoningEffort: 'high',
      temperature: 0.3,
      showCitations: false,
      webSearchEnabled: false,
      searchApiKey: '',
    }
    const seen: Array<{ url: string; headers: Record<string, string> }> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seen.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
      })
      return jsonResponse({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    })

    await requestAiChat(config, [{ role: 'user', content: '第一问' }], {
      sessionId: 'ses_student_conversation_1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    await requestAiChat(config, [{ role: 'user', content: '追问' }], {
      sessionId: 'ses_student_conversation_1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    await requestAiChat(config, [{ role: 'user', content: '新会话' }], {
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(seen[0].url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions')
    expect(seen[0].headers.Authorization).toBe('Bearer oc_sk_test_key')
    expect(seen[0].headers['x-opencode-session']).toBe('ses_student_conversation_1')
    expect(seen[1].headers['x-opencode-session']).toBe(seen[0].headers['x-opencode-session'])
    expect(seen[2].headers['x-opencode-session']).toMatch(/^ses_[A-Za-z0-9_-]{8,}$/)
  })

  it('canonicalizes legacy OpenCode Go and Console base URLs and resolves relay paths', () => {
    const go = validateAiConfig({
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/inference/go/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: 'oc_sk_test_key',
    })
    expect(go.ok).toBe(true)
    if (go.ok) expect(go.config.baseUrl).toBe('https://opencode.ai/inference/go/openai/v1')

    const consoleConfig = validateAiConfig({
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/zen/v1',
      model: 'gpt-6.1-sol',
      apiKey: 'oc_sk_test_key',
    })
    expect(consoleConfig.ok).toBe(true)
    if (consoleConfig.ok) expect(consoleConfig.config.baseUrl).toBe('https://opencode.ai/inference/openai/v1')

    expect(resolveOpenCodeRequestBaseUrl('https://opencode.ai/inference/go/v1', null)).toBe(
      'https://opencode.ai/inference/go/openai/v1',
    )
    expect(
      resolveOpenCodeRequestBaseUrl(
        'https://opencode.ai/inference/go/openai/v1',
        'https://learnloop-relay.workers.dev',
      ),
    ).toBe('https://learnloop-relay.workers.dev/api/opencode/go/v1')
    expect(
      resolveOpenCodeRequestBaseUrl('https://opencode.ai/inference/openai/v1', 'https://learnloop-relay.workers.dev'),
    ).toBe('https://learnloop-relay.workers.dev/api/opencode/openai/v1')
  })

  it('uses an explicitly configured relay origin and detects same-origin worker mode', async () => {
    vi.stubEnv('VITE_OPENCODE_RELAY_ORIGIN', 'https://learnloop-relay.workers.dev')
    expect(getOpenCodeRelayOrigin()).toBe('https://learnloop-relay.workers.dev')

    const seen: string[] = []
    const fetchMock = vi.fn(async (url: string | URL) => {
      seen.push(String(url))
      return jsonResponse({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    })
    const config: AiConfig = {
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/inference/go/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: 'oc_sk_test_key',
      reasoningEffort: 'high',
      temperature: 0.3,
      showCitations: false,
      webSearchEnabled: false,
      searchApiKey: '',
    }

    await requestAiChat(config, [{ role: 'user', content: 'hi' }], {
      sessionId: 'ses_relay_test_1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(seen).toEqual(['https://learnloop-relay.workers.dev/api/opencode/go/v1/chat/completions'])

    vi.unstubAllEnvs()
    vi.stubGlobal('location', { origin: 'https://same-origin.example' })
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === 'meta[name="learnloop-opencode-relay"]' ? { getAttribute: () => 'same-origin' } : null,
    })
    expect(getOpenCodeRelayOrigin()).toBe('https://same-origin.example')
  })

  it('reports the OpenCode CORS blocker instead of blaming the API key', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const config: AiConfig = {
      provider: 'opencode',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: 'oc_sk_test_key',
      reasoningEffort: 'high',
      temperature: 0.3,
      showCitations: false,
      webSearchEnabled: false,
      searchApiKey: '',
    }
    await expect(
      requestAiChat(config, [{ role: 'user', content: 'hi' }], {
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'network',
      message: expect.stringContaining('CORS'),
    })
  })

  it('injects only one exact relay origin into CSP and rejects non-origin values', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8')
    expect(resolveOpenCodeRelayCspOrigin('https://relay.example/')).toBe('https://relay.example')
    expect(resolveOpenCodeRelayCspOrigin('https://relay.example/path')).toBeNull()
    expect(resolveOpenCodeRelayCspOrigin('http://relay.example')).toBeNull()

    const withRelay = injectOpenCodeRelayCsp(html, 'https://relay.example')
    expect(withRelay).toContain('https://relay.example; manifest-src')
    expect(withRelay).not.toMatch(/connect-src[^;]*\*/)
    expect(injectOpenCodeRelayCsp(withRelay, 'https://relay.example')).toBe(withRelay)
  })
  it('wires the settings card import controls to the parser', () => {
    const card = fs.readFileSync(
      path.join(process.cwd(), 'src/components/settings/AiAssistantSettingsCard.tsx'),
      'utf8',
    )
    expect(card).toContain('parseOpenCodeConfig')
    expect(card).toContain('openCodeConfigText')
    expect(card).toContain('id="opencode-config-file"')
    expect(card).toContain('OpenCode 配置内容')
  })
})
