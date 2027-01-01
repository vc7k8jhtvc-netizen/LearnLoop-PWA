import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyDistFiles } from '../../scripts/check-performance-budget.mjs'
import { APP_SHELL_STATIC_FILES } from '../../scripts/dist-manifest.mjs'
import { computeMediaStamp, scanMediaAssets, stampServiceWorker } from '../../vite-plugins/swStamp'

const ROOT_DIR = path.resolve(__dirname, '../..')

function writeFile(root: string, rel: string, content: string | Buffer): string {
  const target = path.join(root, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  return target
}

function fullSha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

describe('build media and dist manifests', () => {
  it('scans media paths, per-file integrity hashes and the aggregate stamp in one pass', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-media-scan-'))
    try {
      const first = Buffer.from([0, 1, 17, 127, 255])
      const second = Buffer.from('nested-webp')
      writeFile(root, 'data/images/a.webp', first)
      writeFile(root, 'data/images/nested/b.webp', second)

      const scan = scanMediaAssets(root)
      expect(scan.paths).toEqual(['./data/images/a.webp', './data/images/nested/b.webp'])
      expect(scan.hashes).toEqual({
        './data/images/a.webp': fullSha256(first),
        './data/images/nested/b.webp': fullSha256(second),
      })
      const expectedStamp = createHash('sha256')
        .update('\n--media:data/images/a.webp\n', 'utf-8')
        .update(first)
        .update('\n--media:data/images/nested/b.webp\n', 'utf-8')
        .update(second)
        .digest('hex')
        .slice(0, 12)
      expect(scan.stamp).toBe(expectedStamp)
      expect(computeMediaStamp(root, scan.paths)).toBe(expectedStamp)
      expect(scanMediaAssets(path.join(root, 'missing'))).toEqual({ paths: [], hashes: {}, stamp: 'v1' })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('injects the shared media scan into sw.js and fails closed when a scanned file is absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-shared-media-'))
    const dist = path.join(root, 'dist')

    try {
      for (const rel of APP_SHELL_STATIC_FILES) writeFile(dist, rel, `fixture:${rel}`)
      writeFile(dist, 'assets/index.js', 'console.log(1)')
      writeFile(dist, 'assets/index.css', 'body{}')
      writeFile(
        dist,
        'data/manifest.json',
        JSON.stringify({
          subjects: [{ code: 'other_safety', name: '其他安全', file: './data/a.json' }],
        }),
      )
      writeFile(dist, 'data/a.json', JSON.stringify({ questions: [] }))
      const mediaBytes = Buffer.from('webp-bytes')
      writeFile(dist, 'data/images/sample.webp', mediaBytes)
      fs.copyFileSync(path.join(ROOT_DIR, 'public/sw.js'), path.join(dist, 'sw.js'))

      const media = scanMediaAssets(dist)
      const invoke = (plugin: ReturnType<typeof stampServiceWorker>) => {
        ;(plugin.configResolved as unknown as (config: { root: string; build: { outDir: string } }) => void)({
          root,
          build: { outDir: 'dist' },
        })
        ;(plugin.closeBundle as unknown as () => void)()
      }

      fs.rmSync(path.join(dist, 'data/images/sample.webp'))
      expect(() => invoke(stampServiceWorker({ media }))).toThrow(
        /Media asset missing or not a regular file after build scan/,
      )
      writeFile(dist, 'data/images/sample.webp', mediaBytes)
      invoke(stampServiceWorker({ media }))

      const stamped = fs.readFileSync(path.join(dist, 'sw.js'), 'utf-8')
      expect(stamped).not.toMatch(/__BUILD_STAMP__|__DATA_STAMP__|__MEDIA_STAMP__/)
      expect(stamped).toContain(`const MEDIA_CACHE_NAME = \`\${CACHE_PREFIX}media-${media.stamp}\``)
      expect(stamped).toContain(`const MEDIA_ASSETS = ${JSON.stringify(media.paths)}`)
      expect(stamped).toContain(`const MEDIA_HASHES = ${JSON.stringify(media.hashes)}`)
      const shellHashes = JSON.parse(stamped.match(/const SHELL_HASHES = (\{.*\})/)?.[1] ?? '{}') as Record<
        string,
        string
      >
      for (const rel of APP_SHELL_STATIC_FILES) {
        expect(shellHashes[`./${rel}`]).toMatch(/^[0-9a-f]{64}$/)
      }
      expect(shellHashes['./assets/index.js']).toMatch(/^[0-9a-f]{64}$/)
      expect(shellHashes['./']).toBe(shellHashes['./index.html'])

      fs.copyFileSync(path.join(ROOT_DIR, 'public/sw.js'), path.join(dist, 'sw.js'))
      invoke(stampServiceWorker())
      const fallbackStamped = fs.readFileSync(path.join(dist, 'sw.js'), 'utf-8')
      expect(fallbackStamped).toContain(`const MEDIA_CACHE_NAME = \`\${CACHE_PREFIX}media-${media.stamp}\``)
      expect(fallbackStamped).toContain(`const MEDIA_HASHES = ${JSON.stringify(media.hashes)}`)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('classifies shared app-shell files separately from media, data and the service worker', () => {
    const dist = path.join(os.tmpdir(), 'learnloop-dist-manifest')
    const rels = [
      ...APP_SHELL_STATIC_FILES,
      'assets/index.js',
      'data/manifest.json',
      'data/images/sample.webp',
      'sw.js',
      'robots.txt',
    ]
    const buckets = classifyDistFiles(
      dist,
      rels.map((rel) => path.join(dist, rel)),
    )
    const toRels = (files: string[]) => files.map((file) => path.relative(dist, file).split(path.sep).join('/'))

    expect(toRels(buckets.appShellFiles)).toEqual([...APP_SHELL_STATIC_FILES, 'assets/index.js'])
    expect(toRels(buckets.mediaFiles)).toEqual(['data/images/sample.webp'])
    expect(toRels(buckets.dataFiles)).toEqual(['data/manifest.json'])
    expect(toRels(buckets.swFiles)).toEqual(['sw.js'])
    expect(toRels(buckets.otherFiles)).toEqual(['robots.txt'])
  })
})
