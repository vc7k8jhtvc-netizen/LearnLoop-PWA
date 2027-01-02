import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { Plugin } from 'vite'
import { isSafePackDataPath } from '../src/lib/dataContract.mjs'
import { APP_CACHE_PREFIX } from '../src/lib/cacheNames.ts'
import { selectVisibleSubjects } from '../src/lib/examFocus.ts'
import { shouldAutoPrecacheBulkAssets } from '../src/lib/networkPolicy.ts'
import type { ManifestSubject } from '../src/types/index.ts'
import { APP_SHELL_STATIC_FILES, BUILD_ASSETS_DIRECTORY } from '../scripts/dist-manifest.mjs'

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
    if (!isSafePackDataPath(rawFile)) {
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
    if (fs.lstatSync(resolved).isSymbolicLink()) {
      throw new Error(`Manifest referenced ${label} must not be a symbolic link: ${rawFile}`)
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

export function collectDistAssets(distDir: string): string[] {
  const assetsDir = path.join(distDir, BUILD_ASSETS_DIRECTORY)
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

const TEXT_APP_SHELL_EXTS = new Set(['.html', '.css', '.js', '.webmanifest', '.svg'])

export interface MediaAssetScan {
  paths: string[]
  hashes: Record<string, string>
  stamp: string
}

export interface StampServiceWorkerOptions {
  media?: MediaAssetScan
}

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
    if (!isSafePackDataPath(rawFile)) {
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
    if (fs.lstatSync(resolved).isSymbolicLink()) {
      throw new Error(`Manifest referenced ${label} must not be a symbolic link: ${rawFile}`)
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

function updateMediaStampHash(hash: ReturnType<typeof crypto.createHash>, cleanRel: string, bytes: Buffer): void {
  hash.update(`\n--media:${cleanRel}\n`, 'utf-8')
  hash.update(bytes)
}

// One directory scan and one file read per asset produce both the cache stamp and integrity map.
export function scanMediaAssets(distDir: string): MediaAssetScan {
  const paths = collectMediaAssets(distDir)
  if (paths.length === 0) return { paths, hashes: {}, stamp: 'v1' }

  const hashes: Record<string, string> = {}
  const stampHash = crypto.createHash('sha256')
  for (const rel of paths) {
    const clean = rel.replace(/^\.\//, '')
    const bytes = fs.readFileSync(path.join(distDir, clean))
    hashes[rel] = crypto.createHash('sha256').update(bytes).digest('hex')
    updateMediaStampHash(stampHash, clean, bytes)
  }
  return { paths, hashes, stamp: stampHash.digest('hex').slice(0, 12) }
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
    updateMediaStampHash(hash, clean, fs.readFileSync(abs))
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

function assertScannedMediaAssetsInDist(distDir: string, media: MediaAssetScan): void {
  for (const rel of media.paths) {
    const clean = rel.replace(/^\.\//, '')
    const abs = path.join(distDir, clean)
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
    if (!stat?.isFile()) {
      throw new Error(`Media asset missing or not a regular file after build scan: ${abs}`)
    }
  }
}

export function stampServiceWorker(options: StampServiceWorkerOptions = {}): Plugin {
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
          `Service Worker precache injection failed: expected JS and CSS in ${path.join(distDir, BUILD_ASSETS_DIRECTORY)}, got [${buildAssets.join(', ')}]`,
        )
      }

      // Deterministic build & media stamps derived from bundled assets and image bytes
      const buildStamp = computeAppShellBuildStamp(distDir, buildAssets)
      const media = options.media ?? scanMediaAssets(distDir)
      if (options.media) assertScannedMediaAssetsInDist(distDir, media)
      const { paths: mediaAssets, hashes: mediaHashes, stamp: mediaStamp } = media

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
        !/\/\*__MEDIA_HASHES__\*\/\s*\{\}/.test(content) ||
        !content.includes('/*__CACHE_PREFIX__*/') ||
        !content.includes('/*__VISIBLE_SUBJECT_CODES__*/') ||
        !content.includes('/*__NETWORK_POLICY_FN__*/')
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
      const manifest = JSON.parse(manifestRaw) as { subjects?: ManifestSubject[] }
      const visibleSubjectCodes = selectVisibleSubjects(manifest.subjects ?? []).map((subject) => subject.code)
      content = content
        .replace(/\/\*__CACHE_PREFIX__\*\/\s*'[^']*'/, () => `'${APP_CACHE_PREFIX}'`)
        .replace(/\/\*__VISIBLE_SUBJECT_CODES__\*\/\s*\[\]/, () => JSON.stringify(visibleSubjectCodes))
        .replace(
          /\/\*__NETWORK_POLICY_FN__\*\/\s*\(\)\s*=>\s*true/,
          () => `(${shouldAutoPrecacheBulkAssets.toString()})`,
        )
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
