import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUDGET_KEYS,
  classifyDistFiles,
  parseHtmlReferences,
  runPerformanceCheck,
  walkDist,
} from '../../scripts/check-performance-budget.mjs'
import { createHttpsStaticServer, normalizeBasePath } from '../../scripts/e2e-https-server.mjs'
import {
  parseReleaseChanged,
  resolveDeployDecision,
  sortByCreatedAtDesc,
  validateReleaseSha,
} from '../../scripts/resolve-deploy.mjs'
import { devCspRelax } from '../../vite-plugins/devCspRelax'
import { stampServiceWorker } from '../../vite-plugins/swStamp'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replace(/\r\n/g, '\n')

function makeTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeFile(root: string, rel: string, content: string): string {
  const target = path.join(root, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf-8')
  return target
}

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })

describe('e2e https server basePath normalization', () => {
  it('normalizes empty, root and subpath basePaths without producing double slashes', () => {
    expect(normalizeBasePath(undefined)).toBe('/')
    expect(normalizeBasePath(null)).toBe('/')
    expect(normalizeBasePath('')).toBe('/')
    expect(normalizeBasePath('/')).toBe('/')
    expect(normalizeBasePath('///')).toBe('/')
    expect(normalizeBasePath('app')).toBe('/app/')
    expect(normalizeBasePath('/app')).toBe('/app/')
    expect(normalizeBasePath('app/')).toBe('/app/')
    expect(normalizeBasePath('//app//')).toBe('/app/')
    expect(normalizeBasePath('/LearnLoop-PWA/')).toBe('/LearnLoop-PWA/')
  })

  it('builds a clean root URL when basePath is "/"', async () => {
    const root = makeTemp('learnloop-https-')
    try {
      writeFile(root, 'index.html', 'ok')
      const server = await createHttpsStaticServer({ rootDir: root, port: 0, basePath: '/' })
      try {
        expect(server.url).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/)
        expect(server.url.endsWith('/')).toBe(false)
      } finally {
        await server.close()
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('deploy release resolution', () => {
  const TARGET = 'a'.repeat(40)
  const OTHER = 'b'.repeat(40)

  function mockApi({
    deployments = [] as { id: number; sha: string; created_at?: string }[],
    statusesById = {} as Record<number, { id?: number; state: string; created_at?: string }[]>,
    failDeployments = false,
  }) {
    const calls: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      if (url.includes('/deployments?environment=github-pages')) {
        if (failDeployments) return jsonResponse({ message: 'server error' }, 500)
        return jsonResponse(deployments)
      }
      const match = url.match(/\/deployments\/(\d+)\/statuses/)
      if (match) return jsonResponse(statusesById[Number(match[1])] ?? [])
      return jsonResponse({}, 404)
    }) as typeof fetch
    return { calls, fetchImpl }
  }

  it('validates release SHA and changed flags', async () => {
    expect(validateReleaseSha(TARGET)).toBe(TARGET)
    expect(() => validateReleaseSha('abc')).toThrow(/Invalid release SHA/)
    expect(parseReleaseChanged(undefined)).toBe(true)
    expect(parseReleaseChanged('')).toBe(true)
    expect(parseReleaseChanged('true')).toBe(true)
    expect(parseReleaseChanged('false')).toBe(false)
    expect(() => parseReleaseChanged('maybe')).toThrow(/Invalid release-changed/)
    await expect(
      resolveDeployDecision({ releaseSha: 'nope', releaseChanged: true, repo: 'o/r', token: 't' }),
    ).rejects.toThrow(/Invalid release SHA/)
  })

  it('always proceeds for version bumps without calling the deployments API', async () => {
    const { calls, fetchImpl } = mockApi({})
    const decision = await resolveDeployDecision({
      releaseSha: TARGET,
      releaseChanged: true,
      repo: 'o/r',
      token: 't',
      fetchImpl,
      log: null,
    })
    expect(decision).toMatchObject({ sha: TARGET, proceed: true, reason: 'changed', lastDeployedSha: null })
    expect(calls).toEqual([])
  })

  it('sorts deployments and statuses by created_at and skips only when the exact commit is live', async () => {
    const { calls, fetchImpl } = mockApi({
      deployments: [
        { id: 100, sha: OTHER, created_at: '2026-01-01T00:00:00Z' },
        { id: 300, sha: TARGET, created_at: '2026-01-03T00:00:00Z' },
        { id: 200, sha: OTHER, created_at: '2026-01-02T00:00:00Z' },
      ],
      statusesById: {
        100: [{ id: 1, state: 'success', created_at: '2026-01-01T00:01:00Z' }],
        200: [{ id: 2, state: 'success', created_at: '2026-01-02T00:01:00Z' }],
        300: [{ id: 3, state: 'success', created_at: '2026-01-03T00:01:00Z' }],
      },
    })
    const decision = await resolveDeployDecision({
      releaseSha: TARGET,
      releaseChanged: false,
      repo: 'o/r',
      token: 't',
      fetchImpl,
      log: null,
    })
    expect(decision).toMatchObject({
      sha: TARGET,
      proceed: false,
      reason: 'already-deployed',
      lastDeployedSha: TARGET,
    })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toContain('/deployments/300/statuses?per_page=30')
  })

  it('reads each deployment latest status by created_at instead of trusting array order', async () => {
    const { fetchImpl } = mockApi({
      deployments: [
        { id: 100, sha: OTHER, created_at: '2026-01-01T00:00:00Z' },
        { id: 200, sha: TARGET, created_at: '2026-01-03T00:00:00Z' },
      ],
      statusesById: {
        200: [
          { id: 11, state: 'success', created_at: '2026-01-03T00:01:00Z' },
          { id: 12, state: 'failure', created_at: '2026-01-03T00:02:00Z' },
        ],
        100: [{ id: 21, state: 'success', created_at: '2026-01-01T00:01:00Z' }],
      },
    })
    const decision = await resolveDeployDecision({
      releaseSha: TARGET,
      releaseChanged: false,
      repo: 'o/r',
      token: 't',
      fetchImpl,
      log: null,
    })
    expect(decision).toMatchObject({
      proceed: true,
      reason: 'not-deployed',
      lastDeployedSha: OTHER,
    })
  })

  it('orders created_at descending with id and missing timestamps as deterministic fallbacks', () => {
    expect(
      sortByCreatedAtDesc([
        { id: 1, created_at: '2026-01-01T00:00:00Z' },
        { id: 3, created_at: '2026-01-03T00:00:00Z' },
        { id: 2, created_at: '2026-01-02T00:00:00Z' },
      ]).map((item) => item.id),
    ).toEqual([3, 2, 1])
    expect(sortByCreatedAtDesc([{ id: 1 }, { id: 5 }, { id: 3 }]).map((item) => item.id)).toEqual([5, 3, 1])
  })

  it('fails open to deployment when deployment API data or credentials are unavailable', async () => {
    const failing = mockApi({ failDeployments: true })
    const decision = await resolveDeployDecision({
      releaseSha: TARGET,
      releaseChanged: false,
      repo: 'o/r',
      token: 't',
      fetchImpl: failing.fetchImpl,
      log: null,
    })
    expect(decision).toMatchObject({ proceed: true, reason: 'deployments-unavailable' })
    expect(decision.warnings.length).toBeGreaterThan(0)

    let called = false
    const noCallFetch = (async () => {
      called = true
      return jsonResponse([])
    }) as typeof fetch
    const noCreds = await resolveDeployDecision({
      releaseSha: TARGET,
      releaseChanged: false,
      repo: '',
      token: '',
      env: {},
      fetchImpl: noCallFetch,
      log: null,
    })
    expect(noCreds).toMatchObject({ proceed: true, reason: 'deployments-unavailable' })
    expect(called).toBe(false)
  })
})

describe('performance budget script hardening', () => {
  const pkgVersion = '9.9.9'

  function makeFixture(
    overrides: { embeddedVersion?: string; swContent?: string; budgets?: Record<string, number> } = {},
  ) {
    const root = makeTemp('learnloop-perf-')
    const dist = path.join(root, 'dist')
    writeFile(root, 'package.json', JSON.stringify({ version: pkgVersion }, null, 2))
    writeFile(
      dist,
      'index.html',
      `<!doctype html><link rel='stylesheet' href='./assets/app.css'><link rel="icon" href="/icons/icon.svg"><script src=./assets/app.js></script>`,
    )
    writeFile(
      dist,
      'assets/app.js',
      `const version = '${overrides.embeddedVersion ?? pkgVersion}'; console.log(version)`,
    )
    writeFile(dist, 'assets/app.css', 'body{color:red}')
    writeFile(dist, 'icons/icon.svg', '<svg></svg>')
    writeFile(dist, 'data/a.json', JSON.stringify({ items: [1, 2, 3] }))
    writeFile(dist, 'data/images/x.webp', 'offline-media-bytes')
    writeFile(
      dist,
      'sw.js',
      overrides.swContent ??
        "const CACHE_PREFIX = 'learnloop-pwa-'\nconst CACHE_NAME = `${CACHE_PREFIX}0123456789ab-abcdef123456`\n",
    )
    writeFile(dist, 'robots.txt', 'User-agent: *\n')
    const budgets: Record<string, number> = {
      initialGzipBytes: 1_000_000,
      appShellGzipBytes: 1_000_000,
      swGzipBytes: 1_000_000,
      dataRawBytes: 1_000_000,
      mediaRawBytes: 1_000_000,
      offlineRawBytes: 2_000_000,
      otherRawBytes: 1024,
      distRawBytes: 2_000_000,
      ...overrides.budgets,
    }
    const budgetFile = writeFile(root, 'budget.json', JSON.stringify(budgets))
    return { root, dist, budgetFile, packageJsonPath: path.join(root, 'package.json') }
  }

  it('parses single-quoted, double-quoted and unquoted index.html script/link references', () => {
    const references = parseHtmlReferences(
      [
        `<script src='./theme-init.js'></script>`,
        `<link rel='stylesheet' href='./assets/app.css'>`,
        `<link rel="icon" href="/icons/icon.svg">`,
        `<script src=./assets/unquoted.js></script>`,
        `<script src="https://cdn.example.com/x.js"></script>`,
        `<link href="data:text/css,x">`,
        `<link rel="canonical" href="#top">`,
      ].join(''),
    )
    expect(references.map((ref) => [ref.tag, ref.rel, ref.isEntry])).toEqual([
      ['script', 'theme-init.js', true],
      ['link', 'assets/app.css', true],
      ['link', 'icons/icon.svg', false],
      ['script', 'assets/unquoted.js', true],
    ])
  })

  it('classifies dist files into explicit buckets and sends unknown paths to other', () => {
    const fixture = makeFixture()
    try {
      writeFile(fixture.dist, 'extra/big.bin', 'x')
      const buckets = classifyDistFiles(fixture.dist, walkDist(fixture.dist))
      const rels = (files: string[]) => files.map((file) => path.relative(fixture.dist, file).split(path.sep).join('/'))
      expect(rels(buckets.appShellFiles).sort()).toEqual([
        'assets/app.css',
        'assets/app.js',
        'icons/icon.svg',
        'index.html',
      ])
      expect(rels(buckets.swFiles)).toEqual(['sw.js'])
      expect(rels(buckets.dataFiles)).toEqual(['data/a.json'])
      expect(rels(buckets.mediaFiles)).toEqual(['data/images/x.webp'])
      expect(rels(buckets.otherFiles).sort()).toEqual(['extra/big.bin', 'robots.txt'])
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it('measures initial, service worker, offline and unclassified buckets and reports freshness', () => {
    const fixture = makeFixture()
    try {
      const result = runPerformanceCheck({
        distDir: fixture.dist,
        budgetFile: fixture.budgetFile,
        packageJsonPath: fixture.packageJsonPath,
        log: null,
      })
      expect(result.freshness).toMatchObject({
        version: pkgVersion,
        buildStamp: '0123456789ab',
        dataStamp: 'abcdef123456',
      })
      expect(result.freshness.embeddedIn).toEqual(['assets/app.js'])
      expect(result.metrics.initialGzip).toBeGreaterThan(0)
      expect(result.metrics.swGzip).toBeGreaterThan(0)
      expect(result.metrics.otherRaw).toBe(Buffer.byteLength('User-agent: *\n'))
      expect(result.otherFiles).toEqual(['robots.txt'])
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it('rejects stale dist versions, missing entry resources and un-injected Service Workers', () => {
    const stale = makeFixture({ embeddedVersion: '9.9.8' })
    try {
      expect(() =>
        runPerformanceCheck({
          distDir: stale.dist,
          budgetFile: stale.budgetFile,
          packageJsonPath: stale.packageJsonPath,
          log: null,
        }),
      ).toThrow(/stale or unversioned/)
    } finally {
      fs.rmSync(stale.root, { recursive: true, force: true })
    }

    const missingAsset = makeFixture()
    try {
      writeFile(missingAsset.dist, 'index.html', `<script src='./assets/missing.js'></script>`)
      expect(() =>
        runPerformanceCheck({
          distDir: missingAsset.dist,
          budgetFile: missingAsset.budgetFile,
          packageJsonPath: missingAsset.packageJsonPath,
          log: null,
        }),
      ).toThrow(/rendered html resource|referenced html resource is missing|missing in dist/)
    } finally {
      fs.rmSync(missingAsset.root, { recursive: true, force: true })
    }

    const unstamped = makeFixture({
      swContent: "const CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__-__DATA_STAMP__'\n",
    })
    try {
      expect(() =>
        runPerformanceCheck({
          distDir: unstamped.dist,
          budgetFile: unstamped.budgetFile,
          packageJsonPath: unstamped.packageJsonPath,
          log: null,
        }),
      ).toThrow(/build placeholders/)
    } finally {
      fs.rmSync(unstamped.root, { recursive: true, force: true })
    }
  })

  it('fails when unclassified files exceed the other-files budget', () => {
    const fixture = makeFixture({ budgets: { otherRawBytes: 8 } })
    try {
      expect(() =>
        runPerformanceCheck({
          distDir: fixture.dist,
          budgetFile: fixture.budgetFile,
          packageJsonPath: fixture.packageJsonPath,
          log: null,
        }),
      ).toThrow(/unclassified files raw exceeded budget/)
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it('keeps perf-budget.json aligned with all budget keys and healthy headroom', () => {
    const budget = JSON.parse(read('perf-budget.json')) as Record<string, number>
    expect(Object.keys(budget).sort()).toEqual([...BUDGET_KEYS].sort())
    for (const key of BUDGET_KEYS) expect(budget[key], key).toBeGreaterThan(0)
    expect(budget.initialGzipBytes).toBeGreaterThanOrEqual(105 * 1024)
    expect(budget.initialGzipBytes).toBeLessThanOrEqual(112 * 1024)
    expect(budget.swGzipBytes).toBeGreaterThanOrEqual(96 * 1024)
    expect(budget.otherRawBytes).toBeLessThanOrEqual(16 * 1024)
    const script = read('scripts/check-performance-budget.mjs')
    expect(script).toContain('checkDistFreshness')
    expect(script).toContain('parseHtmlReferences')
    expect(script).toContain('classifyDistFiles')
  })
})

describe('coverage and build configuration guards', () => {
  it('includes Vite plugins in coverage, documents the VM-evaluated SW exclusion and keeps thresholds', () => {
    const vitestConfig = read('vitest.config.ts')
    expect(vitestConfig).toContain("'vite-plugins/**/*.ts'")
    expect(vitestConfig).toContain('public/sw.js')
    expect(vitestConfig).toContain('public/sw-cache.js')
    expect(vitestConfig).toContain('vm.runInContext')
    expect(vitestConfig).toContain("'public/**'")
    for (const key of [
      'vite-plugins/swStamp.ts',
      'src/hooks/usePracticeTimer.ts',
      'src/hooks/useThemeMode.ts',
      'src/components/ErrorBoundary.tsx',
    ]) {
      expect(vitestConfig, key).toContain(key)
    }
    expect(vitestConfig).toMatch(/statements:\s*73/)
    expect(vitestConfig).toMatch(/branches:\s*64/)
    expect(vitestConfig).toMatch(/functions:\s*64/)
    expect(vitestConfig).toMatch(/lines:\s*76/)
  })

  it('typechecks vitest.config.ts via tsconfig include', () => {
    const tsconfig = JSON.parse(read('tsconfig.json')) as { include?: string[] }
    expect(tsconfig.include).toContain('vitest.config.ts')
    expect(tsconfig.include).toContain('playwright.config.ts')
  })

  it('keeps the VM-evaluated Service Worker sources exercised by behavior tests', () => {
    const swTests = read('src/__tests__/sw.test.ts')
    expect(swTests).toContain("'public/sw.js'")
    expect(swTests).toContain("'public/sw-cache.js'")
    expect((swTests.match(/\bit\(/g) || []).length).toBeGreaterThan(20)
  })

  it('covers the Vite Service Worker stamping plugin end to end', () => {
    const root = makeTemp('learnloop-stamp-')
    const dist = path.join(root, 'dist')
    const writeDist = (rel: string, content: string) => writeFile(dist, rel, content)
    const runPlugin = () => {
      const plugin = stampServiceWorker()
      ;(plugin.configResolved as unknown as (config: { root: string; build: { outDir: string } }) => void)({
        root,
        build: { outDir: 'dist' },
      })
      ;(plugin.closeBundle as unknown as () => void)()
    }
    try {
      writeDist('assets/index.js', 'console.log(1)')
      writeDist('assets/index.css', 'body{}')
      writeDist('index.html', '<html></html>')
      writeDist('frame-blocker.css', '.block{}')
      writeDist('manifest.webmanifest', '{}')
      writeDist('theme-init.js', 'void 0')
      writeDist('sw-cache.js', 'self.__swCache = {}')
      for (const icon of [
        'icons/icon.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-192.png',
        'icons/icon-maskable-512.png',
        'icons/apple-touch-icon.png',
      ]) {
        writeDist(icon, 'icon-bytes')
      }
      writeDist(
        'data/manifest.json',
        JSON.stringify({
          subjects: [
            {
              code: 'other_safety',
              name: '其他安全',
              file: './data/a.json',
              lectureFile: './data/a_lecture.json',
            },
          ],
        }),
      )
      writeDist('data/a.json', JSON.stringify({ questions: [] }))
      writeDist(
        'data/a_lecture.json',
        JSON.stringify({
          lectures: [
            {
              sections: [
                {
                  blocks: [{ kind: 'table', text: 'duplicate table rows', table: { rows: [['a', 'b']] } }],
                },
              ],
            },
          ],
        }),
      )
      writeDist('data/images/sample.webp', 'webp-bytes')
      writeDist('sw.js', read('public/sw.js'))

      runPlugin()

      const stamped = fs.readFileSync(path.join(dist, 'sw.js'), 'utf-8')
      expect(stamped).not.toMatch(/__BUILD_STAMP__|__DATA_STAMP__|__MEDIA_STAMP__/)
      expect(stamped).not.toContain('__CACHE_PREFIX__')
      expect(stamped).toMatch(/\$\{CACHE_PREFIX\}[0-9a-f]{12}-[0-9a-f]{12}/)
      const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'data/manifest.json'), 'utf-8')) as {
        subjects: { sha: string; lectureSha: string }[]
      }
      expect(manifest.subjects[0].sha).toMatch(/^[0-9a-f]{12}$/)
      expect(manifest.subjects[0].lectureSha).toMatch(/^[0-9a-f]{12}$/)
      const lecture = JSON.parse(fs.readFileSync(path.join(dist, 'data/a_lecture.json'), 'utf-8')) as {
        lectures: { sections: { blocks: { text: string }[] }[] }[]
      }
      expect(lecture.lectures[0].sections[0].blocks[0].text).toBe('')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a missing Service Worker or uninjected template placeholders', () => {
    const root = makeTemp('learnloop-stamp-errors-')
    const dist = path.join(root, 'dist')
    const runPlugin = () => {
      const plugin = stampServiceWorker()
      ;(plugin.configResolved as unknown as (config: { root: string; build: { outDir: string } }) => void)({
        root,
        build: { outDir: 'dist' },
      })
      ;(plugin.closeBundle as unknown as () => void)()
    }
    try {
      fs.mkdirSync(dist, { recursive: true })
      expect(() => runPlugin()).toThrow(/Missing production Service Worker/)
      writeFile(dist, 'sw.js', 'self.addEventListener("install", () => {})')
      expect(() => runPlugin()).toThrow(/missing data\/manifest\.json|Missing data manifest/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('relaxes the production CSP only for vite serve', () => {
    const plugin = devCspRelax()
    expect(plugin.name).toBe('learnloop-dev-csp-relax')
    expect(plugin.apply).toBe('serve')
    const hook = plugin.transformIndexHtml
    expect(typeof hook).toBe('function')
    const transform = hook as (html: string) => string
    const html = transform(`<meta http-equiv="Content-Security-Policy" content="style-src 'self'; connect-src 'self'">`)
    expect(html).toContain("style-src 'self' 'unsafe-inline'")
    expect(html).toContain("connect-src 'self' ws: wss:")
  })
})
