import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { APP_CACHE_PREFIX } from '../lib/cacheNames'
import { shouldAutoPrecacheBulkAssets } from '../lib/networkPolicy'
import {
  collectManifestDataAssets,
  computeAppShellBuildStamp,
  computeMediaHashes,
  minifyDistDataFiles,
  normalizeTextLineEndings,
} from '../../vite.config'

const ROOT_DIR = path.resolve(__dirname, '../..')

function shortSha256(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

function fullSha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function createMockSwHarness(
  fetchImpl: (req: Request, init?: RequestInit) => Promise<Response>,
  opts?: {
    buildStamp?: string
    dataStamp?: string
    mediaStamp?: string
    mediaAssets?: string[]
    mediaHashes?: Record<string, string>
    dataHashes?: Record<string, string>
    buildAssets?: string[]
    shellHashes?: Record<string, string>
    visibleSubjectCodes?: string[]
    sharedCacheStore?: Map<string, Map<string, Response>>
    dataAssets?: string[]
    registration?: { installing?: unknown; waiting?: unknown }
    navigator?: {
      userAgent?: string
      connection?: {
        type?: string
        effectiveType?: string
        saveData?: boolean
      }
    }
  },
) {
  const buildStamp = opts?.buildStamp ?? '20261129000000'
  const dataStamp = opts?.dataStamp ?? 'abc123456789'
  const mediaStamp = opts?.mediaStamp ?? 'v1'
  const mediaAssets = opts?.mediaAssets ?? []
  const swCacheSource = fs.readFileSync(path.join(ROOT_DIR, 'public/sw-cache.js'), 'utf-8')
  const swSource = fs
    .readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    .replace("importScripts('./sw-cache.js')", () => swCacheSource)
    .replace(/\/\*__CACHE_PREFIX__\*\/\s*'[^']*'/, () => `'${APP_CACHE_PREFIX}'`)
    .replace(/\/\*__VISIBLE_SUBJECT_CODES__\*\/\s*\[\]/, () =>
      JSON.stringify(opts?.visibleSubjectCodes ?? ['other_safety']),
    )
    .replace(/\/\*__NETWORK_POLICY_FN__\*\/\s*\(\)\s*=>\s*true/, () => `(${shouldAutoPrecacheBulkAssets.toString()})`)
    .replace(/__BUILD_STAMP__/g, buildStamp)
    .replace(/__DATA_STAMP__/g, dataStamp)
    .replace(/__MEDIA_STAMP__/g, mediaStamp)
    .replace(/\/\*__DATA_ASSETS__\*\/\s*\[\]/g, () => JSON.stringify(opts?.dataAssets ?? ['./data/other_safety.json']))
    .replace(/\/\*__DATA_HASHES__\*\/\s*\{\}/g, JSON.stringify(opts?.dataHashes ?? {}))
    .replace(/\/\*__MEDIA_ASSETS__\*\/\s*\[\]/g, JSON.stringify(mediaAssets))
    .replace(/\/\*__MEDIA_HASHES__\*\/\s*\{\}/g, JSON.stringify(opts?.mediaHashes ?? {}))
    .replace(/\/\*__SHELL_HASHES__\*\/\s*\{\}/g, JSON.stringify(opts?.shellHashes ?? {}))
    .replace(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/g, JSON.stringify(opts?.buildAssets ?? ['./assets/index.js']))

  const cacheStore = opts?.sharedCacheStore ?? new Map<string, Map<string, Response>>()
  const origin = 'https://example.github.io'
  const baseHref = `${origin}/LearnLoop-PWA/`

  function resolveKey(reqOrUrl: string | Request): string {
    const raw = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url
    return new URL(raw, baseHref).href
  }

  function makeCache(name: string) {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map())
    const bucket = cacheStore.get(name)!
    return {
      match: async (reqOrUrl: string | Request) => {
        const hit = bucket.get(resolveKey(reqOrUrl))
        return hit ? hit.clone() : undefined
      },
      put: async (reqOrUrl: string | Request, res: Response) => {
        bucket.set(resolveKey(reqOrUrl), res.clone())
      },
      add: async (url: string) => {
        const req = new Request(resolveKey(url))
        const res = await fetchImpl(req)
        bucket.set(resolveKey(url), res.clone())
      },
      addAll: async (urls: string[]) => {
        for (const u of urls) {
          const req = new Request(resolveKey(u))
          const res = await fetchImpl(req)
          bucket.set(resolveKey(u), res.clone())
        }
      },
      keys: async () => Array.from(bucket.keys()).map((u) => new Request(u)),
      delete: async (reqOrUrl: string | Request) => bucket.delete(resolveKey(reqOrUrl)),
    }
  }

  const cachesMock = {
    has: async (name: string) => cacheStore.has(name),
    open: async (name: string) => makeCache(name),
    keys: async () => Array.from(cacheStore.keys()),
    delete: async (name: string) => cacheStore.delete(name),
    match: async (reqOrUrl: string | Request) => {
      const k = resolveKey(reqOrUrl)
      for (const bucket of cacheStore.values()) {
        if (bucket.has(k)) return bucket.get(k)!.clone()
      }
      return undefined
    },
  }

  const listeners = new Map<string, (event: unknown) => void>()
  let skipWaitingCalls = 0
  const selfMock = {
    location: { origin, href: `${baseHref}sw.js` },
    navigator: opts?.navigator ?? {
      userAgent: 'Mozilla/5.0 (Macintosh)',
      connection: { type: 'wifi', effectiveType: '4g', saveData: false },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.set(type, fn)
    },
    skipWaiting: async () => {
      skipWaitingCalls += 1
    },
    clients: { claim: async () => {} },
    registration: opts?.registration,
  }

  // Wrap Request so relative URLs and `cache` init option work reliably across Node versions
  class SandboxRequest extends Request {
    private readonly _cacheMode: RequestCache
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      const resolvedInput = typeof input === 'string' ? resolveKey(input) : input
      const { cache, ...rest } = init ?? {}
      super(resolvedInput, rest)
      this._cacheMode = cache ?? 'default'
    }
    override get cache(): RequestCache {
      return this._cacheMode
    }
  }

  const sandbox = {
    self: selfMock,
    navigator: selfMock.navigator,
    caches: cachesMock,
    fetch: async (reqOrUrl: string | Request, init?: RequestInit) => {
      const req = typeof reqOrUrl === 'string' ? new SandboxRequest(resolveKey(reqOrUrl)) : reqOrUrl
      let res = await fetchImpl(req, init)
      if (
        res &&
        res.type !== 'opaque' &&
        (!res.headers.get('content-type') || res.headers.get('content-type')?.startsWith('text/plain'))
      ) {
        const reqPath = new URL(req.url).pathname
        const inferredType = /\.json$/i.test(reqPath)
          ? 'application/json; charset=utf-8'
          : /\.webmanifest$/i.test(reqPath)
            ? 'application/manifest+json; charset=utf-8'
            : /(?:\.html|\/)$/i.test(reqPath)
              ? 'text/html; charset=utf-8'
              : /\.css$/i.test(reqPath)
                ? 'text/css; charset=utf-8'
                : /\.m?js$/i.test(reqPath)
                  ? 'application/javascript; charset=utf-8'
                  : /\.svg$/i.test(reqPath)
                    ? 'image/svg+xml'
                    : /\.webp$/i.test(reqPath)
                      ? 'image/webp'
                      : /\.png$/i.test(reqPath)
                        ? 'image/png'
                        : /\.jpe?g$/i.test(reqPath)
                          ? 'image/jpeg'
                          : /\.(?:gif|avif|ico)$/i.test(reqPath)
                            ? 'image/png'
                            : null
        if (inferredType) {
          const headers = new Headers(res.headers)
          headers.set('Content-Type', inferredType)
          res = new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers,
          })
        }
      }

      if (res && res.type === 'default') {
        Object.defineProperty(res, 'type', { value: 'basic', configurable: true })
      }
      return res
    },
    URL,
    Response,
    Request: SandboxRequest,
    AbortController,
    crypto: globalThis.crypto,
    TextDecoder,
    TextEncoder,
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    Promise,
    Set,
    Array,
  }

  vm.runInNewContext(swSource, sandbox)

  return {
    cacheStore,
    baseHref,
    async dispatchLifecycle(type: 'install' | 'activate') {
      const waits: Promise<unknown>[] = []
      const handler = listeners.get(type)!
      handler({ waitUntil: (p: Promise<unknown>) => waits.push(p) })
      await Promise.all(waits)
    },
    get skipWaitingCalls() {
      return skipWaitingCalls
    },
    async dispatchMessage(
      data: unknown,
      port?: { postMessage: (value: unknown) => void },
      eventInit?: { origin?: string; source?: { url?: string } | null },
    ) {
      const waits: Promise<unknown>[] = []
      const handler = listeners.get('message')!
      handler({
        data,
        ports: port ? [port] : [],
        origin: eventInit && 'origin' in eventInit ? eventInit.origin : origin,
        source: eventInit && 'source' in eventInit ? eventInit.source : { url: baseHref },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      })
      await Promise.all(waits)
    },
    async dispatchFetch(request: {
      url: string
      method?: string
      mode?: string
      cache?: RequestCache
      clientId?: string
      headers?: Record<string, string>
    }): Promise<Response | null> {
      let responsePromise: Promise<Response> | null = null
      const waits: Promise<unknown>[] = []
      const handler = listeners.get('fetch')!
      handler({
        clientId: request.clientId,
        request: {
          url: request.url,
          method: request.method ?? 'GET',
          mode: request.mode ?? 'cors',
          cache: request.cache ?? 'default',
          headers: new Headers(request.headers),
        },
        respondWith: (p: Promise<Response>) => {
          responsePromise = p
        },
        waitUntil: (p: Promise<unknown>) => {
          waits.push(p)
        },
      })
      const response: Response | null = responsePromise ? await responsePromise : null
      await Promise.all(waits)
      return response
    },
  }
}

describe('service worker and CSP security configuration', () => {
  it('scopes cache cleanup strictly to learnloop-pwa- prefix and avoids hardcoded pack filenames', () => {
    const swText =
      fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8') +
      '\n' +
      fs.readFileSync(path.join(ROOT_DIR, 'public/sw-cache.js'), 'utf-8')
    expect(swText).toMatch(/const CACHE_PREFIX = \/\*__CACHE_PREFIX__\*\/ 'learnloop-pwa-'/)
    expect(swText).toContain('k.startsWith(CACHE_PREFIX)')
    expect(swText).toContain('k !== CACHE_NAME')
    expect(swText).toContain('k !== DATA_CACHE_NAME')
    expect(swText).toContain('__DATA_STAMP__')
    expect(swText).toContain('MEDIA_HASHES')
    expect(swText).toContain('res.status !== 200')
    expect(swText).toContain('content-type')
    expect(swText).toContain('/application\\/(?:[^;]+\\+)?json/i')
    expect(swText).toContain("cache: 'reload'")
    expect(swText).toContain('EVICT_DATA_CACHE')
    expect(swText).toContain('ignoreVary: true')
    expect(swText).toContain('offlineResponse()')
    expect(swText).toContain('./theme-init.js')
    expect(swText).toContain('./icons/icon-192.png')
    expect(swText).toContain('./icons/icon-192.png')
    expect(swText).not.toContain('OPTIONAL_ICON_ASSETS')
    expect(swText).toContain('./icons/apple-touch-icon.png')
    expect(swText).toContain('__BUILD_STAMP__')
    expect(swText).toMatch(/\/\*__DATA_ASSETS__\*\/\s*\[\]/)
    expect(swText).toMatch(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/)
    expect(swText).not.toContain('fire_technical.json')
    expect(swText).not.toContain('fire_comprehensive.json')
  })

  it('executes install/activate cleanup, atomic cache-first data serving, reload bypass, and redirect guard', async () => {
    let networkCalls = 0
    let packVersion = 'v1'
    let failNetwork = false
    let simulateRedirect = false
    const precacheModes: Array<{ url: string; cache: RequestCache }> = []

    const harness = createMockSwHarness(async (req) => {
      networkCalls += 1
      precacheModes.push({ url: req.url, cache: req.cache })
      if (failNetwork) {
        throw new Error('Offline network error')
      }
      if (req.url.endsWith('/data/other_safety.json')) {
        return new Response(JSON.stringify({ version: packVersion }), { status: 200 })
      }
      if (req.url.endsWith('/data/manifest.json')) {
        return new Response(JSON.stringify({ version: packVersion }), { status: 200 })
      }
      const res = new Response(`<html>${packVersion}</html>`, { status: 200 })
      if (simulateRedirect) {
        Object.defineProperty(res, 'redirected', { value: true })
      }
      return res
    })

    // Seed an older LearnLoop cache and an unrelated sibling app cache
    harness.cacheStore.set('learnloop-pwa-oldbuild', new Map())
    harness.cacheStore.set(
      'other-app-cache',
      new Map([[`${harness.baseHref}assets/other.js`, new Response('foreign')]]),
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    // Mutable shell/manifest requests must bypass HTTP cache with cache: 'reload',
    // while content-hashed Vite build chunks under /assets/ may reuse the HTTP cache ('default').
    expect(precacheModes.length).toBeGreaterThan(0)
    expect(precacheModes.filter((e) => !e.url.includes('/assets/')).every((e) => e.cache === 'reload')).toBe(true)
    expect(precacheModes.filter((e) => e.url.includes('/assets/')).every((e) => e.cache === 'default')).toBe(true)

    expect(harness.cacheStore.has('learnloop-pwa-oldbuild')).toBe(false)
    expect(harness.cacheStore.has('other-app-cache')).toBe(true)
    expect(harness.cacheStore.has('learnloop-pwa-20261129000000-abc123456789')).toBe(true)
    expect(harness.cacheStore.has('learnloop-pwa-data-abc123456789')).toBe(true)
    expect(
      harness.cacheStore.get('learnloop-pwa-20261129000000-abc123456789')?.has(`${harness.baseHref}data/manifest.json`),
    ).toBe(false)
    expect(
      harness.cacheStore.get('learnloop-pwa-data-abc123456789')?.has(`${harness.baseHref}data/manifest.json`),
    ).toBe(true)

    // Normal data fetch must serve atomically from cache without triggering background SWR desync
    const callsAfterInstall = networkCalls
    packVersion = 'v2'
    const manifestHit = await harness.dispatchFetch({
      url: `${harness.baseHref}data/manifest.json`,
    })
    expect(await manifestHit?.text()).toContain('v1')
    expect(networkCalls).toBe(callsAfterInstall)

    // Explicit cache: 'reload' bypasses cache and updates the cached pack
    const reloadedPack = await harness.dispatchFetch({
      url: `${harness.baseHref}data/other_safety.json`,
      cache: 'reload',
    })
    expect(await reloadedPack?.text()).toContain('v2')
    expect(networkCalls).toBe(callsAfterInstall + 1)

    // Active SW serves release-atomic cached ./index.html even when network has v2 or redirect
    simulateRedirect = true
    const cachedNav = await harness.dispatchFetch({ url: `${harness.baseHref}`, mode: 'navigate' })
    expect(cachedNav?.status).toBe(200)
    expect(await cachedNav?.text()).toContain('v1')
    expect(networkCalls).toBe(callsAfterInstall + 1)
    simulateRedirect = false
    failNetwork = true
    const offlineNav = await harness.dispatchFetch({ url: `${harness.baseHref}`, mode: 'navigate' })
    expect(offlineNav?.status).toBe(200)
    expect(await offlineNav?.text()).toContain('v1')

    // Offline uncached asset (even if present in a foreign cache) returns 503
    const offlineMiss = await harness.dispatchFetch({
      url: `${harness.baseHref}assets/other.js`,
    })
    expect(offlineMiss?.status).toBe(503)
  })

  it('reuses already-seeded DATA_CACHE_NAME entries during install without duplicate downloads', async () => {
    const sharedStore = new Map<string, Map<string, Response>>()
    const fetchedUrls: string[] = []
    const baseHref = 'https://example.github.io/LearnLoop-PWA/'
    sharedStore.set(
      'learnloop-pwa-data-seeded123',
      new Map([[`${baseHref}data/other_safety.json`, new Response('{"preseeded":true}', { status: 200 })]]),
    )

    const harness = createMockSwHarness(
      async (req) => {
        fetchedUrls.push(req.url)
        return new Response('ok', { status: 200 })
      },
      { dataStamp: 'seeded123', sharedCacheStore: sharedStore },
    )

    await harness.dispatchLifecycle('install')
    // Install stays lightweight and only fetches manifest.json (not multi-MB data packs)
    expect(fetchedUrls).not.toContain(`${baseHref}data/other_safety.json`)
    expect(fetchedUrls).toContain(`${baseHref}data/manifest.json`)
    // Activate warms remaining data packs while reusing already-seeded entries
    await harness.dispatchLifecycle('activate')
    expect(fetchedUrls).not.toContain(`${baseHref}data/other_safety.json`)
  })

  it('shares an in-flight precache download with a controlled page reading the same pack', async () => {
    let markStarted!: () => void
    let releaseDownload!: () => void
    const started = new Promise<void>((resolve) => (markStarted = resolve))
    const network = new Promise<void>((resolve) => (releaseDownload = resolve))
    let packRequests = 0
    const harness = createMockSwHarness(async (req) => {
      if (req.url.endsWith('/data/other_safety.json')) {
        packRequests += 1
        markStarted()
        await network
      }
      return new Response('{"version":1}', { status: 200 })
    })
    const url = `${harness.baseHref}data/other_safety.json`

    await harness.dispatchLifecycle('install')
    const precaching = harness.dispatchLifecycle('activate')
    await started
    const firstPage = harness.dispatchFetch({ url })
    const secondPage = harness.dispatchFetch({ url })
    await new Promise<void>((resolve) => setImmediate(resolve))
    releaseDownload()
    const [, firstResponse, secondResponse] = await Promise.all([precaching, firstPage, secondPage])

    expect(await firstResponse?.json()).toEqual({ version: 1 })
    expect(await secondResponse?.json()).toEqual({ version: 1 })
    expect((await harness.dispatchFetch({ url }))?.status).toBe(200)
    expect(packRequests).toBe(1)
  })

  it('falls back to cached index.html on navigate 5xx errors and 3500ms AbortController timeout', async () => {
    let navBehavior: 'ok' | '502' | 'hang' = 'ok'
    const harness = createMockSwHarness(async (req, init) => {
      if (req.url === 'https://example.github.io/LearnLoop-PWA/' || req.url.endsWith('/index.html')) {
        if (navBehavior === '502') {
          return new Response('Bad Gateway', { status: 502 })
        }
        if (navBehavior === 'hang') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('Aborted'))
            })
          })
        }
        return new Response('<html>cached-shell</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      }
      return new Response('{}', { status: 200 })
    })

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    // 5xx response should fall back to cached index.html
    navBehavior = '502'
    const res502 = await harness.dispatchFetch({ url: `${harness.baseHref}`, mode: 'navigate' })
    expect(res502?.status).toBe(200)
    expect(await res502?.text()).toContain('cached-shell')

    // Hanging navigation request should abort after 3500ms and fall back to cached index.html
    vi.useFakeTimers()
    try {
      navBehavior = 'hang'
      const navPromise = harness.dispatchFetch({ url: `${harness.baseHref}`, mode: 'navigate' })
      await vi.advanceTimersByTimeAsync(3600)
      const resTimeout = await navPromise
      expect(resTimeout?.status).toBe(200)
      expect(await resTimeout?.text()).toContain('cached-shell')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not cache 206 partial or opaque responses and supports EVICT_DATA_CACHE messages', async () => {
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.includes('/data/images/partial.webp')) {
          return new Response('partial', { status: 206 })
        }
        if (req.url.includes('/assets/opaque.js')) {
          const res = new Response('opaque', { status: 200 })
          Object.defineProperty(res, 'type', { value: 'opaque', configurable: true })
          return res
        }
        return new Response('{}', { status: 200 })
      },
      {
        mediaStamp: 'partial-media',
        mediaAssets: ['./data/images/partial.webp'],
        mediaHashes: { './data/images/partial.webp': fullSha256('partial') },
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    const partialUrl = `${harness.baseHref}data/images/partial.webp`
    const partialRes = await harness.dispatchFetch({ url: partialUrl })
    expect(partialRes?.status).toBe(206)
    expect(harness.cacheStore.get('learnloop-pwa-media-partial-media')?.has(partialUrl)).toBe(false)

    const opaqueUrl = `${harness.baseHref}assets/opaque.js`
    const opaqueRes = await harness.dispatchFetch({ url: opaqueUrl })
    expect(opaqueRes?.status).toBe(200)
    expect(harness.cacheStore.get('learnloop-pwa-20261129000000-abc123456789')?.has(opaqueUrl)).toBe(false)

    // EVICT_DATA_CACHE deletes target entry from DATA_CACHE_NAME
    const packUrl = `${harness.baseHref}data/other_safety.json`
    expect(harness.cacheStore.get('learnloop-pwa-data-abc123456789')?.has(packUrl)).toBe(true)
    await harness.dispatchMessage({ type: 'EVICT_DATA_CACHE', url: packUrl, stamp: 'old-release' })
    expect(harness.cacheStore.get('learnloop-pwa-data-abc123456789')?.has(packUrl)).toBe(true)
    await harness.dispatchMessage({ type: 'EVICT_DATA_CACHE', url: packUrl, stamp: 'abc123456789' })
    expect(harness.cacheStore.get('learnloop-pwa-data-abc123456789')?.has(packUrl)).toBe(false)
  })

  it('collects data packs and lecture packs dynamically from manifest.json including newly added subjects', () => {
    const realPacks = collectManifestDataAssets(path.join(ROOT_DIR, 'public'))
    expect(realPacks).toEqual([
      './data/fire_case.json',
      './data/fire_case_lectures.json',
      './data/fire_comprehensive.json',
      './data/fire_comprehensive_lectures.json',
      './data/fire_technical.json',
      './data/fire_technical_lectures.json',
      './data/other_safety.json',
      './data/other_safety_lectures.json',
    ])

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-sw-test-'))
    try {
      const dataDir = path.join(tmpRoot, 'data')
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(
        path.join(dataDir, 'manifest.json'),
        JSON.stringify({
          schemaVersion: 1,
          subjects: [
            { file: 'data/fire_technical.json', lectureFile: 'data/fire_technical_lectures.json' },
            { file: 'data/fire_case_study.json' },
          ],
        }),
      )
      fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), '{}')
      fs.writeFileSync(path.join(dataDir, 'fire_technical_lectures.json'), '{}')
      fs.writeFileSync(path.join(dataDir, 'fire_case_study.json'), '{}')

      expect(collectManifestDataAssets(tmpRoot)).toEqual([
        './data/fire_case_study.json',
        './data/fire_technical.json',
        './data/fire_technical_lectures.json',
      ])
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('computes a per-file media integrity map from built image bytes', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-media-hash-test-'))
    try {
      const mediaDir = path.join(tmpRoot, 'data', 'images')
      fs.mkdirSync(mediaDir, { recursive: true })
      const bytes = Buffer.from([0, 1, 17, 127, 255])
      fs.writeFileSync(path.join(mediaDir, 'sample.webp'), bytes)

      expect(computeMediaHashes(tmpRoot, ['./data/images/sample.webp'])).toEqual({
        './data/images/sample.webp': createHash('sha256').update(bytes).digest('hex'),
      })
      expect(() => computeMediaHashes(tmpRoot, ['./data/images/missing.webp'])).toThrow(/Media asset missing/)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('enforces strict CSP without inline scripts and configures light/dark theme-color in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8')
    expect(html).toContain('http-equiv="Content-Security-Policy"')
    expect(html).toContain("default-src 'self'")
    expect(html).toContain("script-src 'self'")
    expect(html).toContain("style-src 'self';")
    expect(html).not.toContain('unsafe-inline')
    expect(html).toContain("connect-src 'self' https://api.github.com")
    expect(html).toContain('name="referrer" content="no-referrer"')
    expect(html).toContain('<meta name="theme-color" content="#eef4fc" />')
    expect(html).toContain('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#070a10" />')
    expect(html).toContain('<link rel="stylesheet" href="./frame-blocker.css" />')
    expect(html).toContain('<script vite-ignore src="./theme-init.js"></script>')
    expect(html).toContain('id="frame-blocker"')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i)
    expect(html).not.toMatch(/<style\b[^>]*>/i)

    const themeInit = fs.readFileSync(path.join(ROOT_DIR, 'public/theme-init.js'), 'utf-8')
    const main = fs.readFileSync(path.join(ROOT_DIR, 'src/main.tsx'), 'utf-8')
    expect(themeInit).toContain('window.self !== window.top')
    expect(main).toContain('if (window.self !== window.top) return')
  })

  it('rejects upgrades with a missing data pack and keeps the previous offline caches', async () => {
    const sharedCacheStore = new Map<string, Map<string, Response>>()
    const v1 = createMockSwHarness(async () => new Response('{}'), { dataStamp: 'old', sharedCacheStore })
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')

    const v2 = createMockSwHarness(
      async (req) => new Response('{}', { status: req.url.endsWith('other_safety.json') ? 503 : 200 }),
      { dataStamp: 'new', sharedCacheStore },
    )
    await expect(v2.dispatchLifecycle('install')).rejects.toThrow(/Precache rejected/)
    expect(sharedCacheStore.get('learnloop-pwa-data-old')?.has(v1.baseHref + 'data/other_safety.json')).toBe(true)
  })

  it('keeps the active shell when a new release receives another version of index.html', async () => {
    const sharedCacheStore = new Map<string, Map<string, Response>>()
    const oldHtml = '<html>old release</html>'
    const nextHtml = '<html>new release</html>'
    const oldWorker = createMockSwHarness(async () => new Response(oldHtml), {
      buildStamp: 'old',
      dataStamp: 'one',
      sharedCacheStore,
    })
    await oldWorker.dispatchLifecycle('install')
    await oldWorker.dispatchLifecycle('activate')
    const expected = fullSha256(nextHtml)
    const nextWorker = createMockSwHarness(async () => new Response(oldHtml), {
      buildStamp: 'new',
      dataStamp: 'two',
      shellHashes: { './': expected, './index.html': expected },
      sharedCacheStore,
    })
    await expect(nextWorker.dispatchLifecycle('install')).rejects.toThrow(/shell integrity/)
    expect(sharedCacheStore.has('learnloop-pwa-new-two')).toBe(false)
    expect(sharedCacheStore.has('learnloop-pwa-data-two')).toBe(false)
    const oldNavigation = await oldWorker.dispatchFetch({ url: oldWorker.baseHref, mode: 'navigate' })
    expect(await oldNavigation?.text()).toBe(oldHtml)
  })

  it('prevents data-only SW install from overwriting active manifest.json and includes static shell files in buildStamp', async () => {
    let version = 'v1'
    const sharedStore = new Map<string, Map<string, Response>>()
    const fetcher = async (req: Request) => {
      if (req.url.endsWith('/data/manifest.json') || req.url.endsWith('/data/other_safety.json')) {
        return new Response(JSON.stringify({ version }), { status: 200 })
      }
      return new Response(`asset-${version}`, { status: 200 })
    }

    const v1Harness = createMockSwHarness(fetcher, {
      buildStamp: 'same_build',
      dataStamp: 'data_v1',
      sharedCacheStore: sharedStore,
    })
    await v1Harness.dispatchLifecycle('install')
    await v1Harness.dispatchLifecycle('activate')

    version = 'v2'
    const v2Harness = createMockSwHarness(fetcher, {
      buildStamp: 'same_build',
      dataStamp: 'data_v2',
      sharedCacheStore: sharedStore,
    })
    await v2Harness.dispatchLifecycle('install')

    const oldManifest = sharedStore.get('learnloop-pwa-data-data_v1')?.get(`${v1Harness.baseHref}data/manifest.json`)
    const newManifest = sharedStore.get('learnloop-pwa-data-data_v2')?.get(`${v2Harness.baseHref}data/manifest.json`)
    expect(await oldManifest?.clone().text()).toContain('v1')
    expect(await newManifest?.clone().text()).toContain('v2')

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-stamp-test-'))
    try {
      fs.mkdirSync(path.join(tmpRoot, 'icons'), { recursive: true })
      fs.writeFileSync(path.join(tmpRoot, 'index.html'), '<html>v1</html>')
      fs.writeFileSync(path.join(tmpRoot, 'theme-init.js'), 'console.log(1);')
      fs.writeFileSync(path.join(tmpRoot, 'manifest.webmanifest'), '{"name":"LearnLoop"}')
      fs.writeFileSync(path.join(tmpRoot, 'icons/icon.svg'), '<svg></svg>')
      const baseStamp = computeAppShellBuildStamp(tmpRoot, ['./assets/index.js', './assets/index.css'])

      fs.writeFileSync(path.join(tmpRoot, 'theme-init.js'), 'console.log(2);')
      const afterThemeEdit = computeAppShellBuildStamp(tmpRoot, ['./assets/index.js', './assets/index.css'])
      expect(afterThemeEdit).not.toBe(baseStamp)

      fs.writeFileSync(path.join(tmpRoot, 'manifest.webmanifest'), '{"name":"LearnLoop 2"}')
      const afterManifestEdit = computeAppShellBuildStamp(tmpRoot, ['./assets/index.js', './assets/index.css'])
      expect(afterManifestEdit).not.toBe(afterThemeEdit)

      expect(normalizeTextLineEndings('a\r\r\nb\r\nc\rd')).toBe('a\nb\nc\nd')
      fs.writeFileSync(path.join(tmpRoot, 'theme-init.js'), 'console.log(2);\r\r\nconsole.log(3);\r\n')
      const crLfStamp = computeAppShellBuildStamp(tmpRoot, ['./assets/index.js', './assets/index.css'])
      fs.writeFileSync(path.join(tmpRoot, 'theme-init.js'), 'console.log(2);\nconsole.log(3);\n')
      const lfStamp = computeAppShellBuildStamp(tmpRoot, ['./assets/index.js', './assets/index.css'])
      expect(crLfStamp).toBe(lfStamp)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('caches /data/images/ assets in MEDIA_CACHE_NAME independently across data upgrades and supports reload & offline 503', async () => {
    let imageBody = 'webp-v1'
    let failNetwork = false
    let fetchCount = 0
    const sharedStore = new Map<string, Map<string, Response>>()
    const imageAsset = './data/images/other_safety/q1.webp'
    const mediaHashes = { [imageAsset]: fullSha256(imageBody) }

    const fetcher = async (req: Request) => {
      if (req.url.includes('/data/images/')) {
        fetchCount += 1
        if (failNetwork) throw new Error('Offline')
        return new Response(imageBody, { status: 200, headers: { 'Content-Type': 'image/webp' } })
      }
      if (req.url.endsWith('/data/manifest.json') || req.url.endsWith('/data/other_safety.json')) {
        return new Response('{}', { status: 200 })
      }
      return new Response('shell', { status: 200 })
    }

    const v1 = createMockSwHarness(fetcher, {
      buildStamp: 'b1',
      dataStamp: 'd1',
      mediaStamp: 'm1',
      mediaAssets: [imageAsset],
      mediaHashes,
      sharedCacheStore: sharedStore,
    })
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')

    const imgUrl = `${v1.baseHref}data/images/other_safety/q1.webp`
    const missImgUrl = `${v1.baseHref}data/images/other_safety/missing.webp`

    // First fetch populates MEDIA_CACHE_NAME
    const res1 = await v1.dispatchFetch({ url: imgUrl })
    expect(await res1?.text()).toBe('webp-v1')
    expect(fetchCount).toBe(1)
    expect(sharedStore.get('learnloop-pwa-media-m1')?.has(imgUrl)).toBe(true)

    // Second fetch hits cache without network request
    imageBody = 'webp-v2'
    const res2 = await v1.dispatchFetch({ url: imgUrl })
    expect(await res2?.text()).toBe('webp-v1')
    expect(fetchCount).toBe(1)

    // Data-only upgrade retains the previous data bucket for already-open pages.
    const v2 = createMockSwHarness(fetcher, {
      buildStamp: 'b1',
      dataStamp: 'd2',
      mediaStamp: 'm1',
      mediaAssets: [imageAsset],
      mediaHashes,
      sharedCacheStore: sharedStore,
    })
    await v2.dispatchLifecycle('install')
    await v2.dispatchLifecycle('activate')
    expect(sharedStore.has('learnloop-pwa-data-d1')).toBe(true)
    expect(sharedStore.get('learnloop-pwa-media-m1')?.has(imgUrl)).toBe(true)
    const oldPageData = await v2.dispatchFetch({
      url: `${v2.baseHref}data/other_safety.json`,
      clientId: 'old-page',
      headers: { 'X-LearnLoop-Data-Stamp': 'd1' },
    })
    expect(oldPageData?.status).toBe(200)

    // A reload with changed bytes is rejected and cannot replace the pinned image.
    imageBody = 'webp-v2'
    const resReload = await v2.dispatchFetch({ url: imgUrl, cache: 'reload' })
    expect(resReload?.status).toBe(503)
    expect(fetchCount).toBe(2)

    // The validated cache entry remains available after the rejected reload.
    failNetwork = true
    const offlineHit = await v2.dispatchFetch({ url: imgUrl })
    expect(offlineHit?.status).toBe(200)
    expect(await offlineHit?.text()).toBe('webp-v1')

    const offlineMiss = await v2.dispatchFetch({ url: missImgUrl })
    expect(offlineMiss?.status).toBe(503)
  })

  it('defers automatic full-media precache on cellular/mobile first visits but supports an explicit user request', async () => {
    let imageFetchCount = 0
    const mediaAsset = './data/images/other_safety/q1.webp'
    const mediaHashes = { [mediaAsset]: fullSha256('image') }
    const fetcher = async (req: Request) => {
      if (req.url.includes('/data/images/')) {
        imageFetchCount += 1
        return new Response('image', { status: 200, headers: { 'Content-Type': 'image/webp' } })
      }
      return new Response('{}', { status: 200 })
    }

    const harness = createMockSwHarness(fetcher, {
      mediaAssets: [mediaAsset],
      mediaHashes,
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
        connection: { type: 'cellular', effectiveType: '4g', saveData: false },
      },
    })
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(imageFetchCount).toBe(0)

    const statuses: unknown[] = []
    const port = { postMessage: (status: unknown) => statuses.push(status) }
    await harness.dispatchMessage({ type: 'GET_MEDIA_CACHE_STATUS' }, port)
    await harness.dispatchMessage({ type: 'PRECACHE_MEDIA' }, port)
    expect(statuses).toEqual([
      { cached: 0, total: 1, caching: false },
      { cached: 1, total: 1, caching: false },
    ])
    expect(imageFetchCount).toBe(1)
    expect(
      harness.cacheStore.get('learnloop-pwa-media-v1')?.has(`${harness.baseHref}data/images/other_safety/q1.webp`),
    ).toBe(true)
  })

  it('stops automatic media warmup once a new Service Worker is installing or waiting', async () => {
    let imageFetchCount = 0
    const mediaAssets = ['./data/images/other_safety/q1.webp', './data/images/other_safety/q2.webp']
    const mediaHashes = {
      [mediaAssets[0]]: fullSha256('image-1'),
      [mediaAssets[1]]: fullSha256('image-2'),
    }
    const registration: { installing?: unknown; waiting?: unknown } = { installing: null, waiting: null }
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.includes('/data/images/')) {
          imageFetchCount += 1
          const body = req.url.endsWith('q1.webp') ? 'image-1' : 'image-2'
          return new Response(body, { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        return new Response('{}', { status: 200 })
      },
      { mediaAssets, mediaHashes, registration },
    )
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    registration.installing = { state: 'installing' }
    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA' })
    expect(imageFetchCount).toBe(0)

    registration.installing = null
    registration.waiting = { state: 'installed' }
    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA' })
    expect(imageFetchCount).toBe(0)

    registration.waiting = null
    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA' })
    expect(imageFetchCount).toBe(2)
  })

  it('keeps app shell and data pack versions release-atomic across sequential deployments and offline boots (Issue #11 P2-8)', async () => {
    let releaseTag = 'v1'
    let offline = false
    const sharedStore = new Map<string, Map<string, Response>>()

    const fetcher = async (req: Request) => {
      if (offline) throw new Error('Offline')
      if (req.url.endsWith('/data/manifest.json')) {
        return new Response(JSON.stringify({ release: releaseTag }), { status: 200 })
      }
      if (req.url.endsWith('/data/other_safety.json')) {
        return new Response(JSON.stringify({ packRelease: releaseTag }), { status: 200 })
      }
      const pathname = new URL(req.url).pathname
      if (/\.(svg|png|webp|jpe?g)$/i.test(pathname)) {
        const mime = req.url.endsWith('.svg') ? 'image/svg+xml' : 'image/png'
        return new Response(releaseTag, { status: 200, headers: { 'Content-Type': mime } })
      }
      if (pathname.endsWith('.css')) {
        return new Response(`/* ${releaseTag} */`, { status: 200, headers: { 'Content-Type': 'text/css' } })
      }
      if (pathname.endsWith('.js')) {
        return new Response(`/* ${releaseTag} */`, {
          status: 200,
          headers: { 'Content-Type': 'application/javascript' },
        })
      }
      if (pathname.endsWith('.webmanifest')) {
        return new Response(JSON.stringify({ name: releaseTag }), {
          status: 200,
          headers: { 'Content-Type': 'application/manifest+json' },
        })
      }
      return new Response(`<html>${releaseTag}</html>`, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    }

    // 1. Deploy v1 and activate
    const v1 = createMockSwHarness(fetcher, {
      buildStamp: 'build_v1',
      dataStamp: 'data_v1',
      buildAssets: ['./assets/index-v1ABC123.js'],
      sharedCacheStore: sharedStore,
    })
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')

    // 2. Deploy v2 on server & install v2 while v1 remains active controller (waiting for user reload)
    releaseTag = 'v2'
    const v2 = createMockSwHarness(fetcher, {
      buildStamp: 'build_v2',
      dataStamp: 'data_v2',
      buildAssets: ['./assets/index-v2DEF456.js'],
      sharedCacheStore: sharedStore,
    })
    await v2.dispatchLifecycle('install')

    // While v1 is still active, navigation and data requests must BOTH stay on v1 (never mixing v2 HTML with v1 data)
    const activeV1Nav = await v1.dispatchFetch({ url: `${v1.baseHref}`, mode: 'navigate' })
    const activeV1Data = await v1.dispatchFetch({ url: `${v1.baseHref}data/other_safety.json` })
    expect(await activeV1Nav?.text()).toContain('v1')
    expect(await activeV1Data?.text()).toContain('v1')

    // Even going offline before v2 activates serves consistent v1 shell + v1 data
    offline = true
    const offlineV1Nav = await v1.dispatchFetch({ url: `${v1.baseHref}`, mode: 'navigate' })
    const offlineV1Data = await v1.dispatchFetch({ url: `${v1.baseHref}data/other_safety.json` })
    expect(await offlineV1Nav?.text()).toContain('v1')
    expect(await offlineV1Data?.text()).toContain('v1')

    // A client that has already received v1 HTML can finish loading after the controller changes.
    await v2.dispatchMessage({ type: 'SKIP_WAITING' })
    await v2.dispatchLifecycle('activate')
    const oldEntry = await v2.dispatchFetch({ url: `${v2.baseHref}assets/index-v1ABC123.js`, clientId: 'old-page' })
    expect(await oldEntry?.text()).toContain('v1')
    const oldManifest = await v2.dispatchFetch({ url: `${v2.baseHref}data/manifest.json`, clientId: 'old-page' })
    expect(await oldManifest?.text()).toContain('v1')
    const oldPack = await v2.dispatchFetch({ url: `${v2.baseHref}data/other_safety.json`, clientId: 'old-page' })
    expect(await oldPack?.text()).toContain('v1')

    const offlineV2Nav = await v2.dispatchFetch({ url: `${v2.baseHref}`, mode: 'navigate' })
    const offlineV2Data = await v2.dispatchFetch({ url: `${v2.baseHref}data/other_safety.json` })
    expect(await offlineV2Nav?.text()).toContain('v2')
    expect(await offlineV2Data?.text()).toContain('v2')
  })

  it('retains two prior releases so a deferred old page can finish loading after consecutive updates', async () => {
    let release = 'v1'
    const sharedStore = new Map<string, Map<string, Response>>()
    const fetcher = async (req: Request) => {
      const pathname = new URL(req.url).pathname
      if (pathname.endsWith('.json')) {
        return new Response(JSON.stringify({ release }), { status: 200 })
      }
      if (pathname.endsWith('.js')) {
        return new Response(`// ${release}`, { status: 200, headers: { 'Content-Type': 'application/javascript' } })
      }
      if (pathname.endsWith('.css')) {
        return new Response(`/* ${release} */`, { status: 200, headers: { 'Content-Type': 'text/css' } })
      }
      if (pathname.endsWith('.webmanifest')) {
        return new Response(JSON.stringify({ name: 'LearnLoop' }), {
          status: 200,
          headers: { 'Content-Type': 'application/manifest+json' },
        })
      }
      if (/\.(svg|png)$/.test(pathname)) {
        return new Response(release, {
          status: 200,
          headers: { 'Content-Type': pathname.endsWith('.svg') ? 'image/svg+xml' : 'image/png' },
        })
      }
      return new Response(`<html>${release}</html>`, { status: 200, headers: { 'Content-Type': 'text/html' } })
    }
    const makeWorker = (buildStamp: string, dataStamp: string, asset: string) =>
      createMockSwHarness(fetcher, { buildStamp, dataStamp, buildAssets: [asset], sharedCacheStore: sharedStore })

    const v1 = makeWorker('build_v1', 'data_v1', './assets/index-v1ABC123.js')
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')

    release = 'v2'
    const v2 = makeWorker('build_v2', 'data_v2', './assets/index-v2DEF456.js')
    await v2.dispatchLifecycle('install')
    await v2.dispatchLifecycle('activate')

    release = 'v3'
    const v3 = makeWorker('build_v3', 'data_v3', './assets/index-v3GHI789.js')
    await v3.dispatchLifecycle('install')
    await v3.dispatchLifecycle('activate')

    expect(sharedStore.has('learnloop-pwa-build_v1-data_v1')).toBe(true)
    expect(sharedStore.has('learnloop-pwa-data-data_v1')).toBe(true)
    const oldChunk = await v3.dispatchFetch({
      url: `${v3.baseHref}assets/index-v1ABC123.js`,
      clientId: 'deferred-v1-page',
    })
    expect(await oldChunk?.text()).toContain('v1')
    const oldPack = await v3.dispatchFetch({
      url: `${v3.baseHref}data/other_safety.json`,
      clientId: 'deferred-v1-page',
      headers: { 'X-LearnLoop-Data-Stamp': 'data_v1' },
    })
    expect(await oldPack?.json()).toEqual({ release: 'v1' })
  })

  it('defers media precache until an idle message and limits network concurrency', async () => {
    const mediaAssets = Array.from(
      { length: 8 },
      (_, index) => './data/images/other_safety/precache-' + index + '.webp',
    )
    const mediaHashes = Object.fromEntries(mediaAssets.map((asset) => [asset, fullSha256('media')]))
    let active = 0
    let maxActive = 0
    let mediaFetches = 0
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.includes('/data/images/')) {
          mediaFetches += 1
          active += 1
          maxActive = Math.max(maxActive, active)
          await new Promise((resolve) => setTimeout(resolve, 5))
          active -= 1
          return new Response('media', { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        if (req.url.endsWith('.json')) {
          return new Response('{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('asset', { status: 200 })
      },
      { mediaAssets, mediaHashes },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(mediaFetches).toBe(0)

    await harness.dispatchMessage({ type: 'PRECACHE_MEDIA' })
    expect(mediaFetches).toBe(mediaAssets.length)
    expect(maxActive).toBeLessThanOrEqual(5)
    expect(harness.cacheStore.get('learnloop-pwa-media-v1')?.size).toBe(mediaAssets.length)
  })

  it('skips eager data pack precache on saveData or cellular cold start while honoring explicit PREPARE_OFFLINE', async () => {
    let packFetches = 0
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.endsWith('other_safety.json')) packFetches += 1
        return new Response('{}', { status: 200 })
      },
      {
        navigator: {
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
          connection: { type: 'cellular', effectiveType: '4g', saveData: true },
        },
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(packFetches).toBe(0)

    let autoReply: unknown = null
    await harness.dispatchMessage(
      { type: 'PREPARE_OFFLINE', auto: true },
      {
        postMessage(msg: unknown) {
          autoReply = msg
        },
      },
    )
    expect(autoReply).toEqual({ ready: true, dataDeferred: true })
    expect(packFetches).toBe(0)

    let reply: unknown = null
    await harness.dispatchMessage(
      { type: 'PREPARE_OFFLINE' },
      {
        postMessage(msg: unknown) {
          reply = msg
        },
      },
    )
    expect(reply).toEqual({ ready: true })
    expect(packFetches).toBe(1)
  })

  it('minifies dist/data JSON files at build time and recomputes manifest sha and lectureSha', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-minify-data-'))
    try {
      const dataDir = path.join(tmpRoot, 'data')
      fs.mkdirSync(dataDir, { recursive: true })
      const packObj = { subject: { code: 'demo' }, questions: [{ id: 1, stem: '示例题干' }] }
      const lectureObj = {
        subjectCode: 'demo',
        lectures: [
          {
            id: 'L1',
            title: '第1讲',
            sections: [
              {
                id: 'S1',
                blocks: [
                  { id: 'B1', kind: 'text', text: '保留正文' },
                  {
                    id: 'B2',
                    kind: 'table',
                    text: '| a | b |',
                    table: { headers: ['a', 'b'], rows: [['1', '2']] },
                  },
                ],
              },
            ],
          },
        ],
      }
      const expectedLectureObj = {
        subjectCode: 'demo',
        lectures: [
          {
            id: 'L1',
            title: '第1讲',
            sections: [
              {
                id: 'S1',
                blocks: [
                  { id: 'B1', kind: 'text', text: '保留正文' },
                  {
                    id: 'B2',
                    kind: 'table',
                    text: '',
                    table: { headers: ['a', 'b'], rows: [['1', '2']] },
                  },
                ],
              },
            ],
          },
        ],
      }
      const prettyPack = JSON.stringify(packObj, null, 2) + '\n'
      const prettyLecture = JSON.stringify(lectureObj, null, 2) + '\n'
      fs.writeFileSync(path.join(dataDir, 'demo.json'), prettyPack, 'utf-8')
      fs.writeFileSync(path.join(dataDir, 'demo_lectures.json'), prettyLecture, 'utf-8')
      fs.writeFileSync(
        path.join(dataDir, 'manifest.json'),
        JSON.stringify(
          {
            subjects: [
              {
                code: 'demo',
                file: './data/demo.json',
                sha: '000000000000',
                lectureFile: './data/demo_lectures.json',
                lectureSha: '000000000000',
              },
            ],
          },
          null,
          2,
        ),
        'utf-8',
      )

      minifyDistDataFiles(tmpRoot)

      const minPack = fs.readFileSync(path.join(dataDir, 'demo.json'), 'utf-8')
      const minLecture = fs.readFileSync(path.join(dataDir, 'demo_lectures.json'), 'utf-8')
      const minManifestRaw = fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf-8')
      const minManifest = JSON.parse(minManifestRaw) as {
        subjects: Array<{ sha: string; lectureSha: string }>
      }
      expect(minPack).toBe(JSON.stringify(packObj))
      expect(minLecture).toBe(JSON.stringify(expectedLectureObj))
      expect(minManifestRaw).not.toContain('\n')
      expect(minManifest.subjects[0].sha).toBe(shortSha256(minPack))
      expect(minManifest.subjects[0].lectureSha).toBe(shortSha256(minLecture))
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('enforces 64-hex DATA_HASHES fail-closed, rejects encoded path traversal and MIME mismatches, and returns 409 on stale data stamp misses', async () => {
    const manifestJson = JSON.stringify({ ok: true })
    const packJson = JSON.stringify({ questions: [] })
    const jsBody = 'console.log("ok")'
    const cssBody = 'body{color:#000}'
    const htmlBody = '<!doctype html><html><body>ok</body></html>'
    let badMime = false
    let tamperPack = false

    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response(manifestJson, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          return new Response(tamperPack ? '{"tampered":true}' : packJson, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (pathname.endsWith('/assets/bad-mime.js')) {
          return new Response(jsBody, {
            status: 200,
            headers: { 'Content-Type': badMime ? 'text/html' : 'application/javascript' },
          })
        }
        if (pathname.endsWith('/assets/bad-mime.css')) {
          return new Response(cssBody, {
            status: 200,
            headers: { 'Content-Type': badMime ? 'text/html' : 'text/css' },
          })
        }
        if (pathname.endsWith('/index.html') || pathname.endsWith('/')) {
          return new Response(htmlBody, {
            status: 200,
            headers: { 'Content-Type': badMime ? 'application/octet-stream' : 'text/html; charset=utf-8' },
          })
        }
        return new Response('{}', { status: 200 })
      },
      {
        dataStamp: 'curstamp1234',
        buildAssets: ['./assets/index.js'],
        dataHashes: {
          './data/manifest.json': fullSha256(manifestJson),
          './data/other_safety.json': fullSha256(packJson),
        },
        shellHashes: {
          './': fullSha256(htmlBody),
          './index.html': fullSha256(htmlBody),
          './frame-blocker.css': fullSha256('{}'),
          './manifest.webmanifest': fullSha256('{}'),
          './theme-init.js': fullSha256('{}'),
          './icons/icon.svg': fullSha256('{}'),
          './icons/icon-192.png': fullSha256('{}'),
          './icons/apple-touch-icon.png': fullSha256('{}'),
          './assets/index.js': fullSha256('{}'),
          './assets/bad-mime.js': fullSha256(jsBody),
          './assets/bad-mime.css': fullSha256(cssBody),
        },
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    // Unknown data file fails closed when DATA_HASHES is populated
    const unknownData = await harness.dispatchFetch({ url: `${harness.baseHref}data/unlisted.json` })
    expect(unknownData?.status).toBe(503)

    // Encoded traversal/backslash, NUL byte, and malformed URI under /data/ are rejected
    const backslashTraversal = await harness.dispatchFetch({ url: `${harness.baseHref}data/sub%5c..%5csecret.json` })
    expect(backslashTraversal?.status).toBe(503)
    const nulPath = await harness.dispatchFetch({ url: `${harness.baseHref}data/bad%00.json` })
    expect(nulPath?.status).toBe(503)
    const malformedUri = await harness.dispatchFetch({ url: `${harness.baseHref}data/%E0%A4%A.json` })
    expect(malformedUri?.status).toBe(503)

    // Tampered data pack on reload fails 64-hex integrity check
    tamperPack = true
    const tampered = await harness.dispatchFetch({
      url: `${harness.baseHref}data/other_safety.json`,
      cache: 'reload',
    })
    expect(tampered?.status).toBe(503)
    tamperPack = false

    // MIME mismatch on verified shell JS/CSS returns 503 and does not cache
    badMime = true
    const badJs = await harness.dispatchFetch({ url: `${harness.baseHref}assets/bad-mime.js` })
    expect(badJs?.status).toBe(503)
    const badCss = await harness.dispatchFetch({ url: `${harness.baseHref}assets/bad-mime.css` })
    expect(badCss?.status).toBe(503)
    const shellBucket = harness.cacheStore.get('learnloop-pwa-20261129000000-curstamp1234')
    expect(shellBucket?.has(`${harness.baseHref}assets/bad-mime.js`)).toBe(false)
    expect(shellBucket?.has(`${harness.baseHref}assets/bad-mime.css`)).toBe(false)
    badMime = false

    // Stale X-LearnLoop-Data-Stamp header whose cache is gone yields 409 + X-LearnLoop-Stamp-Mismatch: 1
    const staleStampRes = await harness.dispatchFetch({
      url: `${harness.baseHref}data/other_safety.json`,
      headers: { 'X-LearnLoop-Data-Stamp': 'evictedstamp' },
    })
    expect(staleStampRes?.status).toBe(409)
    expect(staleStampRes?.headers.get('X-LearnLoop-Stamp-Mismatch')).toBe('1')
  })

  it('does not re-download packs when an upgrade runs on cellular or Save-Data', async () => {
    const sharedStore = new Map<string, Map<string, Response>>()
    const fetched: string[] = []
    const makeHarness = (dataStamp: string, cellular: boolean) =>
      createMockSwHarness(
        async (req) => {
          fetched.push(req.url)
          if (req.url.endsWith('/data/manifest.json')) {
            return new Response(JSON.stringify({ dataStamp }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          if (req.url.endsWith('/data/other_safety.json')) {
            return new Response('{"pack":true}', {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          return new Response('shell', { status: 200 })
        },
        {
          dataStamp,
          sharedCacheStore: sharedStore,
          navigator: cellular
            ? {
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
                connection: { type: 'cellular', effectiveType: '4g', saveData: true },
              }
            : undefined,
        },
      )

    const v1 = makeHarness('cellulardata1', false)
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')
    expect(fetched.filter((u) => u.endsWith('/data/other_safety.json'))).toHaveLength(1)

    fetched.length = 0
    const v2 = makeHarness('cellulardata2', true)
    await v2.dispatchLifecycle('install')
    await v2.dispatchLifecycle('activate')
    expect(fetched.filter((u) => u.endsWith('/data/manifest.json'))).toHaveLength(1)
    expect(fetched.filter((u) => u.endsWith('/data/other_safety.json'))).toHaveLength(0)
    const newDataCache = sharedStore.get('learnloop-pwa-data-cellulardata2')
    expect(newDataCache?.has(`${v2.baseHref}data/manifest.json`)).toBe(true)
    expect(newDataCache?.has(`${v2.baseHref}data/other_safety.json`)).toBe(false)
    // Previous release cache stays available for already-open pages.
    expect(sharedStore.get('learnloop-pwa-data-cellulardata1')?.has(`${v2.baseHref}data/other_safety.json`)).toBe(true)
  })

  it('refreshes previously cached visible and hidden data packs on mobile/Save-Data upgrades so offline packs stay openable (P2-4)', async () => {
    const baseHref = 'https://example.github.io/LearnLoop-PWA/'
    const oldBuild = 'oldbuild01'
    const oldData = 'olddata0001'
    const newBuild = 'newbuild01'
    const newData = 'newdata0001'
    const manifestJson = JSON.stringify({ schemaVersion: 1, subjects: [] })
    const oldPack = JSON.stringify({ release: 'v1' })
    const newPack = JSON.stringify({ release: 'v2' })
    const oldFire = JSON.stringify({ release: 'fire-v1' })
    const newFire = JSON.stringify({ release: 'fire-v2' })
    const lectures = JSON.stringify({ lectures: [] })
    const freshSubject = JSON.stringify({ release: 'not-cached-before' })
    const dataHashes = {
      './data/manifest.json': fullSha256(manifestJson),
      './data/other_safety.json': fullSha256(newPack),
      './data/other_safety_lectures.json': fullSha256(lectures),
      './data/fire_technical.json': fullSha256(newFire),
      './data/other_subject.json': fullSha256(freshSubject),
    }
    const sharedStore = new Map<string, Map<string, Response>>()
    sharedStore.set(
      `learnloop-pwa-${oldBuild}-${oldData}`,
      new Map([
        [
          `${baseHref}index.html`,
          new Response('<html>old</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
        ],
      ]),
    )
    sharedStore.set(
      `learnloop-pwa-data-${oldData}`,
      new Map([
        [
          `${baseHref}data/other_safety.json`,
          new Response(oldPack, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
        [
          `${baseHref}data/fire_technical.json`,
          new Response(oldFire, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
        [
          `${baseHref}data/other_safety_lectures.json`,
          new Response(lectures, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
      ]),
    )

    const fetched: Array<{ pathname: string; cache: RequestCache }> = []
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        fetched.push({ pathname, cache: req.cache })
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response(manifestJson, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          return new Response(newPack, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/fire_technical.json')) {
          return new Response(newFire, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety_lectures.json')) {
          return new Response(lectures, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_subject.json')) {
          return new Response(freshSubject, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        buildStamp: newBuild,
        dataStamp: newData,
        dataAssets: [
          './data/other_safety.json',
          './data/other_safety_lectures.json',
          './data/fire_technical.json',
          './data/other_subject.json',
        ],
        dataHashes,
        visibleSubjectCodes: ['other_safety', 'other_subject'],
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
        sharedCacheStore: sharedStore,
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    const packFetches = fetched.filter(
      (entry) => entry.pathname.includes('/data/') && !entry.pathname.endsWith('/manifest.json'),
    )
    const fetchedPaths = packFetches.map((entry) => entry.pathname)
    expect(fetchedPaths).toContain('/LearnLoop-PWA/data/other_safety.json')
    expect(fetchedPaths).toContain('/LearnLoop-PWA/data/fire_technical.json')
    expect(fetchedPaths).not.toContain('/LearnLoop-PWA/data/other_safety_lectures.json')
    expect(fetchedPaths).not.toContain('/LearnLoop-PWA/data/other_subject.json')
    expect(packFetches.every((entry) => entry.cache === 'reload')).toBe(true)

    const newDataBucket = sharedStore.get(`learnloop-pwa-data-${newData}`)
    expect(newDataBucket?.has(`${baseHref}data/manifest.json`)).toBe(true)
    expect(await newDataBucket?.get(`${baseHref}data/other_safety.json`)?.clone().text()).toBe(newPack)
    expect(await newDataBucket?.get(`${baseHref}data/fire_technical.json`)?.clone().text()).toBe(newFire)
    expect(await newDataBucket?.get(`${baseHref}data/other_safety_lectures.json`)?.clone().text()).toBe(lectures)
    expect(newDataBucket?.has(`${baseHref}data/other_subject.json`)).toBe(false)
    // 旧版本数据缓存保留给尚未刷新的旧页面
    expect(sharedStore.has(`learnloop-pwa-data-${oldData}`)).toBe(true)

    const offlineHit = await harness.dispatchFetch({ url: `${baseHref}data/fire_technical.json` })
    expect(offlineHit?.status).toBe(200)
    expect(await offlineHit?.text()).toBe(newFire)
  })

  it('aborts a mobile upgrade install and keeps previous caches when manifest refresh fails (P2-4)', async () => {
    const baseHref = 'https://example.github.io/LearnLoop-PWA/'
    const oldBuild = 'oldbuild02'
    const oldData = 'olddata0002'
    const newBuild = 'newbuild02'
    const newData = 'newdata0002'
    const manifestJson = JSON.stringify({ schemaVersion: 1, subjects: [] })
    const oldPack = JSON.stringify({ release: 'v1' })
    const newPack = JSON.stringify({ release: 'v2' })
    const sharedStore = new Map<string, Map<string, Response>>()
    sharedStore.set(
      `learnloop-pwa-${oldBuild}-${oldData}`,
      new Map([
        [
          `${baseHref}index.html`,
          new Response('<html>old</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
        ],
      ]),
    )
    sharedStore.set(
      `learnloop-pwa-data-${oldData}`,
      new Map([
        [
          `${baseHref}data/other_safety.json`,
          new Response(oldPack, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
      ]),
    )
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response('temporary failure', { status: 503 })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          return new Response(newPack, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        buildStamp: newBuild,
        dataStamp: newData,
        dataAssets: ['./data/other_safety.json'],
        dataHashes: {
          './data/manifest.json': fullSha256(manifestJson),
          './data/other_safety.json': fullSha256(newPack),
        },
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
        sharedCacheStore: sharedStore,
      },
    )

    await expect(harness.dispatchLifecycle('install')).rejects.toThrow(/Precache rejected/)
    expect(sharedStore.has(`learnloop-pwa-data-${oldData}`)).toBe(true)
    expect(
      await sharedStore.get(`learnloop-pwa-data-${oldData}`)?.get(`${baseHref}data/other_safety.json`)?.clone().text(),
    ).toBe(oldPack)
    expect(sharedStore.has(`learnloop-pwa-${newBuild}-${newData}`)).toBe(false)
    expect(sharedStore.has(`learnloop-pwa-data-${newData}`)).toBe(false)
  })

  it('aborts a mobile upgrade install and keeps previous caches when a cached pack cannot be refreshed (P2-4)', async () => {
    const baseHref = 'https://example.github.io/LearnLoop-PWA/'
    const oldBuild = 'oldbuild03'
    const oldData = 'olddata0003'
    const newBuild = 'newbuild03'
    const newData = 'newdata0003'
    const manifestJson = JSON.stringify({ schemaVersion: 1, subjects: [] })
    const oldPack = JSON.stringify({ release: 'v1' })
    const newPack = JSON.stringify({ release: 'v2' })
    const sharedStore = new Map<string, Map<string, Response>>()
    sharedStore.set(
      `learnloop-pwa-${oldBuild}-${oldData}`,
      new Map([
        [
          `${baseHref}index.html`,
          new Response('<html>old</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
        ],
      ]),
    )
    sharedStore.set(
      `learnloop-pwa-data-${oldData}`,
      new Map([
        [
          `${baseHref}data/other_safety.json`,
          new Response(oldPack, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
      ]),
    )
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response(manifestJson, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          return new Response('pack unavailable', { status: 503 })
        }
        return new Response('shell', { status: 200 })
      },
      {
        buildStamp: newBuild,
        dataStamp: newData,
        dataAssets: ['./data/other_safety.json'],
        dataHashes: {
          './data/manifest.json': fullSha256(manifestJson),
          './data/other_safety.json': fullSha256(newPack),
        },
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
        sharedCacheStore: sharedStore,
      },
    )

    await expect(harness.dispatchLifecycle('install')).rejects.toThrow(
      /Precache rejected for \.\/data\/other_safety\.json/,
    )
    expect(sharedStore.has(`learnloop-pwa-data-${oldData}`)).toBe(true)
    expect(
      await sharedStore.get(`learnloop-pwa-data-${oldData}`)?.get(`${baseHref}data/other_safety.json`)?.clone().text(),
    ).toBe(oldPack)
    expect(sharedStore.has(`learnloop-pwa-${newBuild}-${newData}`)).toBe(false)
    expect(sharedStore.has(`learnloop-pwa-data-${newData}`)).toBe(false)
  })

  it('retries runtime data fetches with cache reload on hash or MIME mismatch (P2-5)', async () => {
    const manifestJson = JSON.stringify({ schemaVersion: 1, subjects: [] })
    const freshPack = JSON.stringify({ release: 'fresh' })
    const freshLectures = JSON.stringify({ release: 'fresh-lectures' })
    const stalePack = JSON.stringify({ release: 'stale' })
    const calls = new Map<string, RequestCache[]>()
    const record = (key: string, cache: RequestCache) => {
      const list = calls.get(key) ?? []
      list.push(cache)
      calls.set(key, list)
    }
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response(manifestJson, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          record('pack', req.cache)
          return new Response(req.cache === 'reload' ? freshPack : stalePack, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (pathname.endsWith('/data/other_safety_lectures.json')) {
          record('lectures', req.cache)
          return req.cache === 'reload'
            ? new Response(freshLectures, { status: 200, headers: { 'Content-Type': 'application/json' } })
            : new Response('<!doctype html><html>html poison</html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
              })
        }
        return new Response('shell', { status: 200 })
      },
      {
        dataStamp: 'datareload01',
        dataAssets: ['./data/other_safety.json', './data/other_safety_lectures.json'],
        dataHashes: {
          './data/manifest.json': fullSha256(manifestJson),
          './data/other_safety.json': fullSha256(freshPack),
          './data/other_safety_lectures.json': fullSha256(freshLectures),
        },
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(calls.size).toBe(0)

    const packRes = await harness.dispatchFetch({ url: `${harness.baseHref}data/other_safety.json` })
    expect(packRes?.status).toBe(200)
    expect(await packRes?.text()).toBe(freshPack)
    expect(calls.get('pack')).toEqual(['default', 'reload'])

    const lecturesRes = await harness.dispatchFetch({ url: `${harness.baseHref}data/other_safety_lectures.json` })
    expect(lecturesRes?.status).toBe(200)
    expect(await lecturesRes?.text()).toBe(freshLectures)
    expect(calls.get('lectures')).toEqual(['default', 'reload'])

    const dataBucket = harness.cacheStore.get('learnloop-pwa-data-datareload01')
    expect(await dataBucket?.get(`${harness.baseHref}data/other_safety.json`)?.clone().text()).toBe(freshPack)
    expect(await dataBucket?.get(`${harness.baseHref}data/other_safety_lectures.json`)?.clone().text()).toBe(
      freshLectures,
    )
  })

  it('retries runtime media fetches with cache reload on hash or MIME mismatch (P2-5)', async () => {
    const img1 = './data/images/other_safety/q1.webp'
    const img2 = './data/images/other_safety/q2.webp'
    const fresh1 = 'fresh-image-1'
    const fresh2 = 'fresh-image-2'
    const calls = new Map<string, RequestCache[]>()
    const record = (key: string, cache: RequestCache) => {
      const list = calls.get(key) ?? []
      list.push(cache)
      calls.set(key, list)
    }
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/images/other_safety/q1.webp')) {
          record('q1', req.cache)
          return new Response(req.cache === 'reload' ? fresh1 : 'stale-1', {
            status: 200,
            headers: { 'Content-Type': 'image/webp' },
          })
        }
        if (pathname.endsWith('/data/images/other_safety/q2.webp')) {
          record('q2', req.cache)
          return req.cache === 'reload'
            ? new Response(fresh2, { status: 200, headers: { 'Content-Type': 'image/webp' } })
            : new Response('<html>stale</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        mediaStamp: 'mediareload1',
        mediaAssets: [img1, img2],
        mediaHashes: { [img1]: fullSha256(fresh1), [img2]: fullSha256(fresh2) },
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(calls.size).toBe(0)

    const res1 = await harness.dispatchFetch({ url: `${harness.baseHref}data/images/other_safety/q1.webp` })
    expect(res1?.status).toBe(200)
    expect(await res1?.text()).toBe(fresh1)
    expect(calls.get('q1')).toEqual(['default', 'reload'])

    const res2 = await harness.dispatchFetch({ url: `${harness.baseHref}data/images/other_safety/q2.webp` })
    expect(res2?.status).toBe(200)
    expect(await res2?.text()).toBe(fresh2)
    expect(calls.get('q2')).toEqual(['default', 'reload'])

    const mediaBucket = harness.cacheStore.get('learnloop-pwa-media-mediareload1')
    expect(await mediaBucket?.get(`${harness.baseHref}data/images/other_safety/q1.webp`)?.clone().text()).toBe(fresh1)
    expect(await mediaBucket?.get(`${harness.baseHref}data/images/other_safety/q2.webp`)?.clone().text()).toBe(fresh2)
  })

  it('retries runtime shell asset fetches with cache reload on hash or MIME mismatch (P2-5)', async () => {
    const fresh = 'console.log("fresh-shell-asset")'
    const calls: RequestCache[] = []
    const shellHashes: Record<string, string> = {}
    for (const asset of [
      './',
      './index.html',
      './frame-blocker.css',
      './manifest.webmanifest',
      './theme-init.js',
      './icons/icon.svg',
      './icons/icon-192.png',
      './icons/apple-touch-icon.png',
      './assets/index.js',
    ]) {
      shellHashes[asset] = fullSha256('shell')
    }
    shellHashes['./assets/late-check.js'] = fullSha256(fresh)
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        if (pathname.endsWith('/assets/late-check.js')) {
          calls.push(req.cache)
          return req.cache === 'reload'
            ? new Response(fresh, { status: 200, headers: { 'Content-Type': 'application/javascript' } })
            : new Response('<!doctype html><html>stale html</html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
              })
        }
        return new Response('shell', { status: 200 })
      },
      {
        buildAssets: ['./assets/index.js'],
        shellHashes,
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    const res = await harness.dispatchFetch({ url: `${harness.baseHref}assets/late-check.js` })
    expect(res?.status).toBe(200)
    expect(await res?.text()).toBe(fresh)
    expect(calls).toEqual(['default', 'reload'])
    expect(
      await harness.cacheStore
        .get('learnloop-pwa-20261129000000-abc123456789')
        ?.get(`${harness.baseHref}assets/late-check.js`)
        ?.clone()
        .text(),
    ).toBe(fresh)
  })

  it('falls back to the network online for media paths removed from the current release and returns 503 offline', async () => {
    let offline = false
    const visibleImage = './data/images/other_safety/q1.webp'
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.includes('/data/images/other_safety/removed.webp')) {
          if (offline) throw new Error('Offline')
          return new Response('legacy-image-online', {
            status: 200,
            headers: { 'Content-Type': 'image/webp' },
          })
        }
        if (req.url.includes('/data/images/')) {
          return new Response('visible-image', {
            status: 200,
            headers: { 'Content-Type': 'image/webp' },
          })
        }
        if (req.url.endsWith('.json')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        mediaAssets: [visibleImage],
        mediaHashes: { [visibleImage]: fullSha256('visible-image') },
      },
    )
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    const removedUrl = `${harness.baseHref}data/images/other_safety/removed.webp`
    const online = await harness.dispatchFetch({ url: removedUrl })
    expect(online?.status).toBe(200)
    expect(await online?.text()).toBe('legacy-image-online')

    offline = true
    const offlineRes = await harness.dispatchFetch({ url: removedUrl })
    expect(offlineRes?.status).toBe(503)
  })

  it('never background-prefetches data packs or media outside the injected visible subject list on WiFi', async () => {
    const fetched: string[] = []
    const imageBody = 'img'
    const allMediaAssets = [
      './data/images/other_safety/v.webp',
      './data/images/fire_technical/v.webp',
      './data/images/fire_comprehensive/v.webp',
      './data/images/fire_case/v.webp',
    ]
    const mediaHashes = Object.fromEntries(allMediaAssets.map((asset) => [asset, fullSha256(imageBody)]))
    const allDataAssets = [
      './data/other_safety.json',
      './data/other_safety_lectures.json',
      './data/fire_technical.json',
      './data/fire_technical_lectures.json',
      './data/fire_comprehensive.json',
      './data/fire_case.json',
    ]
    const harness = createMockSwHarness(
      async (req) => {
        const url = req.url
        fetched.push(url)
        if (url.includes('/data/images/')) {
          return new Response(imageBody, { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        if (url.endsWith('.json')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        dataAssets: allDataAssets,
        mediaAssets: allMediaAssets,
        mediaHashes,
        navigator: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          connection: { type: 'wifi', effectiveType: '4g', saveData: false },
        },
      },
    )
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA' })

    expect(fetched.some((url) => url.endsWith('/data/other_safety.json'))).toBe(true)
    expect(fetched.some((url) => url.endsWith('/data/other_safety_lectures.json'))).toBe(true)
    expect(fetched.some((url) => url.endsWith('/data/images/other_safety/v.webp'))).toBe(true)
    for (const excluded of ['fire_technical', 'fire_comprehensive', 'fire_case']) {
      expect(fetched.some((url) => url.includes(`/${excluded}`))).toBe(false)
    }

    const statuses: unknown[] = []
    await harness.dispatchMessage(
      { type: 'GET_MEDIA_CACHE_STATUS' },
      { postMessage: (value: unknown) => statuses.push(value) },
    )
    expect(statuses).toEqual([{ cached: 1, total: 1, caching: false }])
  })

  it('clears previousDataByClient on 409 and guards upgrade data/media migration and installing navigation (H6, M10, M11, M12, L7)', () => {
    const swSource =
      fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8') +
      '\n' +
      fs.readFileSync(path.join(ROOT_DIR, 'public/sw-cache.js'), 'utf-8')
    expect(swSource).toContain('ignoreBOM: false')
    expect(swSource).toContain('precacheUpgradedDataPacks')
    expect(swSource).toContain('migrateMatchingMediaAssets')
    expect(swSource).toContain('previousDataByClient.delete(event.clientId)')
    expect(swSource).toContain('event.resultingClientId')
    expect(swSource).toContain('self.registration.installing')
    expect(swSource).toContain("worker.postMessage({ type: 'SKIP_WAITING' })")
    expect(swSource).toContain('offlineResponse(true, true)')
  })
  it('rejects SW messages from untrusted sources or origins outside the service worker scope', async () => {
    let fetchCount = 0
    const harness = createMockSwHarness(
      async () => {
        fetchCount += 1
        return new Response('{}', { status: 200 })
      },
      {
        navigator: {
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
          connection: { type: 'cellular', effectiveType: '4g', saveData: true },
        },
      },
    )
    let replies = 0
    const port = {
      postMessage: () => {
        replies += 1
      },
    }
    await harness.dispatchMessage({ type: 'PREPARE_OFFLINE' }, port, { source: null })
    await harness.dispatchMessage({ type: 'PREPARE_OFFLINE' }, port, {
      source: { url: 'https://example.github.io/Other-App/' },
    })
    await harness.dispatchMessage({ type: 'PREPARE_OFFLINE' }, port, {
      source: { url: 'https://evil.example/LearnLoop-PWA/' },
    })
    await harness.dispatchMessage({ type: 'PREPARE_OFFLINE' }, port, { origin: 'https://evil.example' })
    await harness.dispatchMessage({ type: 'SKIP_WAITING' }, undefined, {
      source: { url: 'https://example.github.io/Other-App/' },
    })
    expect(fetchCount).toBe(0)
    expect(replies).toBe(0)
    expect(harness.skipWaitingCalls).toBe(0)

    await harness.dispatchMessage({ type: 'SKIP_WAITING' })
    expect(harness.skipWaitingCalls).toBe(1)
  })

  it('skips hidden subject data packs in PREPARE_OFFLINE and leaves default precache unchanged', async () => {
    const dataAssets = [
      './data/other_safety.json',
      './data/other_safety_lectures.json',
      './data/fire_technical.json',
      './data/fire_technical_lectures.json',
    ]
    const fetched: string[] = []
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        fetched.push(pathname)
        if (pathname.endsWith('.json')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        visibleSubjectCodes: ['other_safety', 'fire_technical'],
        dataAssets,
        navigator: {
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
          connection: { type: 'cellular', effectiveType: '4g', saveData: true },
        },
      },
    )
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')
    expect(fetched.filter((pathname) => pathname.endsWith('.json'))).toEqual(['/LearnLoop-PWA/data/manifest.json'])

    const replies: unknown[] = []
    await harness.dispatchMessage(
      { type: 'PREPARE_OFFLINE', hiddenSubjectCodes: ['fire_technical', 'fire_technical'] },
      { postMessage: (value: unknown) => replies.push(value) },
    )
    expect(replies).toEqual([{ ready: true }])
    expect(fetched.some((pathname) => pathname.endsWith('/data/other_safety.json'))).toBe(true)
    expect(fetched.some((pathname) => pathname.endsWith('/data/other_safety_lectures.json'))).toBe(true)
    expect(fetched.some((pathname) => pathname.includes('/fire_technical'))).toBe(false)

    // Omitting hiddenSubjectCodes preserves the original full-visible precache behavior.
    await harness.dispatchMessage({ type: 'PREPARE_OFFLINE' }, { postMessage: (value: unknown) => replies.push(value) })
    expect(replies).toEqual([{ ready: true }, { ready: true }])
    expect(fetched.some((pathname) => pathname.endsWith('/data/fire_technical.json'))).toBe(true)
    expect(fetched.some((pathname) => pathname.endsWith('/data/fire_technical_lectures.json'))).toBe(true)
  })

  it('skips hidden subject media during AUTO_PRECACHE_MEDIA, PRECACHE_MEDIA, and status queries', async () => {
    const mediaAssets = ['./data/images/other_safety/q1.webp', './data/images/fire_technical/q2.webp']
    const mediaHashes = {
      [mediaAssets[0]]: fullSha256('image-1'),
      [mediaAssets[1]]: fullSha256('image-2'),
    }
    const fetchedMedia: string[] = []
    const harness = createMockSwHarness(
      async (req) => {
        if (req.url.includes('/data/images/')) {
          fetchedMedia.push(new URL(req.url).pathname)
          const body = req.url.endsWith('q1.webp') ? 'image-1' : 'image-2'
          return new Response(body, { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        if (req.url.endsWith('.json')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        visibleSubjectCodes: ['other_safety', 'fire_technical'],
        mediaAssets,
        mediaHashes,
      },
    )
    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA', hiddenSubjectCodes: ['fire_technical'] })
    expect(fetchedMedia).toEqual(['/LearnLoop-PWA/data/images/other_safety/q1.webp'])

    const statuses: unknown[] = []
    await harness.dispatchMessage(
      { type: 'GET_MEDIA_CACHE_STATUS', hiddenSubjectCodes: ['fire_technical'] },
      { postMessage: (value: unknown) => statuses.push(value) },
    )
    expect(statuses).toEqual([{ cached: 1, total: 1, caching: false }])

    await harness.dispatchMessage(
      { type: 'PRECACHE_MEDIA', hiddenSubjectCodes: ['other_safety'] },
      { postMessage: (value: unknown) => statuses.push(value) },
    )
    expect(statuses[1]).toEqual({ cached: 1, total: 1, caching: false })
    expect(fetchedMedia).toEqual([
      '/LearnLoop-PWA/data/images/other_safety/q1.webp',
      '/LearnLoop-PWA/data/images/fire_technical/q2.webp',
    ])

    // No hiddenSubjectCodes field keeps the original full media status.
    await harness.dispatchMessage(
      { type: 'GET_MEDIA_CACHE_STATUS' },
      { postMessage: (value: unknown) => statuses.push(value) },
    )
    expect(statuses[2]).toEqual({ cached: 2, total: 2, caching: false })
  })

  it('reads persisted hidden subjects during SW upgrade/activate and never background-fetches those packs or images', async () => {
    const baseHref = 'https://example.github.io/LearnLoop-PWA/'
    const oldBuild = 'oldhidden01'
    const oldData = 'oldhidden01'
    const newBuild = 'newhidden01'
    const newData = 'newhidden01'
    const manifestJson = JSON.stringify({ schemaVersion: 1, subjects: [] })
    const oldVisible = JSON.stringify({ release: 'visible-v1' })
    const newVisible = JSON.stringify({ release: 'visible-v2' })
    const cachedHidden = JSON.stringify({ release: 'hidden-cached' })
    const cachedHiddenLectures = JSON.stringify({ release: 'hidden-cached-lectures' })
    const missingHiddenLectures = JSON.stringify({ release: 'hidden-missing-lectures' })
    const visibleImage = './data/images/other_safety/v.webp'
    const hiddenImage = './data/images/fire_technical/v.webp'
    const dataHashes = {
      './data/manifest.json': fullSha256(manifestJson),
      './data/other_safety.json': fullSha256(newVisible),
      './data/fire_technical.json': fullSha256(cachedHidden),
      './data/fire_technical_lectures.json': fullSha256(cachedHiddenLectures),
      './data/fire_case_lectures.json': fullSha256(missingHiddenLectures),
    }
    const mediaHashes = {
      [visibleImage]: fullSha256('visible-image'),
      [hiddenImage]: fullSha256('hidden-image'),
    }
    const sharedStore = new Map<string, Map<string, Response>>()
    sharedStore.set(
      `learnloop-pwa-${oldBuild}-${oldData}`,
      new Map([
        [
          `${baseHref}index.html`,
          new Response('<html>old</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
        ],
      ]),
    )
    sharedStore.set(
      `learnloop-pwa-data-${oldData}`,
      new Map([
        [
          `${baseHref}data/other_safety.json`,
          new Response(oldVisible, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
        [
          `${baseHref}data/fire_technical.json`,
          new Response(cachedHidden, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
        [
          `${baseHref}data/fire_technical_lectures.json`,
          new Response(cachedHiddenLectures, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        ],
      ]),
    )
    sharedStore.set(
      'learnloop-pwa-prefs',
      new Map([
        [
          `${baseHref}__learnloop_sw_prefs__`,
          new Response(JSON.stringify({ hiddenSubjectCodes: ['fire_technical', 'fire_case'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ],
      ]),
    )

    const fetchedPaths: string[] = []
    const harness = createMockSwHarness(
      async (req) => {
        const pathname = new URL(req.url).pathname
        fetchedPaths.push(pathname)
        if (pathname.endsWith('/data/manifest.json')) {
          return new Response(manifestJson, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/other_safety.json')) {
          return new Response(newVisible, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/fire_technical.json')) {
          return new Response(cachedHidden, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/fire_technical_lectures.json')) {
          return new Response(cachedHiddenLectures, { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (pathname.endsWith('/data/fire_case_lectures.json')) {
          return new Response(missingHiddenLectures, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (pathname.endsWith('/data/images/other_safety/v.webp')) {
          return new Response('visible-image', { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        if (pathname.endsWith('/data/images/fire_technical/v.webp')) {
          return new Response('hidden-image', { status: 200, headers: { 'Content-Type': 'image/webp' } })
        }
        return new Response('shell', { status: 200 })
      },
      {
        buildStamp: newBuild,
        dataStamp: newData,
        dataAssets: [
          './data/other_safety.json',
          './data/fire_technical.json',
          './data/fire_technical_lectures.json',
          './data/fire_case_lectures.json',
        ],
        dataHashes,
        visibleSubjectCodes: ['other_safety', 'fire_technical', 'fire_case'],
        mediaAssets: [visibleImage, hiddenImage],
        mediaHashes,
        sharedCacheStore: sharedStore,
      },
    )

    await harness.dispatchLifecycle('install')
    await harness.dispatchLifecycle('activate')

    expect(fetchedPaths).toContain('/LearnLoop-PWA/data/other_safety.json')
    expect(fetchedPaths.some((pathname) => /\/(?:fire_technical|fire_case)/.test(pathname))).toBe(false)
    const newDataBucket = sharedStore.get(`learnloop-pwa-data-${newData}`)
    expect(await newDataBucket?.get(`${baseHref}data/other_safety.json`)?.clone().text()).toBe(newVisible)
    // Previously cached hidden packs/lectures that still match the current hashes are migrated
    // without a network request; missing hidden packs stay absent.
    expect(await newDataBucket?.get(`${baseHref}data/fire_technical.json`)?.clone().text()).toBe(cachedHidden)
    expect(await newDataBucket?.get(`${baseHref}data/fire_technical_lectures.json`)?.clone().text()).toBe(
      cachedHiddenLectures,
    )
    expect(newDataBucket?.has(`${baseHref}data/fire_case_lectures.json`)).toBe(false)
    expect(sharedStore.has('learnloop-pwa-prefs')).toBe(true)

    // A message without an explicit list falls back to the persisted hidden scope.
    await harness.dispatchMessage({ type: 'AUTO_PRECACHE_MEDIA' })
    expect(fetchedPaths).toContain('/LearnLoop-PWA/data/images/other_safety/v.webp')
    expect(fetchedPaths).not.toContain('/LearnLoop-PWA/data/images/fire_technical/v.webp')
  })
})
