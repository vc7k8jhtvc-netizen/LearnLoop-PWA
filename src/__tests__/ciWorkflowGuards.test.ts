import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replace(/\r\n/g, '\n')

function extractJob(workflow: string, jobName: string): string {
  const lines = workflow.split('\n')
  const start = lines.findIndex((line) => line === `  ${jobName}:`)
  if (start < 0) throw new Error(`job ${jobName} not found`)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i]) || (/^\S/.test(lines[i]) && lines[i].trim() !== '')) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

const WORKFLOWS = [
  '.github/workflows/deploy.yml',
  '.github/workflows/auto-version.yml',
  '.github/workflows/legal-watch.yml',
] as const

describe('CI workflow and data script guards', () => {
  it('never cancels an in-flight auto-version run and delegates Pages deployment resolution to the tested script', () => {
    const autoVersion = read('.github/workflows/auto-version.yml')
    expect(autoVersion).toMatch(
      /concurrency:\s*\n\s*group: auto-version-main\s*\n(?:\s*#[^\n]*\n)*\s*cancel-in-progress: false/,
    )

    const deploy = read('.github/workflows/deploy.yml')
    expect(deploy).not.toContain('deployments: read')
    expect(deploy).toContain('node scripts/resolve-deploy.mjs --sha "$SHA" --changed "$CHANGED"')
    expect(deploy).toContain('release_changed: ${{ steps.release.outputs.release_changed }}')
    expect(deploy).toContain('Release artifact $ARTIFACT is unavailable')
    expect(deploy).toContain('expire after 7 days')
    expect(deploy).toContain('workflow_dispatch')
    const resolver = read('scripts/resolve-deploy.mjs')
    expect(resolver).not.toContain('/deployments')
    expect(resolver).toContain('release_changed=${decision.releaseChanged}')
  })

  it('runs every README baseline count assertion on README-only pushes', () => {
    const deploy = read('.github/workflows/deploy.yml')
    expect(deploy).toContain('npm test -- src/__tests__/data.test.ts -t "keeps README"')
    expect(deploy).not.toContain('-t "keeps README question bank baseline counts"')
  })

  it('requires --force before re-extracting lecture tables over manually reviewed data', () => {
    const script = read('scripts/reextract-lecture-tables.py')
    expect(script).toContain('parser.add_argument("--force"')
    expect(script).toContain('if not args.dry_run and not args.force:')
  })

  it('pins every workflow action to a 40-character commit SHA and disables persisted checkout credentials', () => {
    for (const file of WORKFLOWS) {
      const workflow = read(file)
      const uses = workflow
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('uses:'))
      expect(uses.length, file).toBeGreaterThan(0)
      for (const line of uses) {
        expect(line, `${file}: ${line}`).toMatch(/^uses:\s+\S+@[0-9a-f]{40}(?:\s+#.*)?$/)
      }
      const checkouts = workflow.split('\n').filter((line) => /uses:\s*actions\/checkout@/.test(line)).length
      const noPersist = (workflow.match(/persist-credentials: false/g) || []).length
      expect(checkouts, file).toBeGreaterThan(0)
      expect(noPersist, file).toBeGreaterThanOrEqual(checkouts)
    }
  })

  it('runs the full gate once before versioning and avoids repeating it for the verified release commit', () => {
    const autoVersion = read('.github/workflows/auto-version.yml')
    expect(autoVersion).toMatch(/^name:\s*Auto Version Bump\s*$/m)
    expect(autoVersion).toMatch(/^permissions:\n {2}contents: read$/m)
    expect(autoVersion.match(/contents: write/g)).toHaveLength(1)

    const verify = extractJob(autoVersion, 'verify')
    const bump = extractJob(autoVersion, 'bump-version')
    expect(verify).toMatch(/permissions:\n {6}contents: read/)
    expect(verify).not.toContain('contents: write')
    expect(bump).toMatch(/permissions:\n {6}contents: write/)
    expect(verify).toContain('outputs:\n      sha: ${{ steps.candidate.outputs.sha }}')
    expect(verify).toContain('Record verified commit')
    expect(bump).toContain('needs: [verify]')
    expect(bump).toContain('VERIFIED_SHA: ${{ needs.verify.outputs.sha }}')
    expect(bump).toContain('git diff --quiet "$VERIFIED_SHA" "$BASE" -- .')
    expect(verify).toContain('npm ci --ignore-scripts')
    expect(bump).not.toContain('npm ci')
    expect(verify).toContain('npm audit --audit-level=moderate')
    expect(verify).toContain('npm run lint')
    expect(verify).toContain('npm run format:check')
    expect(verify).toContain('npm run scripts:check')
    expect(verify).toContain('npm run version:check')
    expect(verify).toContain('npm run test:coverage')
    expect(verify).toContain('npm run build')

    const bumpIndex = autoVersion.indexOf('  bump-version:')
    for (const gate of ['npm run format:check', 'npm run scripts:check', 'npm run test:coverage', 'npm run build']) {
      const gateIndex = autoVersion.indexOf(`run: ${gate}`)
      expect(gateIndex, gate).toBeGreaterThan(-1)
      expect(gateIndex, gate).toBeLessThan(bumpIndex)
    }

    const deploy = read('.github/workflows/deploy.yml')
    expect(deploy).toMatch(/^permissions:\n {2}contents: read$/m)
    expect(deploy).not.toContain('contents: write')
    expect(deploy.match(/pages: write/g)).toHaveLength(1)
    expect(deploy.match(/id-token: write/g)).toHaveLength(1)

    const build = extractJob(deploy, 'build')
    expect(build).toContain('Verify version-only release commit')
    expect(build).toContain("github.event_name == 'workflow_run' && needs.resolve.outputs.release_changed == 'true'")
    expect(build).toContain('git show -s --format=%P HEAD')
    expect(build).toContain('git diff-tree --no-commit-id --name-only -r HEAD')
    expect(build).toContain('docs/DEV_LOG.md package-lock.json package.json')
    expect(build).toContain('^chore\\(release\\):\\ v[0-9]+\\.[0-9]+\\.[0-9]+$')
    for (const [name, command] of [
      ['Audit dependencies', 'npm audit --audit-level=moderate'],
      ['Lint', 'npm run lint'],
      ['Check formatting', 'npm run format:check'],
      ['Syntax check Python data scripts', 'npm run scripts:check'],
      ['Run unit tests with coverage thresholds', 'npm run test:coverage'],
    ]) {
      expect(build, name).toContain(
        `- name: ${name}\n        if: github.event_name != 'workflow_run'\n        run: ${command}`,
      )
    }
    expect(build).toMatch(
      /- name: Check version consistency\n\s+run: npm run version:check\n\n\s+- name: Run unit tests[\s\S]*?- name: Build PWA\n\s+run: npm run build/,
    )
    expect(build).toContain("github.event_name == 'pull_request'")
    expect(build).toContain("github.event_name == 'workflow_dispatch'")

    const resolve = extractJob(deploy, 'resolve')
    expect(resolve).toContain('contents: read')
    expect(resolve).toContain('actions: read')
    expect(resolve).not.toContain('deployments: read')
    expect(resolve).not.toMatch(/:\s*write/)
    expect(extractJob(deploy, 'build')).not.toMatch(/:\s*write/)
  })

  it('installs npm dependencies without lifecycle scripts across every workflow', () => {
    for (const file of WORKFLOWS) {
      const lines = read(file).split('\n')
      const installLines = lines.filter((line) => /\bnpm (?:ci|install)\b/.test(line))
      for (const line of installLines) {
        expect(line, `${file}: ${line.trim()}`).toMatch(/npm ci --ignore-scripts/)
      }
    }
    expect(read('.github/workflows/deploy.yml')).toContain('npm ci --ignore-scripts')
    expect(read('.github/workflows/auto-version.yml')).toContain('npm ci --ignore-scripts')
  })

  it('keeps workflow_run workflow names, job timeouts and the artifact-expiry fallback documented', () => {
    const autoVersion = read('.github/workflows/auto-version.yml')
    const deploy = read('.github/workflows/deploy.yml')
    const workflowName = autoVersion.match(/^name:\s*(.+)$/m)?.[1]?.trim()
    expect(workflowName).toBe('Auto Version Bump')
    expect(deploy).toMatch(/workflow_run:[\s\S]*?workflows:\s*\n\s*- Auto Version Bump/)
    expect(deploy).toContain('run Deploy workflow_dispatch')
    expect(deploy).toContain('re-run the Auto Version Bump workflow via workflow_dispatch')

    for (const job of ['verify', 'bump-version']) {
      expect(extractJob(autoVersion, job), job).toMatch(/timeout-minutes:\s*\d+/)
    }
    for (const job of ['check-readme', 'resolve', 'build', 'e2e', 'deploy']) {
      expect(extractJob(deploy, job), job).toMatch(/timeout-minutes:\s*\d+/)
    }
    expect(extractJob(read('.github/workflows/legal-watch.yml'), 'legal-watch')).toMatch(/timeout-minutes:\s*\d+/)
  })

  it('keeps Playwright fail-fast and the WebKit grep gate without hard-coded test counts', () => {
    const playwrightConfig = read('playwright.config.ts')
    expect(playwrightConfig).toContain('forbidOnly: !!process.env.CI')
    expect(playwrightConfig).toContain('grep: /@webkit/')
  })
})
