import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bumpSemver,
  checkVersionConsistency,
  classifyCommits,
  parseSemver,
  readGitCommitsSinceLastRelease,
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
    expect(classifyCommits(['docs: tweak\n\n[ci skip]'])).toBe('none')
    expect(classifyCommits(['docs: tweak\n\n[skip ci]'])).toBe('none')
    expect(classifyCommits(['fix(sw): avoid duplicate precache'])).toBe('patch')
    expect(classifyCommits(['fix: small bug', 'feat(lecture): hide empty cloze toggle'])).toBe('minor')
    expect(classifyCommits(['feat!: redesign storage schema', 'fix: minor'])).toBe('major')
    expect(classifyCommits(['refactor: clean up\n\nBREAKING CHANGE: drop v1 format'])).toBe('major')
  })

  it('classifies commits since the previous version commit without creating or requiring tags', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-history-'))
    try {
      execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.name', 'LearnLoop Test'], { cwd: tmpDir, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 'learnloop-test@example.com'], { cwd: tmpDir, stdio: 'ignore' })
      const commit = (message: string, content: string) => {
        fs.writeFileSync(path.join(tmpDir, 'history.txt'), content)
        execFileSync('git', ['add', 'history.txt'], { cwd: tmpDir, stdio: 'ignore' })
        execFileSync('git', ['commit', '-m', message], { cwd: tmpDir, stdio: 'ignore' })
      }
      commit('fix: old change', 'old')
      commit('chore(release): v1.4.0 [skip ci]', 'release')
      commit('fix: recent fix', 'fix')
      commit('feat: recent feature', 'feature')

      const messages = readGitCommitsSinceLastRelease(tmpDir)
      expect(messages).toEqual(['feat: recent feature', 'fix: recent fix'])
      expect(classifyCommits(messages)).toBe('minor')
      expect(execFileSync('git', ['tag', '--list'], { cwd: tmpDir, encoding: 'utf-8' })).toBe('')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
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
      const logPath = path.join(tmpDir, 'docs', 'DEV_LOG.md')
      const log = fs.readFileSync(logPath, 'utf-8')
      expect(log).toContain('| 应用版本 | ' + tick + 'v1.4.1' + tick + ' |')
      expect(log).not.toMatch(/自动版本升级至/)
      fs.writeFileSync(logPath, log.replace('v1.4.1', 'v1.4.0'), 'utf-8')
      expect(() => checkVersionConsistency(tmpDir)).toThrow(/DEV_LOG\.md/)
      fs.writeFileSync(logPath, log.replace('## 迭代记录', '## 已归档'), 'utf-8')
      expect(() => syncVersionFiles('1.4.2', { rootDir: tmpDir })).toThrow(/迭代记录/)
      expect(checkVersionConsistency(tmpDir)).toBe('1.4.1')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
