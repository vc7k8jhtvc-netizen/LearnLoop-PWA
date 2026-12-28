export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
export const OPENCODE_CONSOLE_BASE_URL = 'https://opencode.ai/inference/openai/v1'
export const OPENCODE_RELAY_META_NAME = 'learnloop-opencode-relay'

export type OpenCodeEndpointMode = 'go' | 'console'

const OPENCODE_ORIGIN = 'https://opencode.ai'

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * Accepts only an origin (no path, query, credentials, or fragment). Production builds
 * require HTTPS; loopback HTTP is accepted for local Worker development.
 */
export function normalizeOpenCodeRelayOrigin(raw: unknown, allowLoopbackHttp = false): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null
  const secure = parsed.protocol === 'https:'
  const localHttp = allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  if (!secure && !localHttp) return null
  return parsed.origin
}

function readBuildRelayOrigin(): string | null {
  try {
    return normalizeOpenCodeRelayOrigin(import.meta.env.VITE_OPENCODE_RELAY_ORIGIN, true)
  } catch {
    return null
  }
}

function readSameOriginRelayOrigin(): string | null {
  if (typeof document === 'undefined' || typeof location === 'undefined') return null
  try {
    const meta = document.querySelector(`meta[name="${OPENCODE_RELAY_META_NAME}"]`)
    if (!meta || meta.getAttribute('content')?.trim().toLowerCase() !== 'same-origin') return null
    return normalizeOpenCodeRelayOrigin(location.origin, true)
  } catch {
    return null
  }
}

/**
 * A build-time variable points the GitHub Pages app at an explicitly allowlisted
 * Worker origin; otherwise the companion Worker can serve the app and advertise
 * its same-origin relay through a meta tag.
 */
export function getOpenCodeRelayOrigin(): string | null {
  return readBuildRelayOrigin() ?? readSameOriginRelayOrigin()
}

export function isOpenCodeRelayAvailable(): boolean {
  return getOpenCodeRelayOrigin() !== null
}

function isOpenCodePath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function getOpenCodeEndpointMode(normalizedBaseUrl: string): OpenCodeEndpointMode | null {
  try {
    const parsed = new URL(normalizedBaseUrl)
    if (parsed.origin !== OPENCODE_ORIGIN) return null
    const path = parsed.pathname.replace(/\/+$/, '')
    if (
      isOpenCodePath(path, '/inference/go/openai/v1') ||
      isOpenCodePath(path, '/inference/go/v1') ||
      isOpenCodePath(path, '/zen/go/v1') ||
      path === '/zen/go'
    ) {
      return 'go'
    }
    if (isOpenCodePath(path, '/inference/openai/v1') || isOpenCodePath(path, '/zen/v1') || path === '/zen') {
      return 'console'
    }
  } catch {
    return null
  }
  return null
}

/**
 * Maps legacy OpenCode Go and Console paths to the current documented endpoints.
 * Unknown paths are left untouched so validation can reject them later if needed.
 */
export function canonicalizeOpenCodeBaseUrl(normalizedBaseUrl: string): string {
  const mode = getOpenCodeEndpointMode(normalizedBaseUrl)
  if (mode === 'go') return OPENCODE_GO_BASE_URL
  if (mode === 'console') return OPENCODE_CONSOLE_BASE_URL
  return normalizedBaseUrl
}

export function buildOpenCodeRelayBaseUrl(mode: OpenCodeEndpointMode, relayOrigin: string): string {
  const normalizedOrigin = normalizeOpenCodeRelayOrigin(relayOrigin, true)
  if (!normalizedOrigin) throw new Error('Invalid OpenCode relay origin')
  return `${normalizedOrigin}/api/opencode/${mode === 'go' ? 'go' : 'openai'}/v1`
}

/**
 * Browser requests to OpenCode's official origins are blocked by its missing CORS
 * preflight handling. When a trusted relay origin is configured, route only the two
 * documented OpenAI-compatible surfaces through that fixed-origin relay.
 */
export function resolveOpenCodeRequestBaseUrl(normalizedBaseUrl: string, relayOrigin?: string | null): string {
  const canonical = canonicalizeOpenCodeBaseUrl(normalizedBaseUrl)
  const mode = getOpenCodeEndpointMode(canonical)
  if (!mode) return canonical
  const effectiveRelay =
    relayOrigin === undefined ? getOpenCodeRelayOrigin() : normalizeOpenCodeRelayOrigin(relayOrigin, true)
  return effectiveRelay ? buildOpenCodeRelayBaseUrl(mode, effectiveRelay) : canonical
}
