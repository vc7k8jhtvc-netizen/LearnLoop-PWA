import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/

/**
 * Parses a strict MAJOR.MINOR.PATCH version string.
 */
export function parseSemver(version) {
  const match = SEMVER_RE.exec(String(version ?? '').trim())
  if (!match) {
    throw new Error(`Invalid semantic version: ${String(version)}`)
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

/**
 * Increments a semantic version by the requested bump level.
 */
export function bumpSemver(version, level) {
  const parsed = parseSemver(version)
  if (level === 'major') return `${parsed.major + 1}.0.0`
  if (level === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`
  if (level === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`
}

/**
 * Classifies Conventional Commit messages into the highest required semver bump:
 * - `BREAKING CHANGE` or `type(scope)!:` -> major
 * - `feat:` / `feat(scope):` -> minor
 * - any non-release commit (`fix:`, `perf:`, `refactor:`, etc.) -> patch
 * - only release / empty commits -> none
 */
export function classifyCommits(messages) {
  let bump = 'none'
  for (const raw of messages) {
    const msg = String(raw ?? '').trim()
    if (!msg) continue
    const firstLine = msg.split(/\r?\n/)[0] ?? ''
    if (/^chore\(release\):/i.test(firstLine) || /\[skip ci\]/i.test(firstLine)) {
      continue
    }
    if (/^[a-z]+(?:\([^)]+\))?!:/i.test(firstLine) || /^BREAKING[\s-]CHANGE:/im.test(msg)) {
      return 'major'
    }
    if (/^feat(?:\([^)]+\))?:/i.test(firstLine)) {
      bump = 'minor'
    } else if (bump === 'none') {
      bump = 'patch'
    }
  }
  return bump
}

function readGitCommitsSinceLastTag(rootDir) {
  try {
    let range = 'HEAD'
    try {
      const lastTag = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*'], {
        cwd: rootDir,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (lastTag) range = `${lastTag}..HEAD`
    } catch {
      // No prior v* tag; inspect latest commit only so initial bootstrap is safe
      range = '-n1'
    }
    const args = range === '-n1' ? ['log', '-n', '1', '--format=%B%x1e'] : ['log', range, '--format=%B%x1e']
    const raw = execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return raw
      .split('\x1e')
      .map((item) => item.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

function formatBeijingTimestamp(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  )
  return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute
}

function updateDevLogVersion(rootDir, prevVersion, nextVersion) {
  const logPath = path.join(rootDir, 'docs', 'DEV_LOG.md')
  if (!fs.existsSync(logPath)) return

  let content = fs.readFileSync(logPath, 'utf-8')
  const tick = String.fromCharCode(96)
  const previousLabel = tick + 'v' + prevVersion + tick
  const versionIndex = content.indexOf(previousLabel)
  if (versionIndex < 0) {
    throw new Error('DEV_LOG.md does not contain the current baseline version ' + previousLabel)
  }
  content =
    content.slice(0, versionIndex) +
    tick +
    'v' +
    nextVersion +
    tick +
    content.slice(versionIndex + previousLabel.length)

  const marker = '## 迭代记录\n\n'
  if (!content.includes(marker)) {
    throw new Error('DEV_LOG.md is missing the 迭代记录 section')
  }
  const entry = [
    '### ' + formatBeijingTimestamp() + '（UTC+8） · 自动版本升级至 v' + nextVersion,
    '',
    '- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v' + nextVersion + '。',
    '- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；推送后自动版本工作流创建对应版本标签。',
    '',
  ].join('\n')
  content = content.replace(marker, marker + entry)
  fs.writeFileSync(logPath, content, 'utf-8')
}

export function syncVersionFiles(nextVersion, opts = {}) {
  const rootDir = opts.rootDir ?? ROOT_DIR
  const dryRun = Boolean(opts.dryRun)
  parseSemver(nextVersion)

  const pkgPath = path.join(rootDir, 'package.json')
  const lockPath = path.join(rootDir, 'package-lock.json')

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
  const prevVersion = pkg.version
  pkg.version = nextVersion

  let lockUpdated = false
  let lock = null
  if (fs.existsSync(lockPath)) {
    lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8'))
    lock.version = nextVersion
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = nextVersion
    }
    lockUpdated = true
  }

  if (!dryRun) {
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8')
    if (lockUpdated && lock) {
      fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf-8')
    }
    checkVersionConsistency(rootDir)
    updateDevLogVersion(rootDir, prevVersion, nextVersion)
  }

  return { prevVersion, nextVersion, lockUpdated }
}

export function checkVersionConsistency(rootDir = ROOT_DIR) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'))
  parseSemver(pkg.version)
  const lockPath = path.join(rootDir, 'package-lock.json')
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8'))
    if (lock.version !== pkg.version || (lock.packages?.[''] && lock.packages[''].version !== pkg.version)) {
      throw new Error(`Version mismatch: package.json=${pkg.version}, package-lock.json=${lock.version ?? 'missing'}`)
    }
  }
  return pkg.version
}

function runCli(argv) {
  const dryRun = argv.includes('--dry-run')
  const jsonOut = argv.includes('--json')

  if (argv.includes('--check')) {
    const ver = checkVersionConsistency(ROOT_DIR)
    console.log(jsonOut ? JSON.stringify({ version: ver, ok: true }) : `Version check passed: v${ver}`)
    return
  }

  const currentVersion = checkVersionConsistency(ROOT_DIR)
  let level = 'none'
  let nextVersion = currentVersion

  const setIdx = argv.indexOf('--set')
  if (setIdx !== -1 && argv[setIdx + 1]) {
    nextVersion = argv[setIdx + 1]
    parseSemver(nextVersion)
    level = 'set'
  } else if (argv.includes('--major')) {
    level = 'major'
    nextVersion = bumpSemver(currentVersion, 'major')
  } else if (argv.includes('--minor')) {
    level = 'minor'
    nextVersion = bumpSemver(currentVersion, 'minor')
  } else if (argv.includes('--patch')) {
    level = 'patch'
    nextVersion = bumpSemver(currentVersion, 'patch')
  } else {
    // Default / --auto: infer from Conventional Commits since last v* tag
    const commits = readGitCommitsSinceLastTag(ROOT_DIR)
    level = classifyCommits(commits)
    nextVersion = bumpSemver(currentVersion, level)
  }

  if (nextVersion === currentVersion) {
    console.log(
      jsonOut
        ? JSON.stringify({ changed: false, level, prevVersion: currentVersion, nextVersion })
        : `No version bump needed (current: v${currentVersion})`,
    )
    return
  }

  const res = syncVersionFiles(nextVersion, { rootDir: ROOT_DIR, dryRun })
  if (jsonOut) {
    console.log(JSON.stringify({ changed: true, dryRun, level, ...res }))
  } else {
    console.log(`${dryRun ? '[dry-run] ' : ''}Version bumped (${level}): v${res.prevVersion} -> v${res.nextVersion}`)
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isMain) {
  runCli(process.argv.slice(2))
}
