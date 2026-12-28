/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite'
import preact from '@preact/preset-vite'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isSafeRelativeDataPath } from './src/lib/dataContract.mjs'
import { normalizeOpenCodeRelayOrigin } from './src/lib/openCodeEndpoint.ts'

export function collectManifestDataAssets(rootDir: string): string[] {
  const manifestPath = path.join(rootDir, 'data', 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing data manifest at ${manifestPath}`)
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
    subjects?: Array<{ file?: string; lectureFile?: string }>
  }
  if (!Array.isArray(manifest.subjects) || manifest.subjects.length === 0) {
    throw new Error('data/manifest.json contains no subjects')
  }
  const resolvedRoot = path.resolve(rootDir)
  const files = new Set<string>()
  const addSafeAsset = (rawFile: string, label: string) => {
    if (!isSafeRelativeDataPath(rawFile)) {
      throw new Error(`Unsafe manifest ${label} path: ${rawFile}`)
    }
    const cleanRel = rawFile.replace(/^\.\//, '')
    const resolved = path.resolve(resolvedRoot, cleanRel)
    if (!resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Manifest ${label} escapes root directory: ${rawFile}`)
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Manifest referenced ${label} missing: ${resolved}`)
    }
    files.add(`./${cleanRel}`)
  }

  for (const subject of manifest.subjects) {
    if (!subject?.file || typeof subject.file !== 'string') {
      throw new Error('Invalid subject file entry in data/manifest.json')
    }
    addSafeAsset(subject.file, 'data pack')
    if (subject.lectureFile !== undefined) {
      if (typeof subject.lectureFile !== 'string' || !subject.lectureFile.trim()) {
        throw new Error('Invalid subject lectureFile entry in data/manifest.json')
      }
      addSafeAsset(subject.lectureFile, 'lecture pack')
    }
  }
  return Array.from(files).sort()
}

function collectDistAssets(distDir: string): string[] {
  const assetsDir = path.join(distDir, 'assets')
  if (!fs.existsSync(assetsDir)) return []
  const collected: string[] = []

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const rel = path.relative(distDir, fullPath).replace(/\\/g, '/')
        collected.push(`./${rel}`)
      }
    }
  }

  walk(assetsDir)
  return collected.sort()
}

const APP_SHELL_STATIC_FILES = [
  'index.html',
  'frame-blocker.css',
  'manifest.webmanifest',
  'theme-init.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-192.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
] as const

const TEXT_APP_SHELL_EXTS = new Set(['.html', '.css', '.js', '.webmanifest', '.svg'])

export function minifyDistDataFiles(distDir: string): void {
  const manifestPath = path.join(distDir, 'data', 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing data manifest at ${manifestPath}`)
  }
  const resolvedRoot = path.resolve(distDir)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
    subjects?: Array<{ file?: string; sha?: string; lectureFile?: string; lectureSha?: string }>
  }
  if (!Array.isArray(manifest.subjects) || manifest.subjects.length === 0) {
    throw new Error('data/manifest.json contains no subjects')
  }

  const minifyAsset = (rawFile: string, label: string): string => {
    if (!isSafeRelativeDataPath(rawFile)) {
      throw new Error(`Unsafe manifest ${label} path: ${rawFile}`)
    }
    const cleanRel = rawFile.replace(/^\.\//, '')
    const resolved = path.resolve(resolvedRoot, cleanRel)
    if (!resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Manifest ${label} escapes root directory: ${rawFile}`)
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Manifest referenced ${label} missing: ${resolved}`)
    }
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8')) as {
      lectures?: Array<{
        sections?: Array<{
          blocks?: Array<{ kind?: string; text?: string; table?: { rows?: unknown[] } }>
        }>
      }>
    }
    if (label === 'lecture pack' && Array.isArray(parsed.lectures)) {
      for (const lec of parsed.lectures) {
        if (!Array.isArray(lec?.sections)) continue
        for (const sec of lec.sections) {
          if (!Array.isArray(sec?.blocks)) continue
          for (const blk of sec.blocks) {
            if (blk?.kind === 'table' && Array.isArray(blk.table?.rows) && blk.table.rows.length > 0) {
              blk.text = ''
            }
          }
        }
      }
    }
    const minified = JSON.stringify(parsed)
    fs.writeFileSync(resolved, minified, 'utf-8')
    return crypto.createHash('sha256').update(minified, 'utf-8').digest('hex').slice(0, 12)
  }

  for (const subject of manifest.subjects) {
    if (!subject?.file || typeof subject.file !== 'string') {
      throw new Error('Invalid subject file entry in data/manifest.json')
    }
    subject.sha = minifyAsset(subject.file, 'data pack')
    if (subject.lectureFile !== undefined) {
      if (typeof subject.lectureFile !== 'string' || !subject.lectureFile.trim()) {
        throw new Error('Invalid subject lectureFile entry in data/manifest.json')
      }
      subject.lectureSha = minifyAsset(subject.lectureFile, 'lecture pack')
    }
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf-8')
}

export function collectMediaAssets(distDir: string): string[] {
  const mediaDir = path.join(distDir, 'data', 'images')
  if (!fs.existsSync(mediaDir)) return []
  const collected: string[] = []
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const rel = path.relative(distDir, fullPath).replace(/\\/g, '/')
        collected.push(`./${rel}`)
      }
    }
  }
  walk(mediaDir)
  return collected.sort()
}

export function computeMediaHashes(distDir: string, mediaAssets: string[]): Record<string, string> {
  return Object.fromEntries(
    mediaAssets.map((asset) => {
      const clean = asset.replace(/^\.\//, '')
      const abs = path.join(distDir, clean)
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`Media asset missing while computing integrity hashes: ${abs}`)
      }
      const hash = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
      return [asset, hash]
    }),
  )
}

export function computeMediaStamp(distDir: string, mediaAssets: string[]): string {
  if (mediaAssets.length === 0) return 'v1'
  const hash = crypto.createHash('sha256')
  for (const rel of mediaAssets) {
    const clean = rel.replace(/^\.\//, '')
    const abs = path.join(distDir, clean)
    if (!fs.existsSync(abs)) continue
    hash.update(`\n--media:${clean}\n`, 'utf-8')
    hash.update(fs.readFileSync(abs))
  }
  return hash.digest('hex').slice(0, 12)
}

export function normalizeTextLineEndings(text: string): string {
  return text.replace(/\r+\n/g, '\n').replace(/\r/g, '\n')
}

export function computeAppShellBuildStamp(distDir: string, buildAssets: string[]): string {
  const hash = crypto.createHash('sha256')
  hash.update(buildAssets.join('\n'), 'utf-8')
  for (const rel of APP_SHELL_STATIC_FILES) {
    const filePath = path.join(distDir, rel)
    if (!fs.existsSync(filePath)) continue
    hash.update(`\n--file:${rel}\n`, 'utf-8')
    const ext = path.extname(rel).toLowerCase()
    if (TEXT_APP_SHELL_EXTS.has(ext)) {
      const normalized = normalizeTextLineEndings(fs.readFileSync(filePath, 'utf-8'))
      hash.update(normalized, 'utf-8')
    } else {
      hash.update(fs.readFileSync(filePath))
    }
  }
  return hash.digest('hex').slice(0, 12)
}

function stampServiceWorker(): Plugin {
  let resolvedOutDir = path.resolve(import.meta.dirname, 'dist')

  return {
    name: 'stamp-service-worker',
    apply: 'build',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const distDir = resolvedOutDir
      const swPath = path.join(distDir, 'sw.js')
      if (!fs.existsSync(swPath)) throw new Error(`Missing production Service Worker: ${swPath}`)

      minifyDistDataFiles(distDir)
      const dataAssets = collectManifestDataAssets(distDir)
      const manifestRaw = fs.readFileSync(path.join(distDir, 'data', 'manifest.json'), 'utf-8')
      const normalizedManifestRaw = normalizeTextLineEndings(manifestRaw)
      const dataStamp = crypto.createHash('sha256').update(normalizedManifestRaw, 'utf-8').digest('hex').slice(0, 12)
      const buildAssets = collectDistAssets(distDir)
      const hasJs = buildAssets.some((f) => f.endsWith('.js'))
      const hasCss = buildAssets.some((f) => f.endsWith('.css'))
      if (!hasJs || !hasCss) {
        throw new Error(
          `Service Worker precache injection failed: expected JS and CSS in ${path.join(distDir, 'assets')}, got [${buildAssets.join(', ')}]`,
        )
      }

      // Deterministic build & media stamps derived from bundled assets and image bytes
      const buildStamp = computeAppShellBuildStamp(distDir, buildAssets)
      const mediaAssets = collectMediaAssets(distDir)
      const mediaStamp = computeMediaStamp(distDir, mediaAssets)
      const mediaHashes = computeMediaHashes(distDir, mediaAssets)

      let content = fs.readFileSync(swPath, 'utf-8')
      if (
        !content.includes('__BUILD_STAMP__') ||
        !content.includes('__DATA_STAMP__') ||
        !content.includes('__MEDIA_STAMP__') ||
        !/\/\*__DATA_ASSETS__\*\/\s*\[\]/.test(content) ||
        !/\/\*__DATA_HASHES__\*\/\s*\{\}/.test(content) ||
        !/\/\*__SHELL_HASHES__\*\/\s*\{\}/.test(content) ||
        !/\/\*__BUILD_ASSETS__\*\/\s*\[\]/.test(content) ||
        !/\/\*__MEDIA_ASSETS__\*\/\s*\[\]/.test(content) ||
        !/\/\*__MEDIA_HASHES__\*\/\s*\{\}/.test(content)
      ) {
        throw new Error(`${swPath} is missing expected build injection placeholders`)
      }

      const dataHashes = Object.fromEntries(
        dataAssets.map((file) => {
          const raw = fs.readFileSync(path.join(distDir, file), 'utf8')
          return [file, crypto.createHash('sha256').update(normalizeTextLineEndings(raw), 'utf8').digest('hex')]
        }),
      )
      dataHashes['./data/manifest.json'] = crypto
        .createHash('sha256')
        .update(normalizedManifestRaw, 'utf-8')
        .digest('hex')
      const shellHashes = Object.fromEntries(
        [...APP_SHELL_STATIC_FILES, ...buildAssets].map((file) => [
          './' + file.replace(/^\.\//, ''),
          crypto
            .createHash('sha256')
            .update(fs.readFileSync(path.join(distDir, file)))
            .digest('hex'),
        ]),
      )
      shellHashes['./'] = shellHashes['./index.html']
      content = content
        .replace(/__BUILD_STAMP__/g, () => buildStamp)
        .replace(/__DATA_STAMP__/g, () => dataStamp)
        .replace(/__MEDIA_STAMP__/g, () => mediaStamp)
        .replace(/\/\*__DATA_ASSETS__\*\/\s*\[\]/g, () => JSON.stringify(dataAssets))
        .replace(/\/\*__DATA_HASHES__\*\/\s*\{\}/g, () => JSON.stringify(dataHashes))
        .replace(/\/\*__SHELL_HASHES__\*\/\s*\{\}/g, () => JSON.stringify(shellHashes))
        .replace(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/g, () => JSON.stringify(buildAssets))
        .replace(/\/\*__MEDIA_ASSETS__\*\/\s*\[\]/g, () => JSON.stringify(mediaAssets))
        .replace(/\/\*__MEDIA_HASHES__\*\/\s*\{\}/g, () => JSON.stringify(mediaHashes))
      fs.writeFileSync(swPath, content, 'utf-8')
    },
  }
}

export function resolveOpenCodeRelayCspOrigin(raw: string | undefined): string | null {
  return normalizeOpenCodeRelayOrigin(raw, false)
}

export function injectOpenCodeRelayCsp(html: string, origin: string | null): string {
  if (!origin) return html
  const marker = "connect-src 'self'"
  const start = html.indexOf(marker)
  if (start < 0) throw new Error('index.html CSP is missing connect-src')
  const end = html.indexOf(';', start)
  if (end < 0) throw new Error('index.html CSP connect-src is missing a terminator')
  const directive = html.slice(start, end)
  if (directive.split(/\s+/).includes(origin)) return html
  return `${html.slice(0, end)} ${origin}${html.slice(end)}`
}

function openCodeRelayCspPlugin(): Plugin {
  let relayOrigin: string | null = null
  return {
    name: 'inject-opencode-relay-csp',
    configResolved(config) {
      const env = loadEnv(config.mode, config.root, '')
      const raw = env.VITE_OPENCODE_RELAY_ORIGIN
      relayOrigin = resolveOpenCodeRelayCspOrigin(raw)
      if (raw && !relayOrigin) {
        throw new Error(
          'VITE_OPENCODE_RELAY_ORIGIN must be an HTTPS origin without a path, query string, credentials, or fragment',
        )
      }
    },
    transformIndexHtml(html) {
      return injectOpenCodeRelayCsp(html, relayOrigin)
    },
  }
}
const pkgJson = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf-8')) as {
  version?: string
}
const APP_VERSION = pkgJson.version ?? '0.0.0'
const publicDir = path.resolve(import.meta.dirname, 'public')
const mediaPaths = collectMediaAssets(publicDir)
const mediaCacheName = `learnloop-pwa-media-${computeMediaStamp(publicDir, mediaPaths)}`

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __OFFLINE_MEDIA__: JSON.stringify({ cacheName: mediaCacheName, paths: mediaPaths }),
  },
  plugins: [preact(), openCodeRelayCspPlugin(), stampServiceWorker()],
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    maxWorkers: 4,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage',
      include: [
        'src/lib/**/*.ts',
        'src/hooks/**/*.ts',
        'src/features/**/*.ts',
        'src/components/app/**/*.ts',
        'src/components/practice/**/*.ts',
      ],
      exclude: ['src/__tests__/**'],
      thresholds: {
        statements: 80,
        branches: 65,
        functions: 80,
        lines: 85,
        'src/components/practice/usePracticeDerivedState.ts': {
          statements: 65,
          branches: 40,
          functions: 70,
          lines: 65,
        },
        'src/hooks/useCloudSync.ts': {
          statements: 85,
          branches: 65,
          functions: 70,
          lines: 85,
        },
        'src/features/cloudSync/controller.ts': {
          statements: 70,
          branches: 60,
          functions: 88,
          lines: 71,
        },
        'src/components/app/useSettingsSyncConfig.ts': {
          statements: 85,
          branches: 70,
          functions: 85,
          lines: 90,
        },
        'src/components/app/useAppHydration.ts': {
          statements: 85,
          branches: 50,
          functions: 100,
          lines: 90,
        },
        'src/components/app/useAppSubjectStats.ts': {
          statements: 80,
          branches: 55,
          functions: 60,
          lines: 85,
        },
        'src/components/app/useSwLifecycle.ts': {
          statements: 90,
          branches: 75,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeViewActions.ts': {
          statements: 85,
          branches: 65,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeOverlays.ts': {
          statements: 85,
          branches: 75,
          functions: 85,
          lines: 90,
        },
        'src/components/practice/usePracticeAutoAdvance.ts': {
          statements: 90,
          branches: 75,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeContextValue.ts': {
          statements: 80,
          branches: 65,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticePromptActions.ts': {
          statements: 85,
          branches: 45,
          functions: 75,
          lines: 90,
        },
        'src/components/practice/usePracticeUiState.ts': {
          statements: 80,
          branches: 60,
          functions: 75,
          lines: 85,
        },
        'src/hooks/progress/useHomeRunActions.ts': {
          statements: 85,
          branches: 65,
          functions: 80,
          lines: 90,
        },
        'src/lib/networkPolicy.ts': {
          statements: 90,
          branches: 75,
          functions: 100,
          lines: 90,
        },
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
