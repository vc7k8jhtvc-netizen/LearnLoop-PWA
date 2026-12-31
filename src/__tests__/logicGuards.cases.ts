import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssBundle } from './helpers/readCssBundle'
import { parseExplanationBlocks } from '../components/ExplanationText'
import { parseHashToRoute, routeToHash } from '../hooks/useHashRoute'
import { buildSettledRunFromActive, filterEligibleQuestionIds } from '../hooks/progress/shared'
import { createAutoSyncScheduler, getSyncVisualMeta, type AutoSyncTrigger } from '../lib/autoSync'
import { isEncryptedEnvelope, isValidSyncPassphrase, normalizeSyncPassphrase } from '../lib/crypto'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress } from '../lib/merge'
import { buildReviewPrompt } from '../lib/prompt'
import { formatCorrectAnswer, scoreAnswer } from '../lib/scoring'
import { searchQuestions } from '../lib/search'
import { buildDisplayedOptions } from '../lib/shuffle'
import { buildKpSummaries, buildSubjectStats } from '../lib/stats'
import type { KnowledgePoint, Question, SettledRun, SubjectPack, SyncableProgress } from '../types'

describe('full audit regression suite', () => {
  it('guards mergeProgress against Object.prototype keys like toString without throwing or producing NaN', () => {
    const a = createEmptyProgress()
    const b: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 2000,
      deletedRunIds: { toString: 1500, valueOf: 1800 },
      activeRuns: {
        ['hasOwnProperty']: {
          id: 'hasOwnProperty',
          subjectCode: 'fire_technical',
          title: 'test',
          subtitle: 'sub',
          scopeKind: 'annual' as const,
          mode: 'exam' as const,
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 1000,
          updatedAt: 2000,
        },
      },
    }

    const merged = mergeProgress(a, b)
    expect(merged.deletedRunIds.toString).toBe(1500)
    expect(Number.isNaN(merged.deletedRunIds.toString)).toBe(false)
    expect(merged.activeRuns['hasOwnProperty']?.id).toBe('hasOwnProperty')
  })

  it('preserves associativity across 3-way merge of settled run, deletion tombstone, and stale active run', () => {
    const runId = 'run-shared-1'
    const settled: SettledRun = {
      id: runId,
      subjectCode: 'fire_technical',
      title: '2026真题',
      subtitle: 'sub',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [101],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1,
      maxScore: 1,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 200,
    }

    const devA: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 250,
      deletedRunIds: { [runId]: 250 },
    }
    const devB: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      settledRuns: { [runId]: settled },
    }
    const devC: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 300,
      activeRuns: {
        [runId]: {
          id: runId,
          subjectCode: 'fire_technical',
          title: '2026真题',
          subtitle: 'sub',
          scopeKind: 'annual' as const,
          mode: 'exam' as const,
          questionIds: [101],
          currentIndex: 0,
          drafts: {},
          createdAt: 100,
          updatedAt: 300,
        },
      },
    }

    const ab_c = mergeProgress(mergeProgress(devA, devB), devC)
    const a_bc = mergeProgress(devA, mergeProgress(devB, devC))
    expect(canonicalProgressFingerprint(ab_c)).toBe(canonicalProgressFingerprint(a_bc))
    expect(a_bc.settledRuns[runId]).toBeUndefined()
    expect(a_bc.activeRuns[runId]).toBeUndefined()
  })

  it('parses Markdown pipe tables inside question explanations into structured table blocks', () => {
    const raw = `前置说明文字。\n\n| 参数 | 最小净距 |\n| --- | --- |\n| 热水管下方 | 200mm |\n| 蒸汽管下方 | 500mm |\n\n结语。`
    const blocks = parseExplanationBlocks(raw)
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toEqual({ kind: 'text', text: '前置说明文字。' })
    expect(blocks[1]).toEqual({
      kind: 'table',
      headers: ['参数', '最小净距'],
      rows: [
        ['热水管下方', '200mm'],
        ['蒸汽管下方', '500mm'],
      ],
    })
    expect(blocks[2]).toEqual({ kind: 'text', text: '结语。' })
  })

  it('includes shuffle letter mapping, kp sourceTitle, and blockquote note in AI review prompt', () => {
    const q: Question = {
      id: 1,
      canonicalId: 1,
      sourceKey: 'k1',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 第1题',
      type: 'single_choice',
      stem: '测试题干',
      options: [
        { id: 'A', text: '选项一' },
        { id: 'B', text: '选项二' },
        { id: 'C', text: '选项三' },
        { id: 'D', text: '选项四' },
      ],
      correctOptionIds: ['A'],
      explanation: '测试解析',
      kpIds: [10],
    }
    const kpById = new Map<number, KnowledgePoint>([
      [
        10,
        {
          id: 10,
          code: 'KP-10',
          title: '防火分区',
          kind: 'section',
          group: '第二篇',
          sourceTitle: '2026教材精讲班',
          pageStart: 12,
          pageEnd: 15,
        },
      ],
    ])
    const displayed = buildDisplayedOptions(q.options, 'seed-shuffle-check-1')
    const out = buildReviewPrompt({
      subjectName: '技术实务',
      runTitle: '测试卷',
      kpById,
      entries: [
        {
          index: 0,
          question: q,
          selected: ['B'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '我以为选 B\n---',
          displayedOptions: displayed,
        },
      ],
    })

    expect(out).toContain('[2026教材精讲班] 防火分区（P12–P15）')
    expect(out).toContain('> 我以为选 B')
    expect(out).toContain('> ---')
    expect(displayed.some((d) => d.displayLetter !== d.originalId)).toBe(true)
    expect(out).toContain('选项洗牌对照')
  })

  it('avoids option letter prefix pollution in offline search and deduplicates kpIds in buildKpSummaries', () => {
    const q: Question = {
      id: 10,
      canonicalId: 10,
      sourceKey: 'k10',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 第1题',
      type: 'single_choice',
      stem: '关于消火栓系统的说法',
      options: [
        { id: 'A', text: '水泵接合器应设止回阀' },
        { id: 'B', text: '稳压泵启停次数不大于15次/h' },
      ],
      correctOptionIds: ['A'],
      explanation: '解析正文',
      kpIds: [1, 1],
    }

    const matches = searchQuestions({
      questions: [q],
      questionNotes: {},
      query: 'A',
      scope: 'stem_options',
    })
    expect(matches).toHaveLength(0)

    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-11-30',
      baseline: 'test',
      subject: { code: 'fire_technical', name: '技术实务', shortName: '技术实务', exam: '一消' },
      years: ['2026'],
      knowledgePoints: [
        {
          id: 1,
          code: 'K1',
          title: '消火栓',
          kind: 'section',
          group: '第三篇',
          sourceTitle: '精讲',
          pageStart: 1,
          pageEnd: 2,
        },
      ],
      questions: [q],
    }
    const stats = buildSubjectStats(pack, createEmptyProgress())
    const kpMap = buildKpSummaries(pack, stats)
    expect(kpMap.get(1)?.totalCount).toBe(1)
  })

  it('formats primary and accepted answer sets and caps omission below maxScore', () => {
    expect(formatCorrectAnswer(['A'], [['B']])).toBe('A 或 B')
    expect(formatCorrectAnswer(['B'], [['B'], ['A']])).toBe('B 或 A')
    const score = scoreAnswer('multiple_choice', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D', 'E'])
    expect(score.outcome).toBe('omission')
    expect(score.earnedScore).toBe(1.5)
  })

  it('validates crypto passphrase NFC normalization and envelope updatedAt requirement', () => {
    const nfd = 'cafe\u03011234'
    const nfc = 'caf\u00e91234'
    expect(normalizeSyncPassphrase(`  ${nfd}  `)).toBe(nfc)
    expect(isValidSyncPassphrase('   1234567   ')).toBe(false)
    expect(isValidSyncPassphrase('   12345678   ')).toBe(false)
    expect(isValidSyncPassphrase('   SyncPass#2026!   ')).toBe(true)
    expect(
      isEncryptedEnvelope({
        format: 'learnloop-encrypted-progress',
        version: 1,
        kdf: 'PBKDF2-SHA256',
        iterations: 600000,
        cipher: 'AES-256-GCM',
        salt: 'abc',
        iv: 'def',
        ciphertext: 'ghi',
      }),
    ).toBe(false)
  })

  it('trips circuit breaker on permanent sync error, deduplicates background flush while in-flight, and supports resetDirty', () => {
    const clock = 1_000
    let nextId = 1
    const timers = new Map<number, { at: number; fn: () => void }>()
    const triggers: AutoSyncTrigger[] = []

    const scheduler = createAutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
      now: () => clock,
      setTimer: (fn, ms) => {
        const id = nextId++
        timers.set(id, { at: clock + ms, fn })
        return id
      },
      clearTimer: (id) => {
        timers.delete(id)
      },
    })

    // In-flight deduplication on double visibility/pagehide
    scheduler.onLocalProgressChanged()
    scheduler.onSyncStarted()
    scheduler.onVisibilityHidden()
    expect(triggers).toEqual([])

    // Permanent failure trips breaker even across onOnline and subsequent edits
    scheduler.onSyncFailed({ retryable: false })
    scheduler.onOnline()
    scheduler.onLocalProgressChanged()
    expect(timers.size).toBe(0)
    expect(triggers).toEqual([])

    // Config change clears breaker and re-schedules dirty work
    scheduler.onConfigChanged()
    expect(timers.size).toBeGreaterThan(0)

    // resetDirty clears dirty flag & timers
    scheduler.resetDirty()
    expect(scheduler.isDirty()).toBe(false)
    expect(timers.size).toBe(0)

    // Visual meta helper covers offline_dirty
    expect(getSyncVisualMeta('offline_dirty').isOffline).toBe(true)
    scheduler.dispose()
  })

  it('filters isolated/missing questions on retest and excludes missing questions accurately on submit (Issue #11 P2-5)', () => {
    const q1: Question = {
      id: 101,
      canonicalId: 101,
      sourceKey: 'k101',
      year: '2026',
      questionNo: 1,
      sourceLabel: 'Q1',
      type: 'single_choice',
      stem: '题1',
      options: [
        { id: 'A', text: 'A' },
        { id: 'B', text: 'B' },
      ],
      correctOptionIds: ['A'],
      explanation: '',
      kpIds: [],
    }
    const q2Isolated: Question = {
      ...q1,
      id: 102,
      canonicalId: 102,
      sourceKey: 'k102',
      isolated: true,
    }
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-01',
      baseline: 'test',
      subject: { code: 'fire_technical', name: '技术实务', shortName: '技术实务', exam: '一消' },
      years: ['2026'],
      knowledgePoints: [],
      questions: [q1, q2Isolated],
    }

    const filtered = filterEligibleQuestionIds(pack, [101, 102, 999, 101])
    expect(filtered).toEqual({
      eligibleIds: [101],
      isolatedIds: [102],
      missingIds: [999],
    })

    const onlyIsolated = filterEligibleQuestionIds(pack, [102, 999])
    expect(onlyIsolated.eligibleIds).toEqual([])
    expect(onlyIsolated.isolatedIds).toEqual([102])
    expect(onlyIsolated.missingIds).toEqual([999])

    const settledResult = buildSettledRunFromActive(
      {
        id: 'active_missing_test',
        subjectCode: 'fire_technical',
        title: '错题重练',
        subtitle: '技术实务 · 共 2 题',
        scopeKind: 'retest',
        mode: 'exam',
        questionIds: [101, 999],
        currentIndex: 0,
        drafts: {
          101: { selected: ['A'], excluded: [], note: '', updatedAt: 100 },
        },
        createdAt: 50,
        updatedAt: 100,
      },
      pack,
      {},
      { now: 200 },
    )

    expect(settledResult.missingQuestionIds).toEqual([999])
    expect(settledResult.settled).not.toBeNull()
    expect(settledResult.settled?.questionIds).toEqual([101])
    expect(settledResult.settled?.items).toHaveLength(1)
    expect(settledResult.settled?.maxScore).toBe(1)
    expect(settledResult.settled?.totalScore).toBe(1)
    expect(settledResult.settled?.subtitle).toBe('技术实务 · 共 1 题')
  })

  it('round-trips hash routes safely including encoded runIds and malformed hashes', () => {
    expect(routeToHash({ view: 'home' })).toBe('#/home')
    expect(routeToHash({ view: 'history' })).toBe('#/history')
    expect(routeToHash({ view: 'settings' })).toBe('#/settings')
    expect(routeToHash({ view: 'practice', runId: 'run 1/2', settled: false })).toBe('#/practice/run%201%2F2')
    expect(routeToHash({ view: 'practice', runId: 'run_42', settled: true })).toBe('#/practice/run_42/settled')

    expect(parseHashToRoute('')).toEqual({ view: 'home' })
    expect(parseHashToRoute('#/home')).toEqual({ view: 'home' })
    expect(parseHashToRoute('#/history')).toEqual({ view: 'history' })
    expect(parseHashToRoute('#/settings')).toEqual({ view: 'settings' })
    expect(parseHashToRoute('#/practice/run%201%2F2')).toEqual({
      view: 'practice',
      runId: 'run 1/2',
      settled: false,
    })
    expect(parseHashToRoute('#/practice/run_42/settled')).toEqual({
      view: 'practice',
      runId: 'run_42',
      settled: true,
    })
    expect(parseHashToRoute('#/practice/%E0%A4%A')).toEqual({ view: 'home' })
    expect(parseHashToRoute('#/unknown')).toEqual({ view: 'home' })
    expect(parseHashToRoute('#/home?tab=bank')).toEqual({ view: 'home', tab: 'bank' })
    expect(parseHashToRoute('#/home?tab=search')).toEqual({ view: 'home', tab: 'search' })
    expect(parseHashToRoute('#/home?tab=annual')).toEqual({ view: 'home', tab: 'annual' })
    expect(parseHashToRoute('#/home?tab=kp')).toEqual({ view: 'home', tab: 'kp' })
    expect(parseHashToRoute('#/home?tab=invalid')).toEqual({ view: 'home' })
    expect(routeToHash({ view: 'home' })).toBe('#/home')
    expect(routeToHash({ view: 'home', tab: 'kp' })).toBe('#/home')
    expect(routeToHash({ view: 'home', tab: 'bank' })).toBe('#/home?tab=bank')
    expect(routeToHash({ view: 'home', tab: 'search' })).toBe('#/home?tab=search')
  })

  it('keeps keyboard focus visible on kpSortSelect and protects CSS compatibility fallbacks (P2)', () => {
    const stylesDir = path.resolve(__dirname, '../styles')
    const cssFiles = fs
      .readdirSync(stylesDir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => ({ name: f, text: fs.readFileSync(path.join(stylesDir, f), 'utf-8') }))

    const homeCss = readCssBundle('src/styles/home.css')
    expect(homeCss).not.toMatch(/\.kpSortSelect:focus\s*\{\s*outline:\s*none/)
    expect(homeCss).toMatch(/\.kpSortSelect:focus-visible/)
    expect(homeCss).toMatch(/\.kpSortSelectWrap:focus-within/)

    for (const file of cssFiles) {
      expect(file.text, `${file.name} must not use unguarded color-mix()`).not.toContain('color-mix(')

      const lines = file.text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.includes('dvh')) continue
        if (line.includes('@supports')) continue

        if (line.includes('var(')) {
          // Any dvh declaration combining var(...) must be inside an @supports (height: 100dvh) block
          const preceding = lines.slice(Math.max(0, i - 6), i).join('\n')
          expect(preceding, `${file.name}:${i + 1} uses dvh + var() without @supports guard`).toContain(
            '@supports (height: 100dvh)',
          )
        } else {
          // Plain dvh declaration must have an immediate vh fallback on the preceding line
          const prevLine = lines[i - 1] ?? ''
          expect(prevLine, `${file.name}:${i + 1} uses dvh without vh fallback`).toContain(line.replace(/dvh/g, 'vh'))
        }
      }
    }
  })
})
