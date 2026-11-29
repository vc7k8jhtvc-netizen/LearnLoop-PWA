import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT_DIR = path.resolve(__dirname, '../..')

describe('service worker and CSP security configuration', () => {
  it('scopes cache cleanup strictly to learnloop-pwa- prefix and precaches core assets', () => {
    const swText = fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    expect(swText).toContain("const CACHE_PREFIX = 'learnloop-pwa-'")
    expect(swText).toContain('k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME')
    expect(swText).toContain('./theme-init.js')
    expect(swText).toContain('./icons/icon-192.png')
    expect(swText).toContain('./icons/icon-512.png')
    expect(swText).toContain('./icons/apple-touch-icon.png')
    expect(swText).toContain('__BUILD_STAMP__')
    expect(swText).toMatch(/\/\*__BUILD_ASSETS__\*\/\s*\[\]/)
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
