import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPENCODE_RELAY_META_NAME } from '../lib/openCodeEndpoint'
import {
  DEFAULT_PAGES_ORIGIN,
  handleOpenCodeRelayRequest,
  injectOpenCodeRelayMeta,
  type OpenCodeRelayEnv,
} from '../../worker/src/index'

const RELAY_ORIGIN = 'https://relay.example'
const API_URL = `${RELAY_ORIGIN}/api/opencode/go/v1/chat/completions`
const ENV: OpenCodeRelayEnv = {
  UPSTREAM_SITE: `${DEFAULT_PAGES_ORIGIN}/LearnLoop-PWA/`,
  ALLOWED_ORIGINS: DEFAULT_PAGES_ORIGIN,
}

function apiRequest(overrides?: { origin?: string; body?: string; session?: string; auth?: string }): Request {
  const headers = new Headers({
    Origin: overrides?.origin ?? DEFAULT_PAGES_ORIGIN,
    Authorization: overrides?.auth ?? 'Bearer oc_sk_worker_test_key',
    'Content-Type': 'application/json',
    'x-opencode-session': overrides?.session ?? 'ses_worker_conversation_1',
  })
  return new Request(API_URL, {
    method: 'POST',
    headers,
    body:
      overrides?.body ?? JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }] }),
  })
}

describe('OpenCode Worker relay', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers CORS preflight only for allowlisted origins', async () => {
    const fetchMock = vi.fn()
    const preflight = new Request(API_URL, {
      method: 'OPTIONS',
      headers: {
        Origin: DEFAULT_PAGES_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type,x-opencode-session',
      },
    })
    const response = await handleOpenCodeRelayRequest(preflight, ENV, fetchMock as unknown as typeof fetch)
    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(DEFAULT_PAGES_ORIGIN)
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')
    expect(fetchMock).not.toHaveBeenCalled()

    const denied = await handleOpenCodeRelayRequest(
      new Request(API_URL, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('forwards Go and Console chat requests to fixed official endpoints without logging the key', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), init: init ?? {} })
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'x-opencode-log-id': 'log_test_1' },
      })
    })

    const goResponse = await handleOpenCodeRelayRequest(apiRequest(), ENV, fetchMock as unknown as typeof fetch)
    expect(goResponse.status).toBe(200)
    expect(goResponse.headers.get('Access-Control-Allow-Origin')).toBe(DEFAULT_PAGES_ORIGIN)
    expect(goResponse.headers.get('Access-Control-Expose-Headers')).toContain('x-opencode-log-id')
    expect(goResponse.headers.get('Cache-Control')).toBe('no-store')
    expect(seen[0].url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions')

    const forwardedHeaders = new Headers(seen[0].init.headers)
    expect(forwardedHeaders.get('Authorization')).toBe('Bearer oc_sk_worker_test_key')
    expect(forwardedHeaders.get('x-opencode-session')).toBe('ses_worker_conversation_1')
    expect(forwardedHeaders.get('User-Agent')).toBe('LearnLoop-PWA-OpenCode-Relay/1.0')

    await handleOpenCodeRelayRequest(
      new Request(`${RELAY_ORIGIN}/api/opencode/openai/v1/chat/completions`, {
        method: 'POST',
        headers: {
          Origin: RELAY_ORIGIN,
          Authorization: 'Bearer oc_sk_worker_test_key',
          'Content-Type': 'application/json',
          'x-opencode-session': 'ses_worker_conversation_1',
        },
        body: JSON.stringify({ model: 'gpt-6.1-sol', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(seen[1].url).toBe('https://opencode.ai/inference/openai/v1/chat/completions')
    expect(logSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('rejects missing sessions, invalid keys, disallowed origins, and oversized bodies before upstream', async () => {
    const fetchMock = vi.fn()
    const invalidSession = await handleOpenCodeRelayRequest(
      apiRequest({ session: 'short' }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(invalidSession.status).toBe(400)

    const invalidKey = await handleOpenCodeRelayRequest(
      apiRequest({ auth: 'Basic abc' }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(invalidKey.status).toBe(401)

    const denied = await handleOpenCodeRelayRequest(
      apiRequest({ origin: 'https://evil.example' }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(denied.status).toBe(403)

    const oversized = await handleOpenCodeRelayRequest(
      apiRequest({ body: JSON.stringify({ model: 'x', messages: 'x'.repeat(600 * 1024) }) }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(oversized.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('blocks upstream redirects and reports the relay upstream failure cleanly', async () => {
    const redirectFetch = vi.fn(
      async () => new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }),
    )
    const redirected = await handleOpenCodeRelayRequest(apiRequest(), ENV, redirectFetch as unknown as typeof fetch)
    expect(redirected.status).toBe(502)
    expect(await redirected.json()).toMatchObject({ error: { code: 'redirect_blocked' } })

    const failingFetch = vi.fn(async () => {
      throw new TypeError('network down')
    })
    const failed = await handleOpenCodeRelayRequest(apiRequest(), ENV, failingFetch as unknown as typeof fetch)
    expect(failed.status).toBe(502)
    expect(await failed.json()).toMatchObject({ error: { code: 'bad_gateway' } })
  })

  it('serves the static PWA through the worker and injects the same-origin relay marker', async () => {
    const seen: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      seen.push(url)
      if (url === `${DEFAULT_PAGES_ORIGIN}/LearnLoop-PWA/`) {
        return new Response('<!doctype html><html><head><title>LearnLoop</title></head><body></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': '999' },
        })
      }
      return new Response('console.log("ok")', {
        status: 200,
        headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
      })
    })

    const htmlResponse = await handleOpenCodeRelayRequest(
      new Request(`${RELAY_ORIGIN}/`, { headers: { Accept: 'text/html' } }),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    const html = await htmlResponse.text()
    expect(html).toContain(`<meta name="${OPENCODE_RELAY_META_NAME}" content="same-origin" />`)
    expect(htmlResponse.headers.get('Content-Length')).toBeNull()

    const assetResponse = await handleOpenCodeRelayRequest(
      new Request(`${RELAY_ORIGIN}/assets/app.js`),
      ENV,
      fetchMock as unknown as typeof fetch,
    )
    expect(assetResponse.status).toBe(200)
    expect(await assetResponse.text()).toBe('console.log("ok")')
    expect(seen).toEqual([
      `${DEFAULT_PAGES_ORIGIN}/LearnLoop-PWA/`,
      `${DEFAULT_PAGES_ORIGIN}/LearnLoop-PWA/assets/app.js`,
    ])

    expect(injectOpenCodeRelayMeta('<html></html>')).toContain(`name="${OPENCODE_RELAY_META_NAME}"`)
  })
})
