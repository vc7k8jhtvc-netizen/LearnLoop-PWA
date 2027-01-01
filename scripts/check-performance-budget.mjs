import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { DIST_FILE_GROUPS } from './dist-manifest.mjs'

const MIB = 1024 * 1024
const KIB = 1024
export const BUDGET_KEYS = Object.freeze([
  'initialGzipBytes',
  'appShellGzipBytes',
  'swGzipBytes',
  'dataRawBytes',
  'mediaRawBytes',
  'offlineRawBytes',
  'otherRawBytes',
  'distRawBytes',
])

// Budgets intentionally keep modest (roughly 5%–15%) headroom over the current release so a
// content or dependency regression is visible before it becomes a device issue.
function loadBudgets(file) {
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`[perf] cannot read budget file ${file}: ${error instanceof Error ? error.message : error}`, {
      cause: error,
    })
  }
  const unknown = Object.keys(parsed ?? {}).filter((key) => !BUDGET_KEYS.includes(key))
  if (unknown.length > 0) {
    throw new Error(`[perf] unknown budget keys in ${file}: ${unknown.join(', ')}`)
  }
  const budgets = {}
  for (const key of BUDGET_KEYS) {
    const value = parsed?.[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`[perf] budget file ${file} must define a non-negative number for "${key}"`)
    }
    budgets[key] = value
  }
  return budgets
}

export function walkDist(dir) {
  if (!fs.existsSync(dir)) throw new Error(`[perf] Performance check requires a built dist directory: ${dir}`)
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walkDist(fullPath))
    else if (entry.isFile()) files.push(fullPath)
  }
  return files.sort()
}

function toRel(distDir, file) {
  return path.relative(distDir, file).split(path.sep).join('/')
}

function startsWithAny(value, prefixes) {
  return prefixes.some((prefix) => value.startsWith(prefix))
}

function parseAttributes(source) {
  const attrs = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match
  while ((match = re.exec(source))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? ''
  }
  return attrs
}

/**
 * Extract every local <script src>/<link href> reference from index.html.
 * Supports double quotes, single quotes and unquoted attribute values; external and
 * data: URLs are ignored. `isEntry` marks JS/CSS resources that belong to the initial shell.
 */
export function parseHtmlReferences(html) {
  const references = []
  const tagRe = /<(script|link)\b([^>]*)>/gi
  let tagMatch
  while ((tagMatch = tagRe.exec(String(html ?? '')))) {
    const tag = tagMatch[1].toLowerCase()
    const attrs = parseAttributes(tagMatch[2])
    const rawValue = tag === 'script' ? attrs.src : attrs.href
    if (!rawValue) continue
    const value = rawValue.trim()
    if (!value || value.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) continue
    const pathPart = value.split(/[?#]/, 1)[0]
    if (!pathPart) continue
    const rel = pathPart.replace(/^\.\//, '').replace(/^\/+/, '')
    if (!rel) continue
    const ext = path.extname(rel).toLowerCase()
    const relAttr = (attrs.rel || '').toLowerCase()
    const isEntry =
      tag === 'script' ||
      ext === '.js' ||
      ext === '.css' ||
      relAttr.split(/\s+/).some((token) => token === 'stylesheet' || token === 'modulepreload')
    references.push({ tag, rel, raw: value, isEntry })
  }
  return references
}

/** Validate and resolve an index.html reference inside distDir. */
export function resolveDistReference(distDir, rel) {
  const root = path.resolve(distDir)
  const abs = path.resolve(root, rel)
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`[perf] referenced html resource escapes dist: ${rel}`)
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`[perf] referenced html resource is missing in dist: ${rel}`)
  }
  return abs
}

/** Classify every built file into exactly one budget bucket; unknown paths go to `otherFiles`. */
export function classifyDistFiles(distDir, files) {
  const buckets = {
    appShellFiles: [],
    swFiles: [],
    dataFiles: [],
    mediaFiles: [],
    otherFiles: [],
  }
  for (const file of files) {
    const rel = toRel(distDir, file)
    if (DIST_FILE_GROUPS.serviceWorker.files.includes(rel)) buckets.swFiles.push(file)
    else if (startsWithAny(rel, DIST_FILE_GROUPS.media.prefixes)) buckets.mediaFiles.push(file)
    else if (
      startsWithAny(rel, DIST_FILE_GROUPS.data.prefixes) &&
      DIST_FILE_GROUPS.data.extensions.some((extension) => rel.endsWith(extension))
    ) {
      buckets.dataFiles.push(file)
    } else if (
      startsWithAny(rel, DIST_FILE_GROUPS.appShell.directoryPrefixes) ||
      DIST_FILE_GROUPS.appShell.rootFiles.includes(rel)
    ) {
      buckets.appShellFiles.push(file)
    } else buckets.otherFiles.push(file)
  }
  return buckets
}

function bytes(files) {
  return files.reduce((total, file) => total + fs.statSync(file).size, 0)
}

function gzipBytes(files) {
  return files.reduce((total, file) => total + zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length, 0)
}

function formatBytes(value) {
  return value >= MIB ? `${(value / MIB).toFixed(2)} MiB` : `${(value / KIB).toFixed(1)} KiB`
}

function assertWithinBudget(label, actual, budget) {
  if (actual > budget) {
    throw new Error(`[perf] ${label} exceeded budget: ${formatBytes(actual)} > ${formatBytes(budget)}`)
  }
}

/**
 * Verify that dist was built from the current package version and carries an injected
 * Service Worker build stamp. This prevents `perf:check` from silently measuring a stale dist.
 */
export function checkDistFreshness({ distDir, packageJsonPath, files = walkDist(distDir) } = {}) {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  const version = pkg?.version
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error(`[perf] package.json at ${packageJsonPath} is missing a version string`)
  }
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const quote = '[\'"`]'
  const versionLiteral = new RegExp(quote + escaped + quote)
  const embeddedIn = files
    .filter((file) => file.endsWith('.js'))
    .filter((file) => versionLiteral.test(fs.readFileSync(file, 'utf8')))
    .map((file) => toRel(distDir, file))
  if (embeddedIn.length === 0) {
    throw new Error(
      `[perf] dist is stale or unversioned: package.json version ${version} is not embedded in any dist JS bundle; rebuild with npm run build (or vite build) before perf:check`,
    )
  }
  const swPath = path.join(distDir, 'sw.js')
  if (!fs.existsSync(swPath)) throw new Error(`[perf] dist/sw.js is missing: ${swPath}`)
  const swContent = fs.readFileSync(swPath, 'utf8')
  if (/__BUILD_STAMP__|__DATA_STAMP__|__MEDIA_STAMP__/.test(swContent)) {
    throw new Error('[perf] dist/sw.js still contains build placeholders; rebuild with vite build')
  }
  const stampMatch =
    swContent.match(/\$\{CACHE_PREFIX\}([0-9a-f]{12})-([0-9a-f]{12})/) ||
    swContent.match(/learnloop-pwa-([0-9a-f]{12})-([0-9a-f]{12})/)
  if (!stampMatch) {
    throw new Error('[perf] dist/sw.js is missing an injected build/data stamp; rebuild with vite build')
  }
  return { version, embeddedIn, buildStamp: stampMatch[1], dataStamp: stampMatch[2] }
}

export function runPerformanceCheck({
  distDir = path.resolve(process.argv[2] ?? 'dist'),
  budgetFile = path.resolve(process.env.PERF_BUDGET_FILE ?? 'perf-budget.json'),
  packageJsonPath = path.resolve('package.json'),
  log = console.log,
} = {}) {
  const resolvedDist = path.resolve(distDir)
  const budgets = loadBudgets(budgetFile)
  const files = walkDist(resolvedDist)
  const indexPath = path.join(resolvedDist, 'index.html')
  if (!fs.existsSync(indexPath)) throw new Error('[perf] dist/index.html is missing')
  const indexHtml = fs.readFileSync(indexPath, 'utf8')
  const references = parseHtmlReferences(indexHtml)
  if (references.length === 0) throw new Error('[perf] no script/link resources were found in dist/index.html')
  for (const ref of references) resolveDistReference(resolvedDist, ref.rel)
  const entryAssets = Array.from(
    new Set(references.filter((ref) => ref.isEntry).map((ref) => resolveDistReference(resolvedDist, ref.rel))),
  )
  if (entryAssets.length === 0) {
    throw new Error('[perf] no initial JS/CSS entry assets were referenced by dist/index.html')
  }

  const freshness = checkDistFreshness({
    distDir: resolvedDist,
    packageJsonPath,
    files,
  })
  const { appShellFiles, swFiles, dataFiles, mediaFiles, otherFiles } = classifyDistFiles(resolvedDist, files)
  if (swFiles.length !== 1) {
    throw new Error(`[perf] expected exactly one dist/sw.js, found ${swFiles.length}`)
  }
  if (dataFiles.length === 0) throw new Error('[perf] no built JSON data packs were found in dist/data')
  if (mediaFiles.length === 0) throw new Error('[perf] no built offline media assets were found in dist/data/images')

  const initialGzip = gzipBytes([indexPath, ...entryAssets])
  const appShellGzip = gzipBytes(appShellFiles)
  const swGzip = gzipBytes(swFiles)
  const dataRaw = bytes(dataFiles)
  const mediaRaw = bytes(mediaFiles)
  const offlineFiles = Array.from(new Set([...dataFiles, ...mediaFiles, ...appShellFiles, ...swFiles]))
  const offlineRaw = bytes(offlineFiles)
  const otherRaw = bytes(otherFiles)
  const distRaw = bytes(files)

  const checks = [
    ['initial app shell gzip', initialGzip, budgets.initialGzipBytes],
    ['app shell + lazy assets gzip', appShellGzip, budgets.appShellGzipBytes],
    ['service worker gzip', swGzip, budgets.swGzipBytes],
    ['JSON data packs', dataRaw, budgets.dataRawBytes],
    ['offline media', mediaRaw, budgets.mediaRawBytes],
    ['offline cache payload', offlineRaw, budgets.offlineRawBytes],
    ['unclassified files raw', otherRaw, budgets.otherRawBytes],
    ['dist total raw', distRaw, budgets.distRawBytes],
  ]

  for (const [label, actual, budget] of checks) assertWithinBudget(label, actual, budget)

  if (log) {
    for (const [label, actual, budget] of checks) {
      log(`[perf] ${label}: ${formatBytes(actual)} / ${formatBytes(budget)}`)
    }
    log(
      `[perf] dist freshness: v${freshness.version} embedded in ${freshness.embeddedIn.join(', ')}; sw build stamp ${freshness.buildStamp}`,
    )
    if (otherFiles.length > 0) {
      log(
        `[perf] unclassified files (${otherFiles.length}): ${otherFiles.map((file) => toRel(resolvedDist, file)).join(', ')}`,
      )
    }
    log(`[perf] budgets loaded from ${path.relative(process.cwd(), budgetFile) || budgetFile}`)
    log(`[perf] ${files.length} built files checked successfully`)
  }
  return {
    budgets,
    freshness,
    metrics: { initialGzip, appShellGzip, swGzip, dataRaw, mediaRaw, offlineRaw, otherRaw, distRaw },
    otherFiles: otherFiles.map((file) => toRel(resolvedDist, file)),
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isMain) {
  try {
    runPerformanceCheck()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
