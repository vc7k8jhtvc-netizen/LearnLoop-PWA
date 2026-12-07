import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { escapeAttrValue, filterSectionBlocksForSearch, resolveExampleExpanded } from '../components/LectureDrawer'
import { MAX_SYNC_CHAIN_DEPTH } from '../features/cloudSync/controller'
import { validateLecturePack } from '../lib/lecturePackLoader'
import { MAX_ENCRYPTED_ENVELOPE_B64_CHARS, decryptProgress } from '../lib/crypto'
import { isMissingSha422Conflict } from '../lib/githubSync'
import { createEmptyProgress } from '../lib/merge'
import { formatSingleQuestionBlock } from '../lib/prompt'
import {
  acknowledgeProgressRevision,
  flushProgressMirrorSync,
  normalizeStrictSyncPath,
  resetStorageStateForTests,
} from '../lib/storage'
import type { KnowledgePoint, LectureSection, Question } from '../types'

const ROOT_DIR = path.resolve(__dirname, '../..')

describe('2026-12-02 deep audit regression tests', () => {
  it('allows collapsing auto-expanded lecture examples via explicit user override', () => {
    const base = {
      key: 's1-0',
      expandAll: true,
      isLinkedMatch: true,
      isSearchMatch: true,
    }
    expect(resolveExampleExpanded({ ...base, overrides: {} })).toBe(true)
    expect(resolveExampleExpanded({ ...base, overrides: { 's1-0': false } })).toBe(false)
    expect(
      resolveExampleExpanded({
        key: 's1-1',
        overrides: { 's1-1': true },
        expandAll: false,
        isLinkedMatch: false,
        isSearchMatch: false,
      }),
    ).toBe(true)
  })

  it('prunes orphan subheadings and counts section title hits in lecture search', () => {
    const section: LectureSection = {
      id: 's1',
      title: '一、消防给水系统分类',
      pageStart: 10,
      pageEnd: 12,
      blocks: [
        { kind: 'heading', page: 10, text: '（一）高压系统' },
        { kind: 'text', page: 10, text: '常年保持灭火所需水压。' },
        { kind: 'heading', page: 11, text: '（二）临时高压系统' },
        { kind: 'text', page: 11, text: '平时由稳压泵维持管网压力。' },
      ],
    }

    const bodySearch = filterSectionBlocksForSearch(section, ['稳压泵'])
    expect(bodySearch.hitCount).toBe(1)
    expect(bodySearch.visibleBlocks.map((b) => b.blk.text)).toEqual([
      '（二）临时高压系统',
      '平时由稳压泵维持管网压力。',
    ])

    const titleSearch = filterSectionBlocksForSearch(section, ['给水系统分类'])
    expect(titleSearch.sectionTitleHit).toBe(true)
    expect(titleSearch.hitCount).toBe(1)
    expect(titleSearch.visibleBlocks.length).toBe(4)
  })

  it('escapes special characters in lecture section selectors safely', () => {
    expect(escapeAttrValue('s1"quote\\slash')).not.toBe('s1"quote\\slash')
  })

  it('pins every GitHub Actions uses: entry across all workflow files to a 40-char commit SHA', () => {
    const wfDir = path.join(ROOT_DIR, '.github/workflows')
    const files = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f))
    expect(files.length).toBeGreaterThanOrEqual(2)
    let totalUses = 0
    for (const file of files) {
      const yml = fs.readFileSync(path.join(wfDir, file), 'utf-8')
      const usesLines = yml
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^(?:-\s+)?uses:\s*/.test(l))
      totalUses += usesLines.length
      for (const line of usesLines) {
        expect(line, `${file}: ${line}`).toMatch(
          /^(?:-\s+)?uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}(\s+#.*)?$/,
        )
      }
    }
    expect(totalUses).toBeGreaterThanOrEqual(8)
  })

  it('enforces strict schema validation in validateLecturePack', () => {
    const validBase = {
      schemaVersion: 1,
      subjectCode: 'fire_technical',
      sourceTitle: '2026精讲班',
      lectures: [
        {
          kpId: 101,
          code: 'L1',
          lessonNo: 1,
          title: '建筑分类',
          chapter: '第一篇',
          pageStart: 5,
          pageEnd: 10,
          outline: ['要点1'],
          sections: [
            {
              id: 's1',
              title: '一、分类',
              pageStart: 5,
              pageEnd: 10,
              blocks: [{ kind: 'text', page: 5, text: '内容', linkedQuestionId: 900001 }],
            },
          ],
        },
      ],
    }
    expect(() => validateLecturePack(validBase, 'fire_technical')).not.toThrow()

    const badPageRange = structuredClone(validBase)
    badPageRange.lectures[0].pageStart = 12
    expect(() => validateLecturePack(badPageRange, 'fire_technical')).toThrow()

    const badLinkedId = structuredClone(validBase)
    ;(badLinkedId.lectures[0].sections[0].blocks[0] as { linkedQuestionId: unknown }).linkedQuestionId = -1
    expect(() => validateLecturePack(badLinkedId, 'fire_technical')).toThrow()
  })

  it('annotates image-only explanations in exported AI review prompts', () => {
    const q: Question = {
      id: 902658,
      canonicalId: 902658,
      sourceKey: 'fire-technical|2021|Q3',
      year: '2021',
      questionNo: 3,
      sourceLabel: '2021年真题 第3题',
      type: 'single_choice',
      stem: '测试题干',
      options: [{ id: 'A', text: '选项A' }],
      correctOptionIds: ['A'],
      explanation: '详见下方原卷解析图示/对照表。',
      explanationImagePaths: ['data/images/fire_technical/2021_q3_exp1.jpg'],
      kpIds: [1],
    }
    const kpMap = new Map<number, KnowledgePoint>()
    const md = formatSingleQuestionBlock(
      {
        index: 0,
        question: q,
        selected: ['A'],
        outcome: 'correct',
        earnedScore: 1,
        maxScore: 1,
        note: '',
      },
      kpMap,
    )
    expect(md).toContain('附带 1 张解析图示/对照表')
  })

  it('exports a bounded MAX_SYNC_CHAIN_DEPTH safeguard for cloud sync chaining', () => {
    expect(MAX_SYNC_CHAIN_DEPTH).toBeGreaterThanOrEqual(2)
    expect(MAX_SYNC_CHAIN_DEPTH).toBeLessThanOrEqual(10)
  })

  it('version-stamps media cache and supports media precaching in sw.js', () => {
    const sw = fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf-8')
    expect(sw).toContain('learnloop-pwa-media-__MEDIA_STAMP__')
    expect(sw).toContain('/*__MEDIA_ASSETS__*/ []')
    expect(sw).toContain("type === 'PRECACHE_MEDIA'")
  })

  it('strictly rejects traversal, dot, empty-segment, and backslash sync paths', () => {
    expect(normalizeStrictSyncPath('progress.json')).toBe('progress.json')
    expect(normalizeStrictSyncPath('/sync/user/progress.json/')).toBe('sync/user/progress.json')
    expect(normalizeStrictSyncPath('../secret.json')).toBeNull()
    expect(normalizeStrictSyncPath('a/./b.json')).toBeNull()
    expect(normalizeStrictSyncPath('a//b.json')).toBeNull()
    expect(normalizeStrictSyncPath('a\\b.json')).toBeNull()
  })

  it('narrows 422 retry classification to missing-SHA or concurrent-create conflicts only', () => {
    expect(isMissingSha422Conflict("Invalid request. sha wasn't supplied.")).toBe(true)
    expect(isMissingSha422Conflict('file already exists')).toBe(true)
    expect(isMissingSha422Conflict('{"message":"path contains invalid characters"}')).toBe(false)
    expect(isMissingSha422Conflict('')).toBe(false)
  })

  it('rejects oversized gzipped encrypted envelopes before Base64 decoding or PBKDF2', async () => {
    const huge = {
      format: 'learnloop-encrypted-progress' as const,
      version: 2 as const,
      updatedAt: 1700000000000,
      kdf: 'PBKDF2-SHA256' as const,
      iterations: 600000,
      cipher: 'AES-256-GCM' as const,
      compression: 'gzip' as const,
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      iv: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'A'.repeat(MAX_ENCRYPTED_ENVELOPE_B64_CHARS + 16),
    }
    await expect(decryptProgress(huge, 'ValidPassphrase123!')).rejects.toThrow(/超出安全限制/)
  })

  it('flushes progress mirror synchronously to localStorage for pagehide durability and preserves unseen external revisions', () => {
    resetStorageStateForTests()
    const store = new Map<string, string>()
    const original = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v)
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
      },
    })
    try {
      acknowledgeProgressRevision(1)
      const external = createEmptyProgress()
      external.questionNotes['903662'] = {
        canonicalId: 903662,
        text: '来自另一标签页的笔记',
        updatedAt: 2000,
      }
      store.set('learnloop:progress-v1', JSON.stringify({ __v: 1, revision: 5, savedAt: 2000, data: external }))

      const local = createEmptyProgress()
      local.questionNotes['903663'] = {
        canonicalId: 903663,
        text: '当前标签页笔记',
        updatedAt: 3000,
      }
      const ok = flushProgressMirrorSync(local)
      expect(ok).toBe(true)
      const saved = store.get('learnloop:progress-v1') ?? ''
      expect(saved).toContain('来自另一标签页的笔记')
      expect(saved).toContain('当前标签页笔记')
    } finally {
      resetStorageStateForTests()
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: original,
      })
    }
  })
})
