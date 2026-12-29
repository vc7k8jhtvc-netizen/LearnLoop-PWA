import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const MIB = 1024 * 1024
const KIB = 1024
const DIST_DIR = path.resolve(process.argv[2] ?? 'dist')
const BUDGET_FILE = path.resolve(process.env.PERF_BUDGET_FILE ?? 'perf-budget.json')
const BUDGET_KEYS = [
  'initialGzipBytes',
  'appShellGzipBytes',
  'dataRawBytes',
  'mediaRawBytes',
  'offlineRawBytes',
  'distRawBytes',
]

// Budgets intentionally keep modest headroom over the current release so a
// content or dependency regression is visible before it becomes a device issue.
// Override the file for experiments/CI with PERF_BUDGET_FILE.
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

const BUDGETS = Object.freeze(loadBudgets(BUDGET_FILE))

function walk(dir) {
  if (!fs.existsSync(dir)) throw new Error(`Performance check requires a built dist directory: ${dir}`)
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(fullPath))
    else if (entry.isFile()) files.push(fullPath)
  }
  return files
}

function relative(file) {
  return path.relative(DIST_DIR, file).split(path.sep).join('/')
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

const files = walk(DIST_DIR)
const indexPath = path.join(DIST_DIR, 'index.html')
if (!fs.existsSync(indexPath)) throw new Error('[perf] dist/index.html is missing')
const indexHtml = fs.readFileSync(indexPath, 'utf8')
const entryAssets = Array.from(
  new Set(
    Array.from(indexHtml.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g))
      .map((match) => match[1])
      .filter((ref) => !/^https?:\/\//i.test(ref))
      .map((ref) => path.resolve(DIST_DIR, ref.replace(/^\.\//, ''))),
  ),
)
for (const assetPath of entryAssets) {
  if (!fs.existsSync(assetPath) || !fs.statSync(assetPath).isFile()) {
    throw new Error(`[perf] referenced entry asset is missing in dist: ${relative(assetPath)}`)
  }
}
const dataFiles = files.filter((file) => relative(file).startsWith('data/') && /\.json$/.test(relative(file)))
const mediaFiles = files.filter((file) => relative(file).startsWith('data/images/'))
const appShellFiles = files.filter((file) => {
  const rel = relative(file)
  return (
    rel.startsWith('assets/') ||
    /^icons\//.test(rel) ||
    ['index.html', 'frame-blocker.css', 'manifest.webmanifest', 'theme-init.js', 'sw-cache.js'].includes(rel)
  )
})

if (entryAssets.length === 0) throw new Error('[perf] no entry JS/CSS assets were found in dist/assets')
if (dataFiles.length === 0) throw new Error('[perf] no built JSON data packs were found in dist/data')
if (mediaFiles.length === 0) throw new Error('[perf] no built offline media assets were found in dist/data/images')

const initialGzip = gzipBytes([indexPath, ...entryAssets])
const appShellGzip = gzipBytes(appShellFiles)
const dataRaw = bytes(dataFiles)
const mediaRaw = bytes(mediaFiles)
const offlineFiles = Array.from(new Set([...dataFiles, ...mediaFiles, ...appShellFiles]))
const offlineRaw = bytes(offlineFiles)
const distRaw = bytes(files)

const checks = [
  ['initial app shell gzip', initialGzip, BUDGETS.initialGzipBytes],
  ['app shell + lazy assets gzip', appShellGzip, BUDGETS.appShellGzipBytes],
  ['JSON data packs', dataRaw, BUDGETS.dataRawBytes],
  ['offline media', mediaRaw, BUDGETS.mediaRawBytes],
  ['offline cache payload', offlineRaw, BUDGETS.offlineRawBytes],
  ['dist total raw', distRaw, BUDGETS.distRawBytes],
]

for (const [label, actual, budget] of checks) assertWithinBudget(label, actual, budget)

for (const [label, actual, budget] of checks) {
  console.log(`[perf] ${label}: ${formatBytes(actual)} / ${formatBytes(budget)}`)
}
console.log(`[perf] budgets loaded from ${path.relative(process.cwd(), BUDGET_FILE) || BUDGET_FILE}`)
console.log(`[perf] ${files.length} built files checked successfully`)
