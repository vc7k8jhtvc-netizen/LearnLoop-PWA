/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import preact from '@preact/preset-vite'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function collectManifestDataAssets(rootDir: string): string[] {
  const manifestPath = path.join(rootDir, 'data', 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing data manifest at ${manifestPath}`)
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
    subjects?: Array<{ file?: string }>
  }
  if (!Array.isArray(manifest.subjects) || manifest.subjects.length === 0) {
    throw new Error('data/manifest.json contains no subjects')
  }
  const resolvedRoot = path.resolve(rootDir)
  const files = new Set<string>()
  for (const subject of manifest.subjects) {
    if (!subject?.file || typeof subject.file !== 'string') {
      throw new Error('Invalid subject file entry in data/manifest.json')
    }
    const cleanRel = subject.file.replace(/^\.\//, '').replace(/\\/g, '/')
    if (cleanRel.startsWith('/') || cleanRel.split('/').includes('..')) {
      throw new Error(`Unsafe manifest data pack path: ${subject.file}`)
    }
    const resolved = path.resolve(resolvedRoot, cleanRel)
    if (!resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Manifest data pack escapes root directory: ${subject.file}`)
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Manifest referenced data pack missing: ${resolved}`)
    }
    files.add(`./${cleanRel}`)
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

function stampServiceWorker(): Plugin {
  return {
    name: 'stamp-service-worker',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist')
      const swPath = path.join(distDir, 'sw.js')
      if (!fs.existsSync(swPath)) return

      const dataAssets = collectManifestDataAssets(distDir)
      const manifestRaw = fs
        .readFileSync(path.join(distDir, 'data', 'manifest.json'), 'utf-8')
        .replace(/\r\n/g, '\n')
      const dataStamp = crypto
        .createHash('sha256')
        .update(manifestRaw, 'utf-8')
        .digest('hex')
        .slice(0, 12)
      const buildAssets = collectDistAssets(distDir)
      const hasJs = buildAssets.some((f) => f.endsWith('.js'))
      const hasCss = buildAssets.some((f) => f.endsWith('.css'))
      if (!hasJs || !hasCss) {
        throw new Error(
          `Service Worker precache injection failed: expected JS and CSS in dist/assets, got [${buildAssets.join(', ')}]`,
        )
      }

      // Deterministic build stamp derived from bundled asset list & index.html
      const indexHtmlRaw = fs.existsSync(path.join(distDir, 'index.html'))
        ? fs.readFileSync(path.join(distDir, 'index.html'), 'utf-8').replace(/\r\n/g, '\n')
        : ''
      const buildStamp = crypto
        .createHash('sha256')
        .update(`${buildAssets.join('\n')}\n${indexHtmlRaw}`, 'utf-8')
        .digest('hex')
        .slice(0, 12)

      let content = fs.readFileSync(swPath, 'utf-8')
      if (
        !content.includes('__BUILD_STAMP__') ||
        !content.includes('__DATA_STAMP__') ||
        !/\/\*__DATA_ASSETS__\*\/\s*\[\]/.test(content) ||
        !/\/\*__BUILD_ASSETS__\*\/\s*\[\]/.test(content)
      ) {
        throw new Error('dist/sw.js is missing expected build injection placeholders')
      }

      content = content
        .replace(/__BUILD_STAMP__/g, buildStamp)
        .replace(/__DATA_STAMP__/g, dataStamp)
        .replace(/\/\*__DATA_ASSETS__\*\/\s*\[\]/g, JSON.stringify(dataAssets))
        .replace(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/g, JSON.stringify(buildAssets))
      fs.writeFileSync(swPath, content, 'utf-8')
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [preact(), stampServiceWorker()],
  test: {
    include: ['src/**/*.test.ts'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
