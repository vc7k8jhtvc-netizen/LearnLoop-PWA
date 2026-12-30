import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replace(/\r\n/g, '\n')

describe('CI workflow and data script guards (issue #42 P3-21 ~ P3-23)', () => {
  it('never cancels an in-flight auto-version run and compares with the last successful Pages deployment', () => {
    const autoVersion = read('.github/workflows/auto-version.yml')
    expect(autoVersion).toMatch(
      /concurrency:\s*\n\s*group: auto-version-main\s*\n(?:\s*#[^\n]*\n)*\s*cancel-in-progress: false/,
    )

    const deploy = read('.github/workflows/deploy.yml')
    expect(deploy).toContain('deployments: read')
    expect(deploy).toContain('deployments/$DEPLOY_ID/statuses')
    expect(deploy).toContain('LAST_DEPLOY_SHA')
    expect(deploy).toContain('[ "$LAST_DEPLOY_SHA" = "$SHA" ]')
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
})
