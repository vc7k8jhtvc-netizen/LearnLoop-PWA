import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractJsonCandidates } from '../lib/aiGradeImport'
import { assertBackupBundleSize } from '../lib/backupFile'
import { decryptProgress, ENCRYPTED_PROGRESS_FORMAT, ENCRYPTED_PROGRESS_VERSION } from '../lib/crypto'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import {
  clearGitHubSyncCache,
  GitHubSyncError,
  RemotePlaintextError,
  promotePostClearLocalRecords,
  syncWithGitHub,
} from '../lib/githubSync'
import { buildHistoryDiagnostics } from '../lib/historyDiagnostics'
import {
  clearProgressRecords,
  createEmptyProgress,
  mergeProgress,
  restoreProgressFromBackup,
  sanitizeImportedProgress,
} from '../lib/merge'
import { getQuestionMaxScore, roundToHalf, scoreSubjectiveQuestion } from '../lib/scoring'
import { buildMockExamQuestions } from '../lib/mockExamBuilder'
import { buildSubjectStats } from '../lib/stats'
import { DEFAULT_LOCAL_SETTINGS, isSameSyncTarget, loadProgressWithRevision, saveProgress } from '../lib/storage'
import { resolveStructuredTable, splitMaskableTableCell } from '../lib/tableMask'
import type {
  ActiveRun,
  KnowledgePoint,
  LectureTableData,
  ManifestSubject,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
} from '../types'
// @ts-expect-error Node .mjs build utility script
import { writeFilesAtomically } from '../../scripts/write-files-atomically.mjs'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  clearGitHubSyncCache()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeKp(id = 10): KnowledgePoint {
  return {
    id,
    code: `KP-${id}`,
    title: '建筑防火',
    kind: 'section',
    group: '第一篇',
    sourceTitle: '讲义',
    pageStart: 1,
    pageEnd: 2,
  }
}

function makeQuestion(overrides: Partial<Question> = {}): Question {
  const id = overrides.id ?? 1
  return {
    id,
    canonicalId: id,
    sourceKey: `src-${id}`,
    year: '2025',
    questionNo: id,
    sourceLabel: `2025年真题第${id}题`,
    type: 'single_choice',
    stem: '测试题干',
    options: [
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ],
    correctOptionIds: ['A'],
    explanation: '解析文本',
    kpIds: [10],
    ...overrides,
  }
}

function makePack(code: string, questions: Question[]): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-01-01T00:00:00Z',
    baseline: 'test',
    subject: {
      code,
      name: code === 'fire_case' ? '消防安全案例分析' : '消防安全技术实务',
      shortName: code === 'fire_case' ? '案例分析' : '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2025'],
    knowledgePoints: [makeKp(10)],
    questions,
  }
}

function makeSettledSubjectiveItem(overrides: Partial<SettledItem> = {}): SettledItem {
  return {
    questionId: 101,
    canonicalId: 101,
    questionType: 'short_answer',
    selected: [],
    correctOptionIds: [],
    outcome: 'wrong',
    earnedScore: 0,
    maxScore: 4,
    note: '',
    noteUpdatedAt: 1000,
    gradingStatus: 'pending',
    textAnswer: '初始作答',
    selfGradedAt: 0,
    ...overrides,
  }
}

function makeSettledRun(overrides: Partial<SettledRun> = {}): SettledRun {
  return {
    id: 'run-1',
    subjectCode: 'fire_case',
    mode: 'exam',
    scopeKind: 'annual',
    title: '2025 案例真题',
    subtitle: '共 1 题',
    questionIds: [101],
    items: [makeSettledSubjectiveItem()],
    totalScore: 0,
    maxScore: 4,
    correctCount: 0,
    omissionCount: 0,
    wrongCount: 1,
    skippedCount: 0,
    startedAt: 1000,
    settledAt: 2000,
    updatedAt: 2000,
    ...overrides,
  }
}

function makeActiveRun(overrides: Partial<ActiveRun> = {}): ActiveRun {
  return {
    id: 'act-1',
    subjectCode: 'fire_case',
    title: '案例练习',
    subtitle: '共 1 题',
    scopeKind: 'annual',
    mode: 'study',
    questionIds: [101],
    currentIndex: 0,
    drafts: {},
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('audit batch 1–3 regression suite', () => {
  it('F-01: restoredRunIds shields restored run from older deletion tombstones across merge', () => {
    const base = createEmptyProgress()
    const run = makeSettledRun({ id: 'run-orig', settledAt: 2000 })
    base.settledRuns[run.id] = run

    const cleared = clearProgressRecords(base, {}, 5000).progress
    expect(cleared.settledRuns['run-orig']).toBeUndefined()
    expect(cleared.deletedRunIds['run-orig']).toBe(5000)

    const backup = createEmptyProgress()
    backup.settledRuns[run.id] = run

    const { progress: restored } = restoreProgressFromBackup(cleared, backup, 6000)
    const restoredIds = Object.keys(restored.settledRuns)
    expect(restoredIds).toHaveLength(1)
    const restoredId = restoredIds[0]
    expect(restoredId).not.toBe('run-orig')

    // When a peer holds an older tombstone for a run restored with restoredRunIds, the restored run survives symmetrically
    const archiveRestored = createEmptyProgress()
    archiveRestored.settledRuns['run-orig'] = run
    archiveRestored.restoredRunIds = { 'run-orig': 6000 }
    const peer = createEmptyProgress()
    peer.deletedRunIds['run-orig'] = 5500
    const mergedAB = mergeProgress(archiveRestored, peer)
    const mergedBA = mergeProgress(peer, archiveRestored)
    expect(mergedAB.settledRuns['run-orig']).toBeDefined()
    expect(mergedBA.settledRuns['run-orig']).toBeDefined()
    expect(mergedAB.restoredRunIds?.['run-orig']).toBe(6000)
    const newerDel = createEmptyProgress()
    newerDel.deletedRunIds['run-orig'] = 7000
    expect(mergeProgress(mergedAB, newerDel).settledRuns['run-orig']).toBeUndefined()
    // Backup restore avoids colliding with the older tombstone via a fresh runId
    expect(mergeProgress(restored, cleared).settledRuns[restoredId]).toBeDefined()
  })

  it('F-01b: post-clear draft promotion uses a tombstone-independent id and merges same lineage', () => {
    const makeDraft = (updatedAt: number, note: string): ActiveRun => ({
      ...makeActiveRun({ id: 'act-1', updatedAt }),
      drafts: {
        101: {
          selected: [],
          excluded: [],
          note,
          textAnswer: '甲',
          textAnswerUpdatedAt: updatedAt,
          updatedAt,
        },
      },
    })
    const localA = createEmptyProgress()
    localA.activeRuns['act-1'] = makeDraft(1000, 'A 端')
    const localB = createEmptyProgress()
    localB.activeRuns['act-1'] = makeDraft(1200, 'B 端')
    const remoteA = createEmptyProgress()
    remoteA.deletedRunIds['act-1'] = 500
    const remoteB = createEmptyProgress()
    remoteB.deletedRunIds['act-1'] = 600

    const promotedA = promotePostClearLocalRecords(localA, remoteA, 500, {})
    const promotedB = promotePostClearLocalRecords(localB, remoteB, 600, {})
    expect(Object.keys(promotedA.activeRuns)).toEqual(['act-1-restored'])
    expect(Object.keys(promotedB.activeRuns)).toEqual(['act-1-restored'])

    const converged = mergeProgress(promotedA, promotedB)
    expect(Object.keys(converged.activeRuns)).toEqual(['act-1-restored'])
    expect(converged.activeRuns['act-1-restored'].drafts[101]).toMatchObject({
      note: 'B 端',
      updatedAt: 1200,
    })
  })

  it('F-03: DraftItem textAnswerUpdatedAt merges independently from selfGradedAt and updatedAt', () => {
    const local = createEmptyProgress()
    const remote = createEmptyProgress()

    local.activeRuns['a1'] = makeActiveRun({
      id: 'a1',
      updatedAt: 5000,
      drafts: {
        101: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '旧作答文本',
          textAnswerUpdatedAt: 1000,
          gradingStatus: 'self',
          manualScoreOverride: 4,
          selfGradedAt: 5000,
          updatedAt: 5000,
        },
      },
    })

    remote.activeRuns['a1'] = makeActiveRun({
      id: 'a1',
      updatedAt: 4000,
      drafts: {
        101: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '更新后的补充作答文本',
          textAnswerUpdatedAt: 8000,
          gradingStatus: 'ai_assisted',
          manualScoreOverride: 2,
          selfGradedAt: 3000,
          updatedAt: 4000,
        },
      },
    })

    const m1 = mergeProgress(local, remote)
    const m2 = mergeProgress(remote, local)
    for (const merged of [m1, m2]) {
      const draft = merged.activeRuns['a1'].drafts[101]
      // The winning text must keep its own grade despite a later grade on the old text.
      expect(draft.gradingStatus).toBe('ai_assisted')
      expect(draft.manualScoreOverride).toBe(2)
      expect(draft.selfGradedAt).toBe(3000)
      expect(draft.textAnswer).toBe('更新后的补充作答文本')
      expect(draft.textAnswerUpdatedAt).toBe(8000)
    }
  })

  it('F-04 & F-59: rejects explicit objective questionType with subjective gradingStatus and drops empty reviewNote', () => {
    const raw = createEmptyProgress() as unknown as Record<string, unknown>
    raw.settledRuns = {
      'bad-run': {
        ...makeSettledRun({ id: 'bad-run', questionIds: [201] }),
        items: [
          {
            questionId: 201,
            canonicalId: 201,
            questionType: 'single_choice',
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 100,
            gradingStatus: 'pending',
          },
        ],
      },
      'good-run': {
        ...makeSettledRun({
          id: 'good-run',
          questionIds: [202],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          wrongCount: 0,
        }),
        items: [
          {
            questionId: 202,
            canonicalId: 202,
            questionType: 'single_choice',
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 100,
            reviewNote: '',
            reviewNoteUpdatedAt: 0,
          },
        ],
      },
    }

    const sanitized = sanitizeImportedProgress(raw)
    expect(sanitized.settledRuns['bad-run']).toBeUndefined()
    const goodItem = sanitized.settledRuns['good-run']?.items[0]
    expect(goodItem).toBeDefined()
    expect(goodItem.reviewNote).toBeUndefined()
  })

  it('F-06 & F-21 & F-62: subjective scoring clamps manualScoreOverride, floors rubric half-hits to 0.5, and avoids -0', () => {
    expect(Object.is(roundToHalf(-0), 0)).toBe(true)
    expect(Object.is(roundToHalf(-0.01), 0)).toBe(true)
    expect(getQuestionMaxScore({ type: 'short_answer', maxScore: 0.1 })).toBe(0.5)
    expect(getQuestionMaxScore({ type: 'short_answer', maxScore: Number.NaN })).toBe(4)

    const rubricResult = scoreSubjectiveQuestion({
      maxScore: 2,
      rubric: [{ id: 'p1', text: '要点1', score: 0.5 }],
      rubricScores: { p1: 0.5 },
      gradingStatus: 'self',
    })
    expect(rubricResult.earnedScore).toBe(0)

    const clampedHigh = scoreSubjectiveQuestion({
      maxScore: 4,
      manualScoreOverride: 999,
      gradingStatus: 'self',
    })
    expect(clampedHigh.earnedScore).toBe(4)

    const clampedNeg = scoreSubjectiveQuestion({
      maxScore: 4,
      manualScoreOverride: -5,
      gradingStatus: 'self',
    })
    expect(clampedNeg.earnedScore).toBe(0)
  })

  it('F-08: pending subjective items are excluded from graded score denominator in history diagnostics and stats', () => {
    const q1 = makeQuestion({ id: 1, type: 'single_choice' })
    const q2 = makeQuestion({
      id: 2,
      type: 'short_answer',
      options: [],
      correctOptionIds: [],
      maxScore: 4,
    })
    const pack = makePack('fire_case', [q1, q2])

    const run = makeSettledRun({
      id: 'mixed-run',
      isFullPaper: true,
      questionIds: [1, 2],
      totalScore: 1,
      maxScore: 5,
      correctCount: 1,
      wrongCount: 0,
      pendingCount: 1,
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          questionType: 'single_choice',
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 1000,
        },
        makeSettledSubjectiveItem({
          questionId: 2,
          canonicalId: 2,
          maxScore: 4,
          gradingStatus: 'pending',
        }),
      ],
    })

    const progress = createEmptyProgress()
    progress.settledRuns[run.id] = run

    const stats = buildSubjectStats(pack, progress)
    expect(stats.get(2)?.attemptCount ?? 0).toBe(0)

    const diag = buildHistoryDiagnostics([run], { fire_case: pack }, 'fire_case')
    expect(diag.trendPoints).toEqual([])
  })

  it('F-14: extractJsonCandidates parses large noisy input in linear time without backtracking hangs', () => {
    const noise = '{'.repeat(20_000) + ' some text '
    const payload = '{"grades":[{"questionId":101,"manualScore":3}]}'
    const start = Date.now()
    const candidates = extractJsonCandidates(noise + payload + ' trailing')
    const elapsed = Date.now() - start
    expect(elapsed).toBeLessThan(500)
    expect(candidates.some((c) => c.includes('"questionId":101'))).toBe(true)
  })

  it('F-15 & F-59: syncWithGitHub carries sha/summary on RemotePlaintextError and rejects empty 200 responses', async () => {
    const settings = {
      ...DEFAULT_LOCAL_SETTINGS,
      githubOwner: 'demo-owner',
      githubRepo: 'demo-repo',
      githubBranch: 'main',
      githubPath: 'progress.json',
    }
    const creds = {
      githubToken: 'ghp_test_token_1234567890',
      syncPassphrase: 'Strong-Passphrase-2026!',
    }

    const plaintext = JSON.stringify(createEmptyProgress())
    const b64 = Buffer.from(plaintext, 'utf8').toString('base64')

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ sha: 'a'.repeat(40), content: b64, encoding: 'base64' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    let caught: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), settings, creds)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RemotePlaintextError)
    expect((caught as RemotePlaintextError).sha).toBe('a'.repeat(40))
    expect((caught as RemotePlaintextError).summary).toBeTruthy()

    // Empty 200 response without content/sha must throw non-retryable GitHubSyncError
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    let emptyErr: unknown
    try {
      await syncWithGitHub(createEmptyProgress(), settings, creds)
    } catch (err) {
      emptyErr = err
    }
    expect(emptyErr).toBeInstanceOf(GitHubSyncError)
    expect((emptyErr as GitHubSyncError).retryable).toBe(false)
  })

  it('F-22: case_3_3 mock exam picks exactly 120 points across real fire_case pack', () => {
    const packPath = path.resolve(process.cwd(), 'public/data/fire_case.json')
    const pack = JSON.parse(fs.readFileSync(packPath, 'utf8')) as SubjectPack
    const stats = buildSubjectStats(pack, createEmptyProgress())

    for (const seed of ['seed-a', 'seed-b', 'seed-c']) {
      const picked = buildMockExamQuestions(pack.questions, stats, {
        strategy: 'balanced',
        seed,
        policy: 'case_3_3',
        objectiveCaseCount: 3,
        subjectiveCaseCount: 3,
        fullScore: 120,
      })
      const total = picked.reduce((sum, q) => sum + getQuestionMaxScore(q), 0)
      expect(total).toBe(120)
    }
  })

  it('F-27: tableMask trims whitespace when detecting year strings and produces dense columnHeaders', () => {
    const yearSegs = splitMaskableTableCell('  2025年  ', '时间')
    expect(yearSegs.some((s) => s.masked)).toBe(false)

    const table: LectureTableData = {
      rows: [
        {
          isHeader: true,
          cells: [
            { text: '项目', isHeader: true },
            { text: '数值', isHeader: true },
            { text: '单位', isHeader: true },
          ],
        },
        {
          cells: [{ text: '喷水强度', colSpan: 2 }, { text: '12 L/(min·m²)' }],
        },
      ],
    }
    const resolved = resolveStructuredTable(table)
    expect(resolved).not.toBeNull()
    expect(resolved!.columnHeaders).toHaveLength(3)
    expect(resolved!.columnHeaders.every((h) => typeof h === 'string')).toBe(true)
  })

  it('F-44: fire_case.json subjective rubrics contain no empty, inverted polarity, or truncated unit keywords', () => {
    const packPath = path.resolve(process.cwd(), 'public/data/fire_case.json')
    const pack = JSON.parse(fs.readFileSync(packPath, 'utf8')) as SubjectPack

    for (const q of pack.questions) {
      if (q.type !== 'short_answer' || !q.rubric) continue
      for (const r of q.rubric) {
        const kws = r.keywords ?? []
        expect(kws.length, `Q${q.id} rubric ${r.id} empty keywords`).toBeGreaterThan(0)
        for (const kw of kws) {
          expect(kw.trim().length).toBeGreaterThan(0)
          if (kw === '符合' && r.text.includes('不符合')) {
            expect.fail(`Q${q.id} rubric ${r.id} inverted keyword "符合" for "${r.text}"`)
          }
          if (kw === '正确' && r.text.includes('不正确')) {
            expect.fail(`Q${q.id} rubric ${r.id} inverted keyword "正确" for "${r.text}"`)
          }
          if (/^\d+(?:\.\d+)?[mM]$/.test(kw) && r.text.includes(`${kw}m`)) {
            expect.fail(`Q${q.id} rubric ${r.id} truncated unit keyword "${kw}" in "${r.text}"`)
          }
        }
      }
    }
  })

  it('F-54: writeFilesAtomically writes multiple files cleanly and rolls back on failure', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-atomic-'))
    try {
      const f1 = path.join(tmpDir, 'a.txt')
      const f2 = path.join(tmpDir, 'b.txt')
      fs.writeFileSync(f1, 'v0-a', 'utf8')
      fs.writeFileSync(f2, 'v0-b', 'utf8')
      writeFilesAtomically([
        [f1, 'v1-a'],
        [f2, 'v1-b'],
      ])
      expect(fs.readFileSync(f1, 'utf8')).toBe('v1-a')
      expect(fs.readFileSync(f2, 'utf8')).toBe('v1-b')

      // Updating f1 while failing on a non-existent directory for f2 rolls f1 back
      const missingDirFile = path.join(tmpDir, 'no-such-dir', 'c.txt')
      expect(() =>
        writeFilesAtomically([
          [f1, 'v2-a'],
          [missingDirFile, 'v2-c'],
        ]),
      ).toThrow()
      expect(fs.readFileSync(f1, 'utf8')).toBe('v1-a')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('F-56: compareGradeBundles prefers aiComment and richer rubricScores on same timestamp & status', () => {
    const makeBundle = (aiComment?: string, rubricScores?: Record<string, 0 | 0.5 | 1>) => {
      const p = createEmptyProgress()
      p.settledRuns['r1'] = makeSettledRun({
        id: 'r1',
        totalScore: 2,
        omissionCount: 1,
        wrongCount: 0,
        items: [
          makeSettledSubjectiveItem({
            outcome: 'omission',
            earnedScore: 2,
            gradingStatus: 'ai_assisted',
            selfGradedAt: 5000,
            aiComment,
            rubricScores,
          }),
        ],
      })
      return p
    }

    const sparse = makeBundle(undefined, { p1: 1 })
    const rich = makeBundle('要点准确', { p1: 1, p2: 0 })
    const m1 = mergeProgress(sparse, rich)
    const m2 = mergeProgress(rich, sparse)
    expect(m1.settledRuns['r1'].items[0].aiComment).toBe('要点准确')
    expect(m2.settledRuns['r1'].items[0].aiComment).toBe('要点准确')
  })

  it('F-57 & F-58 & F-60: case-insensitive sync target, salt/iv base64 length rejection, invalid backup size, and HTML angle-bracket escaping in notes export', async () => {
    expect(
      isSameSyncTarget(
        { owner: 'Alice', repo: 'LearnLoop', branch: 'main', path: 'p.json' },
        { owner: 'alice', repo: 'learnloop', branch: 'main', path: 'p.json' },
      ),
    ).toBe(true)

    expect(() => assertBackupBundleSize(Number.NaN)).toThrow()
    expect(() => assertBackupBundleSize(-1)).toThrow()

    const badSaltEnv = {
      format: ENCRYPTED_PROGRESS_FORMAT as 'learnloop-encrypted-progress',
      version: ENCRYPTED_PROGRESS_VERSION as 2,
      kdf: 'PBKDF2-SHA256' as const,
      iterations: 600_000,
      cipher: 'AES-256-GCM' as const,
      compression: 'none' as const,
      salt: 'A'.repeat(100),
      iv: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AAAA',
      updatedAt: 1000,
    }
    await expect(decryptProgress(badSaltEnv, 'Strong-Passphrase-2026!')).rejects.toThrow()

    const q = makeQuestion({ id: 1, type: 'single_choice' })
    const pack = makePack('fire_technical', [q])
    const sub: ManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'fire_technical.json',
      sha: '000000000000',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2025'],
    }
    const progress = createEmptyProgress()
    progress.settledRuns['r1'] = makeSettledRun({
      id: 'r1',
      subjectCode: 'fire_technical',
      questionIds: [1],
      totalScore: 1,
      maxScore: 1,
      correctCount: 1,
      wrongCount: 0,
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          questionType: 'single_choice',
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '<script>alert(1)</script>',
          noteUpdatedAt: 2000,
          reviewNote: '<img src=x onerror=alert(2)>',
          reviewNoteUpdatedAt: 3000,
        },
      ],
    })
    const exported = buildNotesMarkdownHandbook({
      subjects: [sub],
      packs: { fire_technical: pack },
      progress,
      scope: 'notes',
    })
    expect(exported.markdown).not.toContain('<script>')
    expect(exported.markdown).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(exported.markdown).not.toContain('<img ')
    expect(exported.markdown).toContain('&lt;img ')
  })

  it('F-02: saveProgress / loadProgressWithRevision returns monotonic revision numbers', async () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v))
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size
      },
    })
    const first = await loadProgressWithRevision()
    const p1 = createEmptyProgress()
    p1.activeRuns['act-rev-1'] = makeActiveRun({ id: 'act-rev-1', updatedAt: 1000 })
    const s1 = await saveProgress(p1)
    const p2 = createEmptyProgress()
    p2.activeRuns['act-rev-1'] = makeActiveRun({ id: 'act-rev-1', updatedAt: 2000 })
    const s2 = await saveProgress(p2)
    expect(s2.revision).toBeGreaterThan(s1.revision)
    if (first.idbRevision !== null) {
      expect(s1.revision).toBeGreaterThanOrEqual(first.idbRevision)
    }
  })
})
