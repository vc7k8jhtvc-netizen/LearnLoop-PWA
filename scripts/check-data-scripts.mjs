import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPTS_DIR = path.join(ROOT, 'scripts')

function discoverScripts(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      discoverScripts(fullPath, predicate, out)
    } else if (entry.isFile() && predicate(fullPath)) {
      out.push(path.relative(ROOT, fullPath).split(path.sep).join('/'))
    }
  }
  return out
}

const pythonScripts = discoverScripts(SCRIPTS_DIR, (file) => file.endsWith('.py')).sort()
const nodeScripts = discoverScripts(SCRIPTS_DIR, (file) => file.endsWith('.mjs')).sort()

function checkNodeScripts() {
  for (const script of nodeScripts) {
    const result = spawnSync(process.execPath, ['--check', script], {
      cwd: ROOT,
      encoding: 'utf-8',
    })
    if (result.error || result.status !== 0) {
      const detail = result.error?.message || result.stderr?.trim() || `exit ${result.status}`
      throw new Error(`Node script syntax check failed for ${script}: ${detail}`)
    }
  }
}

function checkPythonScripts() {
  const checker =
    "import pathlib,sys; [compile(pathlib.Path(p).read_text(encoding='utf-8'), p, 'exec') for p in sys.argv[1:]]"
  const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']
  let lastError = ''
  let unavailable = true

  for (const executable of candidates) {
    const args = executable === 'py' ? ['-3', '-c', checker, ...pythonScripts] : ['-c', checker, ...pythonScripts]
    const result = spawnSync(executable, args, {
      cwd: ROOT,
      encoding: 'utf-8',
    })
    if (result.error?.code === 'ENOENT' || result.status === 9009) {
      continue
    }
    unavailable = false
    if (!result.error && result.status === 0) {
      return { skipped: false, executable }
    }
    lastError = result.error?.message || result.stderr?.trim() || `exit ${result.status}`
    break
  }

  if (unavailable && !process.env.CI) {
    return { skipped: true }
  }
  throw new Error(`Python data scripts syntax check failed: ${lastError}`)
}

try {
  checkNodeScripts()
  const pythonResult = checkPythonScripts()
  if (pythonResult.skipped) {
    console.warn(
      `Python is unavailable locally; skipped Python data script syntax check (${pythonScripts.length} files)`,
    )
  } else {
    console.log(`Python data scripts syntax check passed (${pythonScripts.length} files, ${pythonResult.executable})`)
  }
  console.log(`Node data scripts syntax check passed (${nodeScripts.length} files)`)
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
