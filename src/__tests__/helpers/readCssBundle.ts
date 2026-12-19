import fsSync from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

/**
 * Read a CSS file relative to repository root and recursively inline relative
 * `@import './...';` directives so static stylesheet guards inspect the same
 * effective cascade that Vite bundles.
 */
export function readCssBundle(relPath: string, seen = new Set<string>()): string {
  const fullPath = path.resolve(ROOT, relPath)
  if (seen.has(fullPath)) return ''
  seen.add(fullPath)
  const dir = path.dirname(fullPath)
  const raw = fsSync.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n')
  return raw.replace(/^@import\s+['"](\.[^'"]+)['"]\s*;\s*$/gm, (_, target: string) => {
    const childRel = path.relative(ROOT, path.resolve(dir, target))
    return readCssBundle(childRel, seen)
  })
}
