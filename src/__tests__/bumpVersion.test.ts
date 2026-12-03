import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bumpSemver,
  checkVersionConsistency,
  classifyCommits,
  parseSemver,
  syncVersionFiles,
} from '../../scripts/bump-version.mjs'

describe('automatic version bumping script', () => {
  it('parses and bumps semantic versions accurately', () => {
    expect(parseSemver('1.4.0')).toEqual({ major: 1, minor: 4, patch: 0 })
    expect(bumpSemver('1.4.0', 'patch')).toBe('1.4.1')
    expect(bumpSemver('1.4.0', 'minor')).toBe('1.5.0')
    expect(bumpSemver('1.4.0', 'major')).toBe('2.0.0')
    expect(bumpSemver('1.4.0', 'none')).toBe('1.4.0')
    expect(() => parseSemver('1.4')).toThrow(/Invalid semantic version/)
  })

  it('classifies Conventional Commits and ignores release commits', () => {
    expect(classifyCommits(['chore(release): v1.4.1 [skip ci]'])).toBe('none')
    expect(classifyCommits(['fix(sw): avoid duplicate precache'])).toBe('patch')
    expect(classifyCommits(['fix: small bug', 'feat(lecture): hide empty cloze toggle'])).toBe('minor')
    expect(classifyCommits(['feat!: redesign storage schema', 'fix: minor'])).toBe('major')
    expect(classifyCommits(['refactor: clean up\n\nBREAKING CHANGE: drop v1 format'])).toBe('major')
  })

  it('synchronizes package.json and package-lock.json and validates consistency', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-ver-'))
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.4.0' }, null, 2))
      fs.writeFileSync(
        path.join(tmpDir, 'package-lock.json'),
        JSON.stringify(
          { name: 'demo', version: '1.4.0', packages: { '': { name: 'demo', version: '1.4.0' } } },
          null,
          2,
        ),
      )
      fs.mkdirSync(path.join(tmpDir, 'docs'))
      const tick = String.fromCharCode(96)
      fs.writeFileSync(
        path.join(tmpDir, 'docs', 'DEV_LOG.md'),
        [
          '# Demo log',
          '',
          '| 应用版本 | ' + tick + 'v1.4.0' + tick + ' |',
          '',
          '## 迭代记录',
          '',
          '### Older entry',
          '',
        ].join('\n'),
      )

      expect(checkVersionConsistency(tmpDir)).toBe('1.4.0')
      const res = syncVersionFiles('1.4.1', { rootDir: tmpDir })
      expect(res).toEqual({ prevVersion: '1.4.0', nextVersion: '1.4.1', lockUpdated: true })
      expect(checkVersionConsistency(tmpDir)).toBe('1.4.1')
      const log = fs.readFileSync(path.join(tmpDir, 'docs', 'DEV_LOG.md'), 'utf-8')
      expect(log).toContain('| 应用版本 | ' + tick + 'v1.4.1' + tick + ' |')
      expect(log).toMatch(/自动版本升级至 v1[.]4[.]1/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
