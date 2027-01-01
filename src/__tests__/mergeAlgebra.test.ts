import { describe, expect, it } from 'vitest'
import type { ActiveRun, DraftItem, RubricHitState, SettledItem, SettledRun, SyncableProgress } from '../types'
import { mergeProgress } from '../lib/merge/mergeCore'
import {
  mergeProgressWithTombstoneProtection,
  preserveNewerLocalRunsAgainstTombstones,
} from '../lib/merge/tombstoneProtection'
import { canonicalProgressFingerprint } from '../lib/merge/fingerprint'
import {
  sanitizeProgressWithReport,
  MAX_OTHER_ANSWERS,
  getAbandonedActiveAt,
  isValidBeijingTimestamp,
} from '../lib/progressSanitize'
import { clearProgressRecordsUpTo } from '../lib/merge/clearRecords'
import { restoreProgressFromBackup } from '../lib/merge/restoreBackup'
import { abandonActiveRun } from '../lib/merge/abandonRun'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeRng(seed: number) {
  const r = mulberry32(seed)
  const int = (n: number) => Math.floor(r() * n)
  const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)]
  const chance = (p: number) => r() < p
  const ts = () => pick([100, 200, 300, 400, 500, 600, 700])
  return { r, int, pick, chance, ts }
}

function makeDraftItem(rng: ReturnType<typeof makeRng>, subjective: boolean): DraftItem {
  const selected = rng.chance(0.7) ? [rng.pick(['A', 'B', 'C', 'D'])] : []
  const item: DraftItem = {
    selected,
    excluded: [],
    note: rng.chance(0.5) ? rng.pick(['', 'n1', 'n2', '长笔记']) : '',
    updatedAt: rng.ts(),
  }
  if (rng.chance(0.5)) item.noteUpdatedAt = rng.ts()
  if (subjective) {
    if (rng.chance(0.7)) item.textAnswer = rng.pick(['', '答案一', '答案二', '答案一'])
    if (rng.chance(0.5)) item.textAnswerUpdatedAt = rng.ts()
    if (rng.chance(0.6)) item.gradingStatus = rng.pick(['pending', 'self', 'ai_assisted'] as const)
    if (rng.chance(0.5)) {
      item.rubricScores = rng.pick([{ r1: 1 }, { r1: 0.5, r2: 0 }, { r1: 0, r2: 1 }] as Array<
        Record<string, RubricHitState>
      >)
    }
    if (rng.chance(0.4)) item.manualScoreOverride = rng.pick([0, 0.5, 1, 2])
    if (rng.chance(0.5)) item.selfGradedAt = rng.ts()
    if (rng.chance(0.3)) item.aiComment = rng.pick(['AI评语1', 'AI评语2'])
  }
  if (rng.chance(0.3)) item.revealed = true
  if (rng.chance(0.3)) item.flagged = true
  return item
}

function makeActive(rng: ReturnType<typeof makeRng>, id: string, subjective: boolean): ActiveRun {
  const qids = [1, 2, 3]
  const drafts: Record<number, DraftItem> = {}
  for (const q of qids) {
    if (rng.chance(0.75)) drafts[q] = makeDraftItem(rng, subjective)
  }
  return {
    id,
    subjectCode: 'sub',
    title: 't',
    subtitle: 's',
    scopeKind: 'all',
    mode: 'study',
    questionIds: qids,
    currentIndex: rng.int(qids.length),
    ...(rng.chance(0.4) ? { currentIndexUpdatedAt: rng.ts() } : {}),
    ...(rng.chance(0.4) ? { elapsedMs: rng.ts() * 10 } : {}),
    drafts,
    createdAt: rng.ts(),
    updatedAt: rng.ts(),
    ...(rng.chance(0.2) ? { backupRestoreAt: rng.ts() } : {}),
  }
}

function makeSettled(rng: ReturnType<typeof makeRng>, id: string, subjective: boolean): SettledRun {
  const qids = [1, 2]
  const items: SettledItem[] = qids.map((qid) => {
    const base: SettledItem = {
      questionId: qid,
      canonicalId: 1000 + qid,
      questionType: subjective ? 'short_answer' : 'single_choice',
      selected: [],
      correctOptionIds: [],
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 4,
      note: rng.chance(0.5) ? 'n' : '',
      noteUpdatedAt: rng.ts(),
      ...(rng.chance(0.3) ? { flagged: true } : {}),
    }
    if (subjective) {
      const earned = rng.pick([0, 1, 2, 3, 4])
      const status = rng.pick(['pending', 'self', 'ai_assisted'] as const)
      const pending = status === 'pending'
      return {
        ...base,
        questionType: 'short_answer',
        gradingStatus: status,
        textAnswer: rng.pick(['甲', '乙', '甲', '']),
        ...(rng.chance(0.4) ? { otherAnswers: [rng.pick(['丙', '丁'])] } : {}),
        earnedScore: pending ? 0 : earned,
        maxScore: 4,
        outcome: pending ? 'skipped' : earned === 4 ? 'correct' : earned === 0 ? 'wrong' : 'omission',
        ...(rng.chance(0.4) ? { rubricScores: { r1: rng.pick([0, 0.5, 1]) as 0 | 0.5 | 1 } } : {}),
        ...(rng.chance(0.4) ? { selfGradedAt: rng.ts() } : {}),
        ...(rng.chance(0.3) ? { aiComment: 'cmt' } : {}),
        ...(rng.chance(0.4) ? { reviewNote: rng.pick(['', '复盘A', '复盘B']) } : {}),
        ...(rng.chance(0.4) ? { reviewNoteUpdatedAt: rng.ts() } : {}),
        ...(rng.chance(0.3) ? { mistakeAnnotation: { reasons: ['概念不清'], note: '', updatedAt: rng.ts() } } : {}),
      } as SettledItem
    }
    const selected = rng.pick([[], ['A'], ['A'], ['B']])
    return {
      ...base,
      questionType: 'single_choice',
      selected,
      correctOptionIds: ['A'],
      earnedScore: selected[0] === 'A' ? 1 : 0,
      maxScore: 1,
      outcome: selected[0] === 'A' ? 'correct' : selected.length ? 'wrong' : 'skipped',
      ...(rng.chance(0.3) ? { reviewNote: 'r', reviewNoteUpdatedAt: rng.ts() } : {}),
    } as SettledItem
  })
  const totalEarned = items.reduce((s, i) => s + i.earnedScore, 0)
  const totalMax = items.reduce((s, i) => s + i.maxScore, 0)
  return {
    id,
    subjectCode: 'sub',
    title: 't',
    subtitle: 's',
    scopeKind: 'all',
    mode: 'exam',
    questionIds: qids,
    items,
    totalScore: totalEarned,
    maxScore: totalMax,
    correctCount: items.filter((i) => i.outcome === 'correct').length,
    omissionCount: items.filter((i) => i.outcome === 'omission').length,
    wrongCount: items.filter((i) => i.outcome === 'wrong').length,
    skippedCount: items.filter((i) => i.outcome === 'skipped').length,
    ...(subjective ? { pendingCount: items.filter((i) => i.gradingStatus === 'pending').length || undefined } : {}),
    startedAt: 100,
    settledAt: rng.ts(),
    updatedAt: rng.ts(),
  } as SettledRun
}

function makeProgress(seed: number): SyncableProgress {
  const rng = makeRng(seed)
  const subjective = rng.chance(0.5)
  const activeRuns: Record<string, ActiveRun> = {}
  const settledRuns: Record<string, SettledRun> = {}
  const deletedRunIds: Record<string, number> = {}
  const restoredRunIds: Record<string, number> = {}
  const questionNotes: Record<string, { canonicalId: number; text: string; updatedAt: number }> = {}
  const starredQuestions: Record<string, { canonicalId: number; starred: boolean; updatedAt: number }> = {}
  const starredTables: Record<string, { tableId: string; starred: boolean; updatedAt: number }> = {}

  const ids = ['r1', 'r2', 'r3', 'r4']
  for (const id of ids) {
    const kind = rng.int(4)
    if (kind === 0) activeRuns[id] = makeActive(rng, id, subjective)
    else if (kind === 1) settledRuns[id] = makeSettled(rng, id, subjective)
    else if (kind === 2) deletedRunIds[id] = rng.ts()
    else if (kind === 3 && rng.chance(0.5)) restoredRunIds[id] = rng.ts()
  }
  for (const cid of [1001, 1002, 1003]) {
    if (rng.chance(0.6))
      questionNotes[String(cid)] = { canonicalId: cid, text: rng.pick(['', '笔记1', '笔记2']), updatedAt: rng.ts() }
    if (rng.chance(0.5))
      starredQuestions[String(cid)] = { canonicalId: cid, starred: rng.chance(0.6), updatedAt: rng.ts() }
  }
  for (const tid of ['t1', 't2']) {
    if (rng.chance(0.5)) starredTables[tid] = { tableId: tid, starred: rng.chance(0.6), updatedAt: rng.ts() }
  }
  const raw = {
    schemaVersion: subjective ? 2 : 1,
    updatedAt: rng.ts(),
    activeRuns,
    settledRuns,
    deletedRunIds,
    ...(Object.keys(restoredRunIds).length ? { restoredRunIds } : {}),
    appliedCloudClears: rng.chance(0.3) ? { 'clear-op-1': true } : {},
    questionNotes,
    ...(Object.keys(starredQuestions).length ? { starredQuestions } : {}),
    ...(Object.keys(starredTables).length ? { starredTables } : {}),
    ...(rng.chance(0.3) ? { promptTemplate: { text: rng.pick(['p1', 'p2']), updatedAt: rng.ts() } } : {}),
  }
  return sanitizeProgressWithReport(raw).progress
}

const fp = (p: SyncableProgress) => canonicalProgressFingerprint(p)
const base = (over: Partial<SyncableProgress>): SyncableProgress =>
  sanitizeProgressWithReport({
    schemaVersion: 1,
    updatedAt: 0,
    activeRuns: {},
    settledRuns: {},
    deletedRunIds: {},
    questionNotes: {},
    ...over,
  }).progress

const settledItem = (qid: number): SettledItem => ({
  questionId: qid,
  canonicalId: 1000 + qid,
  questionType: 'single_choice',
  selected: ['A'],
  correctOptionIds: ['A'],
  outcome: 'correct',
  earnedScore: 1,
  maxScore: 1,
  note: '',
  noteUpdatedAt: 0,
})
const settled = (id: string, settledAt: number): SettledRun => ({
  id,
  subjectCode: 'sub',
  title: 't',
  subtitle: 's',
  scopeKind: 'all',
  mode: 'exam',
  questionIds: [1],
  items: [settledItem(1)],
  totalScore: 1,
  maxScore: 1,
  correctCount: 1,
  omissionCount: 0,
  wrongCount: 0,
  skippedCount: 0,
  startedAt: 100,
  settledAt,
  updatedAt: 200,
})
const active = (id: string, updatedAt: number): ActiveRun => ({
  id,
  subjectCode: 'sub',
  title: 't',
  subtitle: 's',
  scopeKind: 'all',
  mode: 'study',
  questionIds: [1, 2, 3],
  currentIndex: 0,
  drafts: {},
  createdAt: 100,
  updatedAt,
})

describe('merge algebra regression', () => {
  it('does not synthesize derived timestamps for legacy drafts when merging a snapshot with itself', () => {
    const draft: DraftItem = { selected: ['A'], excluded: [], note: '旧版笔记', textAnswer: '', updatedAt: 100 }
    const a = base({
      schemaVersion: 2,
      activeRuns: { runA: { ...active('runA', 100), drafts: { 1: draft } } },
    })
    const aa = mergeProgress(a, a)
    expect(fp(aa)).toBe(fp(a))
  })

  it('drops orphaned restore markers so merge order does not matter', () => {
    const a = base({
      settledRuns: { r3: settled('r3', 100) },
      deletedRunIds: { r2: 500, r4: 300 },
      restoredRunIds: { r1: 600 },
    })
    const b = base({
      settledRuns: { r1: settled('r1', 100) },
      activeRuns: { r2: active('r2', 600), r3: active('r3', 700) },
      restoredRunIds: { r4: 700 },
    })
    const c = base({ deletedRunIds: { r1: 300, r3: 300, r4: 300 }, restoredRunIds: { r2: 600 } })
    const left = mergeProgress(mergeProgress(a, b), c)
    const right = mergeProgress(a, mergeProgress(b, c))
    expect(fp(left)).toBe(fp(right))
    expect(Object.keys(left.settledRuns)).toEqual(Object.keys(right.settledRuns))
  })

  it('merge is commutative, associative and idempotent on sanitized snapshots', () => {
    const failures: string[] = []
    for (let seed = 1; seed <= 300; seed++) {
      const a = makeProgress(seed)
      const b = makeProgress(seed * 7 + 1)
      const c = makeProgress(seed * 13 + 2)
      const ab = mergeProgress(a, b)
      const ba = mergeProgress(b, a)
      if (fp(ab) !== fp(ba)) failures.push(`seed ${seed}: non-commutative`)
      if (fp(mergeProgress(a, a)) !== fp(a)) failures.push(`seed ${seed}: not idempotent`)
      if (fp(mergeProgress(ab, c)) !== fp(mergeProgress(a, mergeProgress(b, c)))) {
        failures.push(`seed ${seed}: non-associative`)
      }
      if (failures.length > 12) break
    }
    expect(failures).toEqual([])
  })

  it('restore from backup over empty device is idempotent and non-lossy', () => {
    const failures: string[] = []
    for (let seed = 1; seed <= 150; seed++) {
      const backup = makeProgress(seed)
      const empty = sanitizeProgressWithReport({
        schemaVersion: backup.schemaVersion,
        updatedAt: 0,
        activeRuns: {},
        settledRuns: {},
        deletedRunIds: {},
        questionNotes: {},
      }).progress
      const r1 = restoreProgressFromBackup(empty, backup, 1000).progress
      const r2 = restoreProgressFromBackup(r1, backup, 2000).progress
      if (fp(mergeProgress(r1, empty)) !== fp(r1)) failures.push(`seed ${seed}: r1 not stable under merge w/ empty`)
      if (Object.keys(r2.activeRuns).length !== Object.keys(r1.activeRuns).length) {
        failures.push(
          `seed ${seed}: second restore changed active count ${Object.keys(r1.activeRuns).length} -> ${Object.keys(r2.activeRuns).length}`,
        )
      }
      if (failures.length > 12) break
    }
    expect(failures).toEqual([])
  })

  it('cloud clear up to cutoff removes only confirmed entries and is deterministic', () => {
    const failures: string[] = []
    for (let seed = 1; seed <= 200; seed++) {
      const p = makeProgress(seed)
      const cutoff = 400
      const cleared = clearProgressRecordsUpTo(p, { includeNotes: true, includeStarred: true }, cutoff).progress
      for (const run of Object.values(cleared.settledRuns)) {
        if (run.updatedAt <= cutoff && (p.deletedRunIds[run.id] ?? 0) < cutoff) {
          if ((p.restoredRunIds?.[run.id] ?? 0) <= cutoff)
            failures.push(`seed ${seed}: settled run ${run.id} not cleared`)
        }
      }
      const twice = clearProgressRecordsUpTo(cleared, { includeNotes: true, includeStarred: true }, cutoff).progress
      if (fp(twice) !== fp(cleared)) failures.push(`seed ${seed}: clear not idempotent`)
      if (failures.length > 12) break
    }
    expect(failures).toEqual([])
  })

  it('restoration supersedes older copies so tombstone/restore/note triples stay associative', () => {
    const run0 = settled('rx', 20)
    const noted: SettledRun = {
      ...run0,
      updatedAt: 100,
      items: [{ ...run0.items[0], reviewNote: 'A 端离线补写的批注', reviewNoteUpdatedAt: 100 }],
    }
    const a = base({ settledRuns: { rx: noted } })
    const b = base({ deletedRunIds: { rx: 90 } })
    const c = base({ settledRuns: { rx: { ...run0, updatedAt: 95 } }, restoredRunIds: { rx: 95 } })
    const results = [
      mergeProgress(mergeProgress(a, b), c),
      mergeProgress(a, mergeProgress(b, c)),
      mergeProgress(mergeProgress(a, c), b),
      mergeProgress(mergeProgress(b, c), a),
    ]
    for (const result of results) {
      expect(fp(result)).toBe(fp(results[0]))
      expect(result.settledRuns.rx).toBeDefined()
      expect(result.restoredRunIds).toEqual({ rx: 95 })
      expect(result.settledRuns.rx.items[0].reviewNote).toBeUndefined()
    }
  })

  it('newer restoration wins exclusively while equal restorations still merge field-wise', () => {
    const runA = settled('rx', 20)
    const notedA: SettledRun = {
      ...runA,
      updatedAt: 96,
      items: [{ ...runA.items[0], reviewNote: 'A 批注', reviewNoteUpdatedAt: 96 }],
    }
    const notedB: SettledRun = {
      ...runA,
      updatedAt: 97,
      items: [{ ...runA.items[0], reviewNote: 'B 批注', reviewNoteUpdatedAt: 97 }],
    }
    const older = base({ settledRuns: { rx: notedA }, restoredRunIds: { rx: 95 } })
    const newer = base({ settledRuns: { rx: notedB }, restoredRunIds: { rx: 100 } })
    const merged = mergeProgress(older, newer)
    expect(fp(merged)).toBe(fp(mergeProgress(newer, older)))
    expect(merged.settledRuns.rx.items[0].reviewNote).toBe('B 批注')
    expect(merged.restoredRunIds).toEqual({ rx: 100 })

    const twin = base({ settledRuns: { rx: notedA }, restoredRunIds: { rx: 100 } })
    const twinMerged = mergeProgress(twin, newer)
    expect(fp(twinMerged)).toBe(fp(mergeProgress(newer, twin)))
    expect(twinMerged.settledRuns.rx.items[0].reviewNote).toBe('B 批注')
    expect(twinMerged.restoredRunIds).toEqual({ rx: 100 })
  })

  it('merge stays associative across randomized tombstone/restoration triples', () => {
    const rnd = mulberry32(20261217)
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)]
    const randomSnapshot = (): SyncableProgress => {
      const t = 1000 + Math.floor(rnd() * 5)
      const settledRuns: Record<string, SettledRun> = {}
      const deletedRunIds: Record<string, number> = {}
      const restoredRunIds: Record<string, number> = {}
      for (const id of ['r1', 'r2']) {
        if (rnd() < 0.5) {
          const template = settled(id, 20 + Math.floor(rnd() * 20))
          const note = pick(['', '补记A', '补记B'])
          const run: SettledRun = {
            ...template,
            updatedAt: t + Math.floor(rnd() * 60),
            items: [
              {
                ...template.items[0],
                ...(note ? { reviewNote: note, reviewNoteUpdatedAt: t + Math.floor(rnd() * 60) } : {}),
              },
            ],
          }
          settledRuns[id] = run
          if (rnd() < 0.3) restoredRunIds[id] = t + Math.floor(rnd() * 80)
        }
        if (rnd() < 0.3) deletedRunIds[id] = t + Math.floor(rnd() * 100)
      }
      return base({
        settledRuns,
        deletedRunIds,
        ...(Object.keys(restoredRunIds).length ? { restoredRunIds } : {}),
      })
    }
    const failures: string[] = []
    for (let i = 0; i < 120; i++) {
      const a = randomSnapshot()
      const b = randomSnapshot()
      const c = randomSnapshot()
      if (fp(mergeProgress(mergeProgress(a, b), c)) !== fp(mergeProgress(a, mergeProgress(b, c)))) {
        failures.push(`triple ${i}`)
      }
      if (failures.length > 5) break
    }
    expect(failures).toEqual([])
  })

  it('preserves newer live runs symmetrically against an older tombstone in both merge directions', () => {
    const tombstoneSide = base({ deletedRunIds: { r: 300, draft: 300 } })
    const settledRun: SettledRun = { ...settled('r', 200), updatedAt: 500 }
    const newerSide = base({
      settledRuns: { r: settledRun },
      activeRuns: { draft: active('draft', 500) },
    })

    const forward = mergeProgressWithTombstoneProtection(tombstoneSide, newerSide)
    const backward = mergeProgressWithTombstoneProtection(newerSide, tombstoneSide)
    expect(fp(forward)).toBe(fp(backward))
    expect(forward.settledRuns.r).toEqual(settledRun)
    expect(forward.restoredRunIds?.r).toBe(301)
    expect(Object.values(forward.activeRuns)).toHaveLength(1)
    expect(Object.values(forward.activeRuns)[0]?.id).not.toBe('draft')
    expect(forward.activeRuns.draft).toBeUndefined()
  })

  it('converges tombstone-restored active drafts under one stable identity and merges same-lineage copies', () => {
    const draftA: ActiveRun = {
      ...active('draft', 500),
      drafts: { 1: { selected: ['A'], excluded: [], note: 'A 端', updatedAt: 500 } },
    }
    const draftB: ActiveRun = {
      ...active('draft', 600),
      drafts: { 1: { selected: ['B'], excluded: [], note: 'B 端', updatedAt: 600 } },
    }
    const tombstone = (at: number) => base({ deletedRunIds: { draft: at } })

    const deviceA = mergeProgressWithTombstoneProtection(base({ activeRuns: { draft: draftA } }), tombstone(50))
    const deviceB = mergeProgressWithTombstoneProtection(base({ activeRuns: { draft: draftB } }), tombstone(60))
    expect(Object.keys(deviceA.activeRuns)).toEqual(['draft-restored'])
    expect(Object.keys(deviceB.activeRuns)).toEqual(['draft-restored'])

    const converged = mergeProgressWithTombstoneProtection(deviceA, deviceB)
    expect(Object.keys(converged.activeRuns)).toEqual(['draft-restored'])
    expect(converged.activeRuns['draft-restored']).toMatchObject({
      id: 'draft-restored',
      updatedAt: 600,
      drafts: { 1: { selected: ['B'], note: 'B 端', updatedAt: 600 } },
    })
    expect(fp(mergeProgressWithTombstoneProtection(converged, converged))).toBe(fp(converged))

    const collided = preserveNewerLocalRunsAgainstTombstones(
      base({
        activeRuns: {
          draft: draftA,
          'draft-restored': {
            ...active('draft-restored', 450),
            drafts: { 1: { selected: ['C'], excluded: [], note: '旧恢复副本', updatedAt: 450 } },
          },
        },
      }),
      tombstone(50),
    )
    expect(Object.keys(collided.activeRuns)).toEqual(['draft-restored'])
    expect(collided.activeRuns['draft-restored'].drafts[1]).toMatchObject({
      selected: ['A'],
      note: 'A 端',
      updatedAt: 500,
    })

    // A direct skip over both tombstoned names must land on the same generation as
    // remapping the draft one collision at a time.
    const nestedTombstone = base({ deletedRunIds: { draft: 60, 'draft-restored': 60 } })
    const directNested = mergeProgressWithTombstoneProtection(base({ activeRuns: { draft: draftA } }), nestedTombstone)
    const stepwiseNested = mergeProgressWithTombstoneProtection(deviceA, nestedTombstone)
    expect(Object.keys(directNested.activeRuns)).toEqual(['draft-restored-2'])
    expect(fp(stepwiseNested)).toBe(fp(directNested))
  })

  it('keeps tombstone-protected settled conflicts associative across merge orders', () => {
    const tombstone = base({ deletedRunIds: { r: 30 } })
    const earlier = base({ settledRuns: { r: { ...settled('r', 20), updatedAt: 20 } } })
    const later = base({ settledRuns: { r: { ...settled('r', 40), updatedAt: 40 } } })
    const results = [
      mergeProgressWithTombstoneProtection(mergeProgressWithTombstoneProtection(tombstone, earlier), later),
      mergeProgressWithTombstoneProtection(tombstone, mergeProgressWithTombstoneProtection(earlier, later)),
      mergeProgressWithTombstoneProtection(mergeProgressWithTombstoneProtection(tombstone, later), earlier),
      mergeProgressWithTombstoneProtection(later, mergeProgressWithTombstoneProtection(tombstone, earlier)),
    ]

    for (const result of results) {
      expect(fp(result)).toBe(fp(results[0]))
      expect(result.settledRuns.r?.settledAt).toBe(40)
      expect(result.settledRuns.r?.updatedAt).toBe(40)
      expect(result.restoredRunIds).toEqual({ r: 31 })
    }
    expect(fp(mergeProgressWithTombstoneProtection(results[0], results[0]))).toBe(fp(results[0]))
    expect(fp(mergeProgressWithTombstoneProtection(earlier, tombstone))).toBe(
      fp(mergeProgressWithTombstoneProtection(tombstone, earlier)),
    )
  })

  it('prefers newer conflict time before lifecycle class so mixed subjective/objective triples stay associative', () => {
    const tombstone = base({ deletedRunIds: { r: 30 } })
    const subjectiveRun: SettledRun = {
      ...settled('r', 20),
      items: [
        {
          ...settledItem(1),
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          textAnswer: '',
        },
      ],
      totalScore: 0,
      maxScore: 4,
      correctCount: 0,
      skippedCount: 1,
      pendingCount: 1,
      updatedAt: 20,
    }
    const earlierSubjective = base({ settledRuns: { r: subjectiveRun } })
    const laterObjective = base({ settledRuns: { r: { ...settled('r', 40), updatedAt: 40 } } })

    const left = mergeProgressWithTombstoneProtection(
      mergeProgressWithTombstoneProtection(tombstone, earlierSubjective),
      laterObjective,
    )
    const right = mergeProgressWithTombstoneProtection(
      tombstone,
      mergeProgressWithTombstoneProtection(earlierSubjective, laterObjective),
    )
    expect(fp(left)).toBe(fp(right))
    expect(left.settledRuns.r?.settledAt).toBe(40)
    expect(left.settledRuns.r?.items[0].questionType).toBe('single_choice')
    expect(left.restoredRunIds).toEqual({ r: 31 })
  })

  it('restores ordinary backups without current-time authority so newer remote edits survive sync', () => {
    const backup = base({
      updatedAt: 100,
      settledRuns: { r: settled('r', 200) },
      activeRuns: { draft: active('draft', 100) },
      questionNotes: { '1001': { canonicalId: 1001, text: '旧备份笔记', updatedAt: 100 } },
      starredQuestions: { '1001': { canonicalId: 1001, starred: true, updatedAt: 100 } },
    })
    const restored = restoreProgressFromBackup(base({}), backup, 5000).progress
    expect(restored.restoredRunIds).toBeUndefined()
    expect(restored.activeRuns.draft?.backupRestoreAt).toBeUndefined()
    expect(restored.settledRuns.r?.updatedAt).toBe(200)
    expect(restored.questionNotes['1001']?.updatedAt).toBe(100)
    expect(restored.starredQuestions?.['1001']?.updatedAt).toBe(100)
    expect(restored.updatedAt).toBeLessThan(5000)

    const remoteEdited = base({
      updatedAt: 6000,
      settledRuns: {
        r: {
          ...settled('r', 200),
          updatedAt: 6000,
          items: [{ ...settled('r', 200).items[0], reviewNote: 'B 新复盘', reviewNoteUpdatedAt: 6000 }],
        },
      },
      activeRuns: {
        draft: {
          ...active('draft', 6000),
          drafts: { 1: { selected: ['A'], excluded: [], note: 'B 新草稿', updatedAt: 6000 } },
        },
      },
      questionNotes: { '1001': { canonicalId: 1001, text: 'B 新笔记', updatedAt: 6000 } },
      starredQuestions: { '1001': { canonicalId: 1001, starred: false, updatedAt: 6000 } },
    })

    const left = mergeProgressWithTombstoneProtection(restored, remoteEdited)
    const right = mergeProgressWithTombstoneProtection(remoteEdited, restored)
    expect(fp(left)).toBe(fp(right))
    expect(left.settledRuns.r?.items[0].reviewNote).toBe('B 新复盘')
    expect(left.activeRuns.draft?.drafts[1]?.note).toBe('B 新草稿')
    expect(left.questionNotes['1001']?.text).toBe('B 新笔记')
    expect(left.starredQuestions?.['1001']?.starred).toBe(false)
  })

  it('keeps clean backup restore marker-free while reviving explicit restores over local abandonment (H4-1)', () => {
    const empty = {
      schemaVersion: 2 as const,
      updatedAt: 1000,
      activeRuns: {},
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
    }
    const backup = {
      ...empty,
      activeRuns: {
        r1: {
          id: 'r1',
          subjectCode: 'sub',
          title: 't',
          subtitle: 's',
          scopeKind: 'all' as const,
          mode: 'study' as const,
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 100,
          updatedAt: 150,
        },
      },
    }
    const withActive = {
      ...empty,
      activeRuns: { r1: backup.activeRuns.r1 },
    }
    const abandonedOld = abandonActiveRun(withActive, 'r1', 200)
    expect(getAbandonedActiveAt(abandonedOld.appliedCloudClears, 'r1')).toBe(200)

    // Clean device imports an ordinary backup without fabricating restore authority.
    const cleanRestored = restoreProgressFromBackup(empty, backup, 500)
    expect(cleanRestored.progress.activeRuns.r1?.backupRestoreAt).toBeUndefined()
    expect(cleanRestored.progress.restoredRunIds).toBeUndefined()
    const mergedWithOldAbandon = mergeProgress(cleanRestored.progress, abandonedOld)
    // Abandonment at 200 is newer than the imported draft (updatedAt 150).
    expect(mergedWithOldAbandon.activeRuns.r1).toBeUndefined()

    // Explicit restore over a device that already applied abandonment revives under a fresh id.
    const revived = restoreProgressFromBackup(abandonedOld, backup, 500)
    expect(revived.restoredActiveCount).toBe(1)
    expect(revived.progress.activeRuns.r1).toBeUndefined()
    const revivedId = Object.keys(revived.progress.activeRuns)[0]
    expect(revivedId).toBeTruthy()
    const mergedWithAbandon = mergeProgress(abandonedOld, revived.progress)
    const survivingId = Object.keys(mergedWithAbandon.activeRuns)[0]
    expect(survivingId).toBeTruthy()
    expect(survivingId).not.toBe('r1')

    const abandonedNew = abandonActiveRun(
      { ...mergedWithAbandon, activeRuns: { [survivingId]: mergedWithAbandon.activeRuns[survivingId] } },
      survivingId,
      900,
    )
    expect(abandonedNew.activeRuns[survivingId]).toBeUndefined()
  })

  it('drops stale subjective grade when winning textAnswer changes and resolves currentIndex independently (H4-2, H4-3)', () => {
    const baseRun: ActiveRun = {
      id: 'subj-1',
      subjectCode: 'sub',
      title: 't',
      subtitle: 's',
      scopeKind: 'all',
      mode: 'study',
      questionIds: [1, 2],
      currentIndex: 0,
      drafts: {
        1: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '旧答案',
          textAnswerUpdatedAt: 100,
          gradingStatus: 'self',
          rubricScores: { r1: 1 },
          selfGradedAt: 150,
          updatedAt: 200,
        },
      },
      createdAt: 100,
      updatedAt: 200,
    }
    const newerTextRun: ActiveRun = {
      ...baseRun,
      mode: 'exam',
      currentIndex: 1,
      drafts: {
        1: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '新答案',
          textAnswerUpdatedAt: 300,
          updatedAt: 200,
        },
      },
    }
    const pA: SyncableProgress = {
      schemaVersion: 2,
      updatedAt: 200,
      activeRuns: { 'subj-1': baseRun },
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
    }
    const pB: SyncableProgress = {
      ...pA,
      activeRuns: { 'subj-1': newerTextRun },
    }
    const mergedAB = mergeProgress(pA, pB)
    const mergedBA = mergeProgress(pB, pA)
    expect(mergedAB.activeRuns['subj-1']?.drafts[1]?.textAnswer).toBe('新答案')
    expect(mergedAB.activeRuns['subj-1']?.drafts[1]?.rubricScores).toBeUndefined()
    expect(mergedAB.activeRuns['subj-1']?.drafts[1]?.gradingStatus).toBeUndefined()
    expect(mergedAB.activeRuns['subj-1']?.currentIndex).toBe(mergedBA.activeRuns['subj-1']?.currentIndex)
  })

  it('preserves effectiveRestoreAt on live settled restore (H5), rejects future timestamps (M6), and caps otherAnswers (L5)', () => {
    const existing = makeSettled(makeRng(7), 'live-r', true)
    existing.updatedAt = 2000
    const local: SyncableProgress = {
      schemaVersion: 2,
      updatedAt: 2000,
      activeRuns: {},
      settledRuns: { 'live-r': existing },
      deletedRunIds: {},
      restoredRunIds: { 'live-r': 2000 },
      questionNotes: {},
    }
    const backupRun: SettledRun = {
      ...existing,
      updatedAt: 3000,
      items: [
        {
          ...existing.items[0],
          reviewNote: '备份补充复盘',
          reviewNoteUpdatedAt: 3000,
        },
        ...existing.items.slice(1),
      ],
    }
    const backup: SyncableProgress = {
      ...local,
      restoredRunIds: undefined,
      settledRuns: { 'live-r': backupRun },
    }
    const restored = restoreProgressFromBackup(local, backup, 5000)
    expect(restored.progress.settledRuns['live-r']?.items[0].reviewNote).toBe('备份补充复盘')
    expect(restored.progress.restoredRunIds?.['live-r']).toBe(2000)

    const overflowTs = 8_640_000_000_000_000
    expect(isValidBeijingTimestamp(overflowTs)).toBe(false)

    const manyOthers = Array.from({ length: MAX_OTHER_ANSWERS + 10 }, (_, i) => ({
      text: `ans-${i}`,
      updatedAt: i + 1,
    }))
    const sanitized = sanitizeProgressWithReport({
      schemaVersion: 2,
      updatedAt: 5000,
      activeRuns: {},
      settledRuns: {
        'live-r': {
          ...existing,
          items: [
            {
              ...existing.items[0],
              questionType: 'short_answer',
              otherAnswers: manyOthers,
            },
          ],
        },
      },
      deletedRunIds: {},
      questionNotes: {
        '101': { canonicalId: 101, text: 'overflow', updatedAt: overflowTs },
      },
    })
    expect(sanitized.progress.questionNotes['101']).toBeUndefined()
    expect((sanitized.progress.settledRuns['live-r']?.items[0].otherAnswers ?? []).length).toBeLessThanOrEqual(
      MAX_OTHER_ANSWERS,
    )
  })
})
