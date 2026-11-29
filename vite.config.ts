import { defineConfig, type Plugin } from 'vite'
import preact from '@preact/preset-vite'
import fs from 'node:fs'
import path from 'node:path'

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

      const buildStamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
      const buildAssets = collectDistAssets(distDir)
      const hasJs = buildAssets.some((f) => f.endsWith('.js'))
      const hasCss = buildAssets.some((f) => f.endsWith('.css'))
      if (!hasJs || !hasCss) {
        throw new Error(
          `Service Worker precache injection failed: expected JS and CSS in dist/assets, got [${buildAssets.join(', ')}]`,
        )
      }

      const assetListLiteral = JSON.stringify(buildAssets)
      let content = fs.readFileSync(swPath, 'utf-8')
      if (!content.includes('__BUILD_STAMP__') || !/\/\*__BUILD_ASSETS__\*\/\s*\[\]/.test(content)) {
        throw new Error('dist/sw.js is missing expected build injection placeholders')
      }

      content = content
        .replace(/__BUILD_STAMP__/g, buildStamp)
        .replace(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/g, assetListLiteral)
      fs.writeFileSync(swPath, content, 'utf-8')
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [preact(), stampServiceWorker()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
