import { spawnSync } from 'node:child_process'
import path from 'node:path'

const scripts = [
  'scripts/extract-fire-case.py',
  'scripts/extract-fire-case-lectures.py',
  'scripts/extract-other-safety-lectures.py',
  'scripts/reextract-lecture-tables.py',
]
const checker =
  "import pathlib,sys; [compile(pathlib.Path(p).read_text(encoding='utf-8'), p, 'exec') for p in sys.argv[1:]]"
const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']
let lastError = ''
let unavailable = true

for (const executable of candidates) {
  const args = executable === 'py' ? ['-3', '-c', checker, ...scripts] : ['-c', checker, ...scripts]
  const result = spawnSync(executable, args, {
    cwd: path.resolve(import.meta.dirname, '..'),
    encoding: 'utf-8',
  })
  if (result.error?.code === 'ENOENT' || result.status === 9009) {
    continue
  }
  unavailable = false
  if (!result.error && result.status === 0) {
    console.log(`Python data scripts syntax check passed (${scripts.length} files, ${executable})`)
    process.exit(0)
  }
  lastError = result.error?.message || result.stderr?.trim() || `exit ${result.status}`
  break
}

if (unavailable && !process.env.CI) {
  console.warn('Python is unavailable locally; skipped Python data script syntax check')
  process.exit(0)
}

console.error(`Python data scripts syntax check failed: ${lastError}`)
process.exit(1)
