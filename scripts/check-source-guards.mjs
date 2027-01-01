// Long-lived source/CSS invariants only. Behavior and visual details belong in tests/E2E.
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const STYLES_DIR = path.join(ROOT, 'src/styles')
const failures = []

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
}

function readCssBundle(relPath, seen = new Set()) {
  const fullPath = path.resolve(ROOT, relPath)
  if (seen.has(fullPath)) return ''
  seen.add(fullPath)
  const dir = path.dirname(fullPath)
  const raw = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n')
  return raw.replace(/^@import\s+['"](\.[^'"]+)['"]\s*;\s*$/gm, (_, target) => {
    const childRel = path.relative(ROOT, path.resolve(dir, target))
    return readCssBundle(childRel, seen)
  })
}

function check(label, condition) {
  if (!condition) failures.push(label)
}

const appCss = readCssBundle('src/styles/app.css')
const baseCss = readCssBundle('src/styles/base.css')
const sharedCss = readCssBundle('src/styles/shared-content.css')
const tokensCss = readCssBundle('src/styles/tokens.css')

// Mobile/iOS baseline invariants: safe areas, anti-zoom form sizing, 44px controls.
check('shared overlays should reserve top and bottom safe areas', sharedCss.includes('var(--safe-top)'))
check('shared overlays should reserve bottom safe areas', sharedCss.includes('var(--safe-bottom)'))
check(
  'base form controls should stay at 16px to prevent iOS focus zoom',
  baseCss.includes('textarea:not(.subjectiveTextarea),'),
)
check('base select controls should stay at 16px to prevent iOS focus zoom', baseCss.includes('select:not([multiple])'))
check('base controls should retain 44px touch targets', baseCss.includes('min-height: 44px;'))

// Safari 15.4 compatibility: no native CSS cascade layers.
const styleFiles = fs.readdirSync(STYLES_DIR).filter((name) => name.endsWith('.css'))
for (const styleFile of styleFiles) {
  const cssWithoutComments = read(`src/styles/${styleFile}`).replace(/\/\*[\s\S]*?\*\//g, '')
  check(`src/styles/${styleFile} must not use @layer`, !cssWithoutComments.includes('@layer'))
}

// Canonical responsive breakpoint set (440 / 768 / 960 / 1200 boundaries plus compact-desktop 1399).
const ALLOWED_BREAKPOINT_WIDTHS = new Set([440, 767, 768, 959, 960, 1199, 1200, 1399])
for (const styleFile of styleFiles) {
  const css = read(`src/styles/${styleFile}`)
  for (const match of css.matchAll(/@media[^{]*?(?:min|max)-width:\s*(\d+)px/g)) {
    const width = Number(match[1])
    check(`src/styles/${styleFile} uses non-canonical breakpoint ${width}px`, ALLOWED_BREAKPOINT_WIDTHS.has(width))
  }
}

// Theme chrome colors stay aligned across CSS tokens, manifest, and static HTML shells.
const themeColors = read('src/lib/themeColors.ts')
check('light theme color constant should match tokens.css', /LIGHT_THEME_COLOR = '#eef4fc'/.test(themeColors))
check('dark theme color constant should match tokens.css', /DARK_THEME_COLOR = '#070a10'/.test(themeColors))
check('tokens.css light canvas should match LIGHT_THEME_COLOR', tokensCss.includes('--light-canvas: #eef4fc;'))
check('tokens.css dark canvas should match DARK_THEME_COLOR', tokensCss.includes('--dark-canvas: #070a10;'))
check(
  'manifest theme_color should match light canvas',
  read('public/manifest.webmanifest').includes('"theme_color": "#eef4fc"'),
)
check('index.html light theme-color meta should match light canvas', read('index.html').includes('content="#eef4fc"'))
check('app.css should not restore the removed global responsive override layer', !appCss.includes('responsive.css'))

if (failures.length > 0) {
  console.error(`[guards] ${failures.length} source guard(s) failed:`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log('[guards] source and CSS invariants passed')
