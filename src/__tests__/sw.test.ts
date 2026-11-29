import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectManifestDataAssets } from '../../vite.config'

const ROOT_DIR = path.resolve(__dirname, '../..')

describe('service worker and CSP security configuration', () => {
  it('scopes cache cleanup strictly to learnloop-pwa- prefix and avoids hardcoded pack filenames', () => {
    const swText = fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    expect(swText).toContain("const CACHE_PREFIX = 'learnloop-pwa-'")
    expect(swText).toContain('k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME && k !== DATA_CACHE_NAME')
    expect(swText).toContain('__DATA_STAMP__')
    expect(swText).toContain('event.waitUntil(networkPromise)')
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
})
