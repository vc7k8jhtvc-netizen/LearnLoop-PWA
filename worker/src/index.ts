export interface OpenCodeRelayEnv {
  UPSTREAM_SITE?: string
  ALLOWED_ORIGINS?: string
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export const DEFAULT_PAGES_ORIGIN = 'https://vc7k8jhtvc-netizen.github.io'
export const DEFAULT_UPSTREAM_SITE = `${DEFAULT_PAGES_ORIGIN}/LearnLoop-PWA/`

const OPENCODE_RELAY_META = '<meta name="learnloop-opencode-relay" content="same-origin" />'
const MAX_API_REQUEST_BYTES = 512 * 1024
const API_ROUTES: Readonly<Record<string, string>> = {
  '/api/opencode/go/v1/chat/completions': 'https://opencode.ai/inference/go/openai/v1/chat/completions',
  '/api/opencode/openai/v1/chat/completions': 'https://opencode.ai/inference/openai/v1/chat/completions',
}
const SAFE_STATIC_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'if-none-match',
  'if-modified-since',
  'range',
] as const
const SAFE_API_RESPONSE_HEADERS = [
  'content-type',
  'content-encoding',
  'content-length',
  'x-opencode-log-id',
  'retry-after',
  'x-request-id',
] as const

function normalizeAllowedOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null
    return parsed.origin
  } catch {
    return null
  }
}

function normalizeUpstreamSite(raw: string | undefined): URL | null {
  try {
    const parsed = new URL(raw?.trim() || DEFAULT_UPSTREAM_SITE)
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === 'localhost')) return null
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
    if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
    return parsed
  } catch {
    return null
  }
}

function readAllowedOrigins(env: OpenCodeRelayEnv): Set<string> {
  const raw = env.ALLOWED_ORIGINS?.trim()
  const origins = new Set<string>([DEFAULT_PAGES_ORIGIN])
  if (!raw) return origins
  for (const item of raw.split(',')) {
    const normalized = normalizeAllowedOrigin(item)
    if (normalized) origins.add(normalized)
  }
  return origins
}

function isAllowedRequestOrigin(origin: string | null, requestUrl: URL, env: OpenCodeRelayEnv): boolean {
  if (!origin) return false
  const normalized = normalizeAllowedOrigin(origin)
  if (!normalized) return false
  return normalized === requestUrl.origin || readAllowedOrigins(env).has(normalized)
}

function addCorsHeaders(headers: Headers, origin: string): void {
  headers.set('Access-Control-Allow-Origin', origin)
  headers.append('Vary', 'Origin')
  headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-opencode-session')
  headers.set('Access-Control-Expose-Headers', 'x-opencode-log-id, retry-after')
  headers.set('Access-Control-Max-Age', '600')
}

function jsonError(status: number, code: string, message: string, origin: string | null): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  if (origin) addCorsHeaders(headers, origin)
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers })
}

function isJsonObject(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    return false
  }
}

async function handleApiRequest(
  request: Request,
  requestUrl: URL,
  env: OpenCodeRelayEnv,
  fetchImpl: FetchLike,
): Promise<Response> {
  const upstreamUrl = API_ROUTES[requestUrl.pathname]
  const rawOrigin = request.headers.get('Origin')
  const allowedOrigin =
    rawOrigin && isAllowedRequestOrigin(rawOrigin, requestUrl, env) ? normalizeAllowedOrigin(rawOrigin) : null

  if (!upstreamUrl) return jsonError(404, 'not_found', 'Unknown OpenCode relay route.', allowedOrigin)

  if (request.method === 'OPTIONS') {
    if (!allowedOrigin) return jsonError(403, 'origin_forbidden', 'Origin is not allowed for this relay.', null)
    const headers = new Headers()
    addCorsHeaders(headers, allowedOrigin)
    return new Response(null, { status: 204, headers })
  }

  if (request.method !== 'POST') {
    return jsonError(405, 'method_not_allowed', 'Only POST is supported.', allowedOrigin)
  }
  if (!allowedOrigin) return jsonError(403, 'origin_forbidden', 'Origin is not allowed for this relay.', null)

  const authorization = request.headers.get('Authorization') ?? ''
  if (!/^Bearer [\x21-\x7e]{1,512}$/.test(authorization)) {
    return jsonError(401, 'unauthorized', 'Missing or invalid Bearer API key.', allowedOrigin)
  }

  const contentType = request.headers.get('Content-Type')?.toLowerCase() ?? ''
  if (!contentType.startsWith('application/json')) {
    return jsonError(415, 'unsupported_media_type', 'Content-Type must be application/json.', allowedOrigin)
  }

  const sessionId = request.headers.get('x-opencode-session')?.trim() ?? ''
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(sessionId)) {
    return jsonError(400, 'invalid_session', 'A valid x-opencode-session header is required.', allowedOrigin)
  }

  const contentLength = Number(request.headers.get('Content-Length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_API_REQUEST_BYTES) {
    return jsonError(413, 'payload_too_large', 'Request body is too large.', allowedOrigin)
  }

  const body = await request.text()
  if (new TextEncoder().encode(body).byteLength > MAX_API_REQUEST_BYTES) {
    return jsonError(413, 'payload_too_large', 'Request body is too large.', allowedOrigin)
  }
  if (!body || !isJsonObject(body)) {
    return jsonError(400, 'invalid_json', 'Request body must be a JSON object.', allowedOrigin)
  }

  let upstream: Response
  try {
    upstream = await fetchImpl(upstreamUrl, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-opencode-session': sessionId,
        'User-Agent': 'LearnLoop-PWA-OpenCode-Relay/1.0',
      },
      body,
      cache: 'no-store',
      redirect: 'manual',
    })
  } catch {
    return jsonError(502, 'bad_gateway', 'Unable to reach the OpenCode inference service.', allowedOrigin)
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel?.().catch(() => {})
    return jsonError(502, 'redirect_blocked', 'OpenCode returned a redirect; the relay aborted it.', allowedOrigin)
  }

  const headers = new Headers()
  for (const name of SAFE_API_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) headers.set(name, value)
  }
  headers.set('Cache-Control', 'no-store')
  addCorsHeaders(headers, allowedOrigin)
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  })
}

export function injectOpenCodeRelayMeta(html: string): string {
  if (html.includes('name="learnloop-opencode-relay"')) return html
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}\n    ${OPENCODE_RELAY_META}`)
  }
  return `${OPENCODE_RELAY_META}\n${html}`
}

async function proxySiteRequest(
  request: Request,
  requestUrl: URL,
  env: OpenCodeRelayEnv,
  fetchImpl: FetchLike,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }

  const site = normalizeUpstreamSite(env.UPSTREAM_SITE)
  if (!site) return new Response('Invalid UPSTREAM_SITE configuration', { status: 500 })

  let target: URL
  try {
    const relativePath = requestUrl.pathname.replace(/^\/+/, '') || './'
    target = new URL(relativePath, site)
  } catch {
    return new Response('Not Found', { status: 404 })
  }
  if (target.origin !== site.origin || !target.pathname.startsWith(site.pathname)) {
    return new Response('Not Found', { status: 404 })
  }
  target.search = requestUrl.search

  const requestHeaders = new Headers()
  for (const name of SAFE_STATIC_REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value) requestHeaders.set(name, value)
  }

  let upstream: Response
  try {
    upstream = await fetchImpl(target, {
      method: request.method,
      headers: requestHeaders,
      redirect: 'follow',
    })
  } catch {
    return new Response('Unable to reach the LearnLoop site upstream', { status: 502 })
  }

  const responseHeaders = new Headers(upstream.headers)
  const contentType = responseHeaders.get('Content-Type')?.toLowerCase() ?? ''
  if (request.method === 'GET' && contentType.includes('text/html')) {
    const html = injectOpenCodeRelayMeta(await upstream.text())
    responseHeaders.delete('Content-Length')
    responseHeaders.delete('Content-Encoding')
    return new Response(html, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    })
  }

  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  })
}

export async function handleOpenCodeRelayRequest(
  request: Request,
  env: OpenCodeRelayEnv = {},
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const requestUrl = new URL(request.url)
  if (requestUrl.pathname.startsWith('/api/opencode/')) {
    return handleApiRequest(request, requestUrl, env, fetchImpl)
  }
  return proxySiteRequest(request, requestUrl, env, fetchImpl)
}

export default {
  async fetch(request: Request, env: OpenCodeRelayEnv): Promise<Response> {
    return handleOpenCodeRelayRequest(request, env)
  },
}
