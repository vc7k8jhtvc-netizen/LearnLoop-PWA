import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { collectManifestDataAssets, computeAppShellBuildStamp } from '../../vite.config'

const ROOT_DIR = path.resolve(__dirname, '../..')

function createMockSwHarness(
  fetchImpl: (req: Request) => Promise<Response>,
  opts?: {
    buildStamp?: string
    dataStamp?: string
    sharedCacheStore?: Map<string, Map<string, Response>>
  },
) {
  const buildStamp = opts?.buildStamp ?? '20261129000000'
  const dataStamp = opts?.dataStamp ?? 'abc123456789'
  const swSource = fs
    .readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    .replace(/__BUILD_STAMP__/g, buildStamp)
    .replace(/__DATA_STAMP__/g, dataStamp)
    .replace(/\/\*__DATA_ASSETS__\*\/\s*\[\]/g, JSON.stringify(['./data/fire_technical.json']))
    .replace(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/g, JSON.stringify(['./assets/index.js']))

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
  const selfMock = {
    location: { origin, href: `${baseHref}sw.js` },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.set(type, fn)
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  }

  const sandbox = {
    self: selfMock,
    caches: cachesMock,
    fetch: (reqOrUrl: string | Request) =>
      fetchImpl(typeof reqOrUrl === 'string' ? new Request(resolveKey(reqOrUrl)) : reqOrUrl),
    URL,
    Response,
    Request,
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
    async dispatchFetch(request: {
      url: string
      method?: string
      mode?: string
      cache?: RequestCache
    }): Promise<Response | null> {
      let responsePromise: Promise<Response> | null = null
      const waits: Promise<unknown>[] = []
      const handler = listeners.get('fetch')!
      handler({
        request: {
          url: request.url,
          method: request.method ?? 'GET',
          mode: request.mode ?? 'cors',
          cache: request.cache ?? 'default',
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
    const swText = fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    expect(swText).toContain("const CACHE_PREFIX = 'learnloop-pwa-'")
    expect(swText).toContain('k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME && k !== DATA_CACHE_NAME')
    expect(swText).toContain('__DATA_STAMP__')
    expect(swText).toContain('res.ok && !res.redirected')
    expect(swText).toContain('ignoreVary: true')
    expect(swText).toContain('offlineResponse()')
    expect(swText).toContain('./theme-init.js')
    expect(swText).toContain('./icons/icon-192.png')
    expect(swText).toContain('./icons/icon-512.png')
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

    const harness = createMockSwHarness(async (req) => {
      networkCalls += 1
      if (failNetwork) {
        throw new Error('Offline network error')
      }
      if (req.url.endsWith('/data/fire_technical.json')) {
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

    expect(harness.cacheStore.has('learnloop-pwa-oldbuild')).toBe(false)
    expect(harness.cacheStore.has('other-app-cache')).toBe(true)
    expect(harness.cacheStore.has('learnloop-pwa-20261129000000')).toBe(true)
    expect(harness.cacheStore.has('learnloop-pwa-data-abc123456789')).toBe(true)
    expect(
      harness.cacheStore
        .get('learnloop-pwa-20261129000000')
        ?.has(`${harness.baseHref}data/manifest.json`),
    ).toBe(false)
    expect(
      harness.cacheStore
        .get('learnloop-pwa-data-abc123456789')
        ?.has(`${harness.baseHref}data/manifest.json`),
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
      url: `${harness.baseHref}data/fire_technical.json`,
      cache: 'reload',
    })
    expect(await reloadedPack?.text()).toContain('v2')
    expect(networkCalls).toBe(callsAfterInstall + 1)

    // Redirected navigation response must NOT overwrite cached ./index.html
    simulateRedirect = true
    await harness.dispatchFetch({ url: `${harness.baseHref}`, mode: 'navigate' })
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

  it('collects data packs dynamically from manifest.json including newly added subjects', () => {
    const realPacks = collectManifestDataAssets(path.join(ROOT_DIR, 'public'))
    expect(realPacks).toEqual(['./data/fire_comprehensive.json', './data/fire_technical.json'])

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-sw-test-'))
    try {
      const dataDir = path.join(tmpRoot, 'data')
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(
        path.join(dataDir, 'manifest.json'),
        JSON.stringify({
          schemaVersion: 1,
          subjects: [
            { file: 'data/fire_technical.json' },
            { file: 'data/fire_case_study.json' },
          ],
        }),
      )
      fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), '{}')
      fs.writeFileSync(path.join(dataDir, 'fire_case_study.json'), '{}')

      expect(collectManifestDataAssets(tmpRoot)).toEqual([
        './data/fire_case_study.json',
        './data/fire_technical.json',
      ])
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('enforces strict CSP without inline scripts in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8')
    expect(html).toContain('http-equiv="Content-Security-Policy"')
    expect(html).toContain("default-src 'self'")
    expect(html).toContain("script-src 'self'")
    expect(html).toContain("connect-src 'self' https://api.github.com")
    expect(html).toContain('name="referrer" content="no-referrer"')
    expect(html).toContain('<script src="./theme-init.js"></script>')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i)
  })

  it('prevents data-only SW install from overwriting active manifest.json and includes static shell files in buildStamp', async () => {
    let version = 'v1'
    const sharedStore = new Map<string, Map<string, Response>>()
    const fetcher = async (req: Request) => {
      if (req.url.endsWith('/data/manifest.json') || req.url.endsWith('/data/fire_technical.json')) {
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

    const oldManifest = sharedStore
      .get('learnloop-pwa-data-data_v1')
      ?.get(`${v1Harness.baseHref}data/manifest.json`)
    const newManifest = sharedStore
      .get('learnloop-pwa-data-data_v2')
      ?.get(`${v2Harness.baseHref}data/manifest.json`)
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
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('caches /data/images/ assets in MEDIA_CACHE_NAME independently across data upgrades and supports reload & offline 503', async () => {
    let imageBody = 'webp-v1'
    let failNetwork = false
    let fetchCount = 0
    const sharedStore = new Map<string, Map<string, Response>>()

    const fetcher = async (req: Request) => {
      if (req.url.includes('/data/images/')) {
        fetchCount += 1
        if (failNetwork) throw new Error('Offline')
        return new Response(imageBody, { status: 200 })
      }
      if (req.url.endsWith('/data/manifest.json') || req.url.endsWith('/data/fire_technical.json')) {
        return new Response('{}', { status: 200 })
      }
      return new Response('shell', { status: 200 })
    }

    const v1 = createMockSwHarness(fetcher, {
      buildStamp: 'b1',
      dataStamp: 'd1',
      sharedCacheStore: sharedStore,
    })
    await v1.dispatchLifecycle('install')
    await v1.dispatchLifecycle('activate')

    const imgUrl = `${v1.baseHref}data/images/fire_technical/q1.webp`
    const missImgUrl = `${v1.baseHref}data/images/fire_technical/missing.webp`

    // First fetch populates MEDIA_CACHE_NAME
    const res1 = await v1.dispatchFetch({ url: imgUrl })
    expect(await res1?.text()).toBe('webp-v1')
    expect(fetchCount).toBe(1)
    expect(sharedStore.get('learnloop-pwa-media-v1')?.has(imgUrl)).toBe(true)

    // Second fetch hits cache without network request
    imageBody = 'webp-v2'
    const res2 = await v1.dispatchFetch({ url: imgUrl })
    expect(await res2?.text()).toBe('webp-v1')
    expect(fetchCount).toBe(1)

    // Data-only upgrade cleans old DATA_CACHE_NAME but preserves MEDIA_CACHE_NAME
    const v2 = createMockSwHarness(fetcher, {
      buildStamp: 'b1',
      dataStamp: 'd2',
      sharedCacheStore: sharedStore,
    })
    await v2.dispatchLifecycle('install')
    await v2.dispatchLifecycle('activate')
    expect(sharedStore.has('learnloop-pwa-data-d1')).toBe(false)
    expect(sharedStore.get('learnloop-pwa-media-v1')?.has(imgUrl)).toBe(true)

    // cache: 'reload' refreshes cached image
    const resReload = await v2.dispatchFetch({ url: imgUrl, cache: 'reload' })
    expect(await resReload?.text()).toBe('webp-v2')
    expect(fetchCount).toBe(2)

    // Offline hit returns cached image; offline miss returns 503
    failNetwork = true
    const offlineHit = await v2.dispatchFetch({ url: imgUrl })
    expect(offlineHit?.status).toBe(200)
    expect(await offlineHit?.text()).toBe('webp-v2')

    const offlineMiss = await v2.dispatchFetch({ url: missImgUrl })
    expect(offlineMiss?.status).toBe(503)
  })
})
