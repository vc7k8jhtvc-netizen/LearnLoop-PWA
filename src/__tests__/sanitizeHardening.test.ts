import { describe, expect, it } from 'vitest'
import { applyChangeTextAnswer, applyDraftPatch } from '../hooks/progress/activeRunMutations'
import { isSafeDataImagePath } from '../lib/dataContract.mjs'
import { promotePostClearLocalRecords } from '../lib/githubSync/postClearPromote'
import { createEmptyProgress, restoreProgressFromBackup, sanitizeProgressWithReport } from '../lib/merge'
import { MAX_TEXT_ANSWER_LEN, validateActiveRun, validateSettledRun } from '../lib/sanitize/validateRuns'
import { DEFAULT_LOCAL_SETTINGS, sanitizeSettingsForStorage } from '../lib/storageSettings'
import { buildHistorySummary } from '../lib/historyDiagnostics/summary'
import { getSettledRunAvailability } from '../lib/settledRunAvailability'
import type { QuestionNoteRecord, SettledRun, SyncableProgress } from '../types'

type Raw = Record<string, unknown>

function activeRaw(overrides: Raw = {}): Raw {
  return {
    id: 'act-1',
    subjectCode: 'fire_technical',
    title: '练习',
    subtitle: '共 2 题',
    scopeKind: 'annual',
    mode: 'study',
    questionIds: [11, 12],
    currentIndex: 0,
    drafts: {},
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

function draftRaw(overrides: Raw = {}): Raw {
  return { selected: [], excluded: [], note: '', updatedAt: 1000, ...overrides }
}

function objectiveItemRaw(overrides: Raw = {}): Raw {
  return {
    questionId: 11,
    canonicalId: 11,
    questionType: 'single_choice',
    selected: ['A'],
    correctOptionIds: ['A'],
    outcome: 'correct',
    earnedScore: 1,
    maxScore: 1,
    note: '',
    noteUpdatedAt: 0,
    ...overrides,
  }
}

function subjectiveItemRaw(overrides: Raw = {}): Raw {
  return {
    questionId: 21,
    canonicalId: 21,
    questionType: 'short_answer',
    selected: [],
    correctOptionIds: [],
    gradingStatus: 'pending',
    outcome: 'skipped',
    earnedScore: 0,
    maxScore: 4,
    note: '',
    noteUpdatedAt: 0,
    textAnswer: '作答',
    ...overrides,
  }
}

function settledRaw(items: Raw[], overrides: Raw = {}): Raw {
  const counts = { correct: 0, omission: 0, wrong: 0, skipped: 0 }
  for (const item of items) counts[item.outcome as keyof typeof counts] += 1
  return {
    id: 'run-1',
    subjectCode: 'fire_technical',
    title: '真题',
    subtitle: `共 ${items.length} 题`,
    scopeKind: 'annual',
    mode: 'exam',
    questionIds: items.map((item) => item.questionId),
    items,
    totalScore: items.reduce((sum, item) => sum + (item.earnedScore as number), 0),
    maxScore: items.reduce((sum, item) => sum + (item.maxScore as number), 0),
    correctCount: counts.correct,
    omissionCount: counts.omission,
    wrongCount: counts.wrong,
    skippedCount: counts.skipped,
    startedAt: 1000,
    settledAt: 2000,
    updatedAt: 2000,
    ...overrides,
  }
}

function note(canonicalId: number, text: string, updatedAt: number): QuestionNoteRecord {
  return { canonicalId, text, updatedAt }
}

describe('isSafeDataImagePath', () => {
  it.each([
    'data/images/fire_case/2022-C4.webp',
    './data/images/fire_technical/2021_q10_stem.png',
    'data/images/a.SVG',
  ])('accepts bundled image path %s', (path) => {
    expect(isSafeDataImagePath(path)).toBe(true)
  })

  it.each<unknown>([
    '../data/images/a.webp',
    'data/images/../secret.webp',
    'data/images/a/../../index.webp',
    'https://evil.example/a.webp',
    '//evil.example/a.webp',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'data/manifest.json',
    'index.html',
    'data/images/a.exe',
    'data/images/a.webp?x=1',
    'data/images/a.webp#x',
    'data\\images\\a.webp',
    ' data/images/a.webp',
    'data/images/',
    '',
    1,
    null,
    undefined,
  ])('rejects %s', (value) => {
    expect(isSafeDataImagePath(value)).toBe(false)
  })
})

describe('validateActiveRun hardening', () => {
  it('accepts a baseline run and normalizes draft fields', () => {
    const run = validateActiveRun(
      'act-1',
      activeRaw({
        elapsedMs: 0,
        drafts: { '11': draftRaw({ textAnswer: 'a\r\nb', aiComment: '   ', selected: [' A ', 'A', ''] }) },
      }),
    )
    expect(run).not.toBeNull()
    expect(run).not.toHaveProperty('elapsedMs')
    expect(run!.drafts[11]?.textAnswer).toBe('a\nb')
    expect(run!.drafts[11]?.selected).toEqual(['A'])
    expect(run!.drafts[11]).not.toHaveProperty('aiComment')
  })

  it('rejects a run stored under a different key', () => {
    expect(validateActiveRun('other', activeRaw())).toBeNull()
  })

  it.each<[string, Raw]>([
    ['unknown scope', { scopeKind: 'hack' }],
    ['unknown mode', { mode: 'speedrun' }],
    ['duplicate question ids', { questionIds: [11, 11] }],
    ['empty question ids', { questionIds: [] }],
    ['current index out of range', { currentIndex: 2 }],
    ['fractional current index', { currentIndex: 0.5 }],
    ['negative elapsed time', { elapsedMs: -1 }],
    ['non-finite timer limit', { timerLimitSec: Number.POSITIVE_INFINITY }],
    ['drafts as array', { drafts: [] }],
    ['draft for unknown question', { drafts: { '99': draftRaw() } }],
    ['non-canonical draft key', { drafts: { '011': draftRaw() } }],
    ['oversized text answer', { drafts: { '11': draftRaw({ textAnswer: 'x'.repeat(50_001) }) } }],
    ['non half-step score override', { drafts: { '11': draftRaw({ manualScoreOverride: 0.3 }) } }],
    ['score override above cap', { drafts: { '11': draftRaw({ manualScoreOverride: 200.5 }) } }],
    ['unknown grading status', { drafts: { '11': draftRaw({ gradingStatus: 'teacher' }) } }],
    ['invalid rubric value', { drafts: { '11': draftRaw({ rubricScores: { r1: 0.7 } }) } }],
    ['prototype key in rubric', { drafts: { '11': draftRaw({ rubricScores: JSON.parse('{"__proto__":1}') }) } }],
    ['oversized AI comment', { drafts: { '11': draftRaw({ aiComment: 'x'.repeat(4001) }) } }],
    ['invalid self-graded timestamp', { drafts: { '11': draftRaw({ selfGradedAt: -1 }) } }],
  ])('rejects %s', (_label, overrides) => {
    expect(validateActiveRun('act-1', activeRaw(overrides))).toBeNull()
  })
})

describe('validateSettledRun hardening', () => {
  it('accepts an objective run and canonicalizes selected options', () => {
    const run = validateSettledRun('run-1', settledRaw([objectiveItemRaw({ selected: [' A ', 'A'] })]))
    expect(run).not.toBeNull()
    expect(run!.items[0]?.selected).toEqual(['A'])
    expect(run).not.toHaveProperty('pendingCount')
  })

  it('accepts a pending subjective run and derives pendingCount', () => {
    const run = validateSettledRun('run-1', settledRaw([subjectiveItemRaw({ textAnswer: 'a\r\nb' })]))
    expect(run?.pendingCount).toBe(1)
    expect(run?.items[0]?.textAnswer).toBe('a\nb')
    expect(run?.items[0]?.gradingStatus).toBe('pending')
  })

  it('accepts a self-graded partial subjective score', () => {
    const item = subjectiveItemRaw({
      gradingStatus: 'self',
      outcome: 'omission',
      earnedScore: 2.5,
      manualScoreOverride: 2.5,
    })
    const run = validateSettledRun('run-1', settledRaw([item]))
    expect(run?.items[0]).toMatchObject({ outcome: 'omission', earnedScore: 2.5, manualScoreOverride: 2.5 })
  })

  it('accepts consistent rubric-derived subjective scores and legacy items without rubric snapshots', () => {
    const rubricItem = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1, r2: 0.5 },
      outcome: 'omission',
      earnedScore: 3,
    })
    expect(validateSettledRun('run-1', settledRaw([rubricItem]))?.items[0]).toMatchObject({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1, r2: 0.5 },
      earnedScore: 3,
    })

    const fullRubricItem = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1, r2: 1 },
      outcome: 'correct',
      earnedScore: 4,
    })
    expect(validateSettledRun('run-1', settledRaw([fullRubricItem]))).not.toBeNull()

    const manualOverrideItem = subjectiveItemRaw({
      gradingStatus: 'self',
      rubricScores: { r1: 0, r2: 0 },
      manualScoreOverride: 2.5,
      outcome: 'omission',
      earnedScore: 2.5,
    })
    expect(validateSettledRun('run-1', settledRaw([manualOverrideItem]))).not.toBeNull()

    const legacyItem = subjectiveItemRaw({
      gradingStatus: 'self',
      outcome: 'omission',
      earnedScore: 3,
    })
    expect(validateSettledRun('run-1', settledRaw([legacyItem]))).not.toBeNull()
  })

  it('accepts legacy partial all-1 rubric snapshots while keeping invalid zero-hit boundaries', () => {
    // Legacy AI receipts only stored hit items; missing rubric items were scored as 0.
    const legacyPartial = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1 },
      outcome: 'omission',
      earnedScore: 3,
      maxScore: 6,
    })
    const run = validateSettledRun('run-1', settledRaw([legacyPartial], { maxScore: 6, totalScore: 3 }))
    expect(run?.items[0]).toMatchObject({
      rubricScores: { r1: 1 },
      earnedScore: 3,
      maxScore: 6,
    })

    const allFullButPartial = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1, r2: 1 },
      outcome: 'omission',
      earnedScore: 2,
    })
    expect(validateSettledRun('run-1', settledRaw([allFullButPartial]))).not.toBeNull()

    const zeroEarned = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1 },
      outcome: 'wrong',
      earnedScore: 0,
    })
    expect(validateSettledRun('run-1', settledRaw([zeroEarned]))).toBeNull()

    const overMax = subjectiveItemRaw({
      gradingStatus: 'ai_assisted',
      rubricScores: { r1: 1 },
      outcome: 'correct',
      earnedScore: 4,
      maxScore: 6,
    })
    expect(validateSettledRun('run-1', settledRaw([overMax], { maxScore: 6, totalScore: 4 }))).toBeNull()
  })

  it('drops malformed optional annotations without discarding the item and reports metadata loss', () => {
    const item = objectiveItemRaw({
      outcome: 'wrong',
      selected: ['B'],
      earnedScore: 0,
      reviewNote: '',
      mistakeAnnotation: { reasons: ['not-a-reason'], note: '', updatedAt: 1 },
    })
    const run = validateSettledRun('run-1', settledRaw([item]))
    expect(run?.items).toHaveLength(1)
    expect(run?.items[0]).not.toHaveProperty('mistakeAnnotation')
    expect(run?.items[0]).not.toHaveProperty('reviewNote')

    const report = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { 'run-1': settledRaw([item]) },
    })
    expect(report.droppedSettledRuns).toBe(0)
    expect(report.droppedMeta).toBe(1)
    expect(report.progress.settledRuns['run-1']?.items).toHaveLength(1)
  })

  it.each<[string, () => Raw]>([
    ['count mismatch', () => settledRaw([objectiveItemRaw()], { correctCount: 0, wrongCount: 1 })],
    ['total score mismatch', () => settledRaw([objectiveItemRaw()], { totalScore: 0.5 })],
    ['item outside question ids', () => settledRaw([objectiveItemRaw()], { questionIds: [12] })],
    ['duplicate items', () => settledRaw([objectiveItemRaw(), objectiveItemRaw()], { questionIds: [11, 12] })],
    ['item count differs from question ids', () => settledRaw([objectiveItemRaw()], { questionIds: [11, 12] })],
    ['outcome inconsistent with score', () => settledRaw([objectiveItemRaw({ earnedScore: 0 })])],
    ['skipped objective with selection', () => settledRaw([objectiveItemRaw({ outcome: 'skipped', earnedScore: 0 })])],
    ['negative earned score', () => settledRaw([objectiveItemRaw({ outcome: 'wrong', earnedScore: -1 })])],
    ['objective item with subjective status', () => settledRaw([objectiveItemRaw({ gradingStatus: 'pending' })])],
    ['objective item without answer key', () => settledRaw([objectiveItemRaw({ correctOptionIds: [' '] })])],
    ['unknown question type', () => settledRaw([objectiveItemRaw({ questionType: 'essay' })])],
    ['pending subjective with graded outcome', () => settledRaw([subjectiveItemRaw({ outcome: 'wrong' })])],
    ['subjective item with selections', () => settledRaw([subjectiveItemRaw({ selected: ['A'] })])],
    [
      'subjective non half-step score',
      () => settledRaw([subjectiveItemRaw({ gradingStatus: 'self', outcome: 'omission', earnedScore: 1.3 })]),
    ],
    [
      'score override above max',
      () =>
        settledRaw([
          subjectiveItemRaw({ gradingStatus: 'self', outcome: 'omission', earnedScore: 2, manualScoreOverride: 4.5 }),
        ]),
    ],
    ['pendingCount mismatch', () => settledRaw([subjectiveItemRaw()], { pendingCount: 0 })],
    ['out-of-range settledAt', () => settledRaw([objectiveItemRaw()], { settledAt: 8_640_000_000_000_000 })],
    [
      'zero rubric hits but positive score',
      () =>
        settledRaw([
          subjectiveItemRaw({
            gradingStatus: 'self',
            rubricScores: { r1: 0, r2: 0 },
            outcome: 'omission',
            earnedScore: 1,
          }),
        ]),
    ],
    [
      'missing rubric hit but full score',
      () =>
        settledRaw([
          subjectiveItemRaw({
            gradingStatus: 'self',
            rubricScores: { r1: 1, r2: 0 },
            outcome: 'correct',
            earnedScore: 4,
          }),
        ]),
    ],
    [
      'full rubric hit but zero score',
      () =>
        settledRaw([
          subjectiveItemRaw({
            gradingStatus: 'self',
            rubricScores: { r1: 1, r2: 0 },
            outcome: 'wrong',
            earnedScore: 0,
          }),
        ]),
    ],
  ])('rejects %s', (_label, build) => {
    expect(validateSettledRun('run-1', build())).toBeNull()
  })
})

describe('restoreProgressFromBackup hardening', () => {
  it('skips prototype keys, blank and unchanged notes while restoring changed notes', () => {
    const current = createEmptyProgress()
    current.questionNotes = { q1: note(1, 'same', 100), q2: note(2, 'old', 100) }
    const imported = createEmptyProgress()
    imported.questionNotes = JSON.parse(
      '{"__proto__":{"canonicalId":9,"text":"evil","updatedAt":1},' +
        '"q1":{"canonicalId":1,"text":" same ","updatedAt":200},' +
        '"q2":{"canonicalId":2,"text":"new","updatedAt":300},' +
        '"q3":{"canonicalId":3,"text":"   ","updatedAt":300}}',
    ) as SyncableProgress['questionNotes']

    const report = restoreProgressFromBackup(current, imported, 5000)
    expect(report.importedNoteCount).toBe(1)
    expect(report.restoredNoteCount).toBe(1)
    expect(report.skippedNoteCount).toBe(2)
    expect(report.progress.questionNotes.q2?.text).toBe('new')
    expect(Object.prototype.hasOwnProperty.call(report.progress.questionNotes, '__proto__')).toBe(false)
    expect(({} as Record<string, unknown>).text).toBeUndefined()
  })

  it('restores only starred records that are not already starred locally', () => {
    const current = createEmptyProgress()
    current.starredQuestions = { s1: { canonicalId: 1, starred: true, updatedAt: 100 } }
    current.starredTables = { 't-1': { tableId: 't-1', starred: false, updatedAt: 100 } }
    const imported = createEmptyProgress()
    imported.starredQuestions = {
      s1: { canonicalId: 1, starred: true, updatedAt: 50 },
      s2: { canonicalId: 2, starred: false, updatedAt: 50 },
      s3: { canonicalId: 3, starred: true, updatedAt: 50 },
    }
    imported.starredTables = { 't-1': { tableId: 't-1', starred: true, updatedAt: 50 } }

    const report = restoreProgressFromBackup(current, imported, 5000)
    expect(report.restoredStarredCount).toBe(2)
    expect(report.skippedStarredCount).toBe(2)
    expect(report.progress.starredQuestions?.s3?.starred).toBe(true)
    expect(report.progress.starredTables?.['t-1']).toMatchObject({ starred: true, updatedAt: 5000 })
  })

  it('revives a tombstoned settled run under a fresh id and skips identical re-imports', () => {
    const settled = validateSettledRun('run-1', settledRaw([objectiveItemRaw()]))
    expect(settled).not.toBeNull()
    const current = createEmptyProgress()
    current.deletedRunIds = { 'run-1': 3000 }
    const imported = createEmptyProgress()
    imported.settledRuns = { 'run-1': settled! }

    const report = restoreProgressFromBackup(current, imported, 5000)
    expect(report.restoredSettledCount).toBe(1)
    expect(report.importedSettledCount).toBe(0)
    expect(report.progress.settledRuns['run-1-restored-5000']?.id).toBe('run-1-restored-5000')

    const again = restoreProgressFromBackup(report.progress, imported, 6000)
    expect(again.skippedSettledCount).toBe(1)
    expect(again.restoredSettledCount).toBe(0)
  })

  it('skips identical active runs and renames colliding ids', () => {
    const run = validateActiveRun('act-1', activeRaw())
    expect(run).not.toBeNull()
    const current = createEmptyProgress()
    current.activeRuns = { 'act-1': run! }

    const changed = restoreProgressFromBackup(
      current,
      { ...createEmptyProgress(), activeRuns: { 'act-1': { ...run!, currentIndex: 1 } } },
      5000,
    )
    expect(changed.restoredActiveCount).toBe(1)
    expect(changed.skippedActiveCount).toBe(0)

    const identical = restoreProgressFromBackup(
      current,
      { ...createEmptyProgress(), activeRuns: { 'act-1': run! } },
      5000,
    )
    expect(identical.skippedActiveCount).toBe(1)
    expect(identical.restoredActiveCount).toBe(0)
  })
})

describe('promotePostClearLocalRecords hardening', () => {
  const scopeAll = { includeNotes: true, includeStarred: true }

  it('returns the original object when nothing needs promotion', () => {
    const local: SyncableProgress = { ...createEmptyProgress(), questionNotes: { k: note(1, 'x', 6000) } }
    expect(promotePostClearLocalRecords(local, createEmptyProgress(), 5000, scopeAll)).toBe(local)
    const remote: SyncableProgress = { ...createEmptyProgress(), questionNotes: { k: note(1, '', 9000) } }
    expect(promotePostClearLocalRecords(local, remote, 5000, { includeStarred: true })).toBe(local)
    expect(promotePostClearLocalRecords(local, remote, 5000, { includeNotes: true, notesRequestedAt: 7000 })).toBe(
      local,
    )
  })

  it('promotes only notes edited after the clear request above a clock-skewed remote tombstone', () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      questionNotes: { fresh: note(1, 'new', 6000), stale: note(2, 'old', 4000), same: note(3, 'kept', 6000) },
    }
    const remote: SyncableProgress = {
      ...createEmptyProgress(),
      questionNotes: { fresh: note(1, '', 9000), stale: note(2, '', 9000), same: note(3, '', 9000) },
    }
    const beforeRequest: SyncableProgress = { ...createEmptyProgress(), questionNotes: { same: note(3, 'kept', 6000) } }

    const promoted = promotePostClearLocalRecords(local, remote, 5000, scopeAll, beforeRequest)
    expect(promoted.questionNotes.fresh?.updatedAt).toBe(9001)
    expect(promoted.questionNotes.stale?.updatedAt).toBe(4000)
    expect(promoted.questionNotes.same?.updatedAt).toBe(6000)
  })

  it('ignores non-finite remote timestamps', () => {
    const local: SyncableProgress = { ...createEmptyProgress(), questionNotes: { k: note(1, 'x', 6000) } }
    const remote: SyncableProgress = { ...createEmptyProgress(), questionNotes: { k: note(1, '', Number.NaN) } }
    expect(promotePostClearLocalRecords(local, remote, 5000, scopeAll)).toBe(local)
  })

  it('promotes post-clear starred questions without touching notes', () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      questionNotes: { k: note(1, 'x', 1000) },
      starredQuestions: { s: { canonicalId: 1, starred: true, updatedAt: 6000 } },
    }
    const remote: SyncableProgress = {
      ...createEmptyProgress(),
      starredQuestions: { s: { canonicalId: 1, starred: false, updatedAt: 9500 } },
    }
    const promoted = promotePostClearLocalRecords(local, remote, 5000, {
      includeStarred: true,
      starredRequestedAt: 5000,
    })
    expect(promoted.starredQuestions?.s?.updatedAt).toBe(9501)
    expect(promoted.questionNotes).toEqual(local.questionNotes)
  })

  it('clamps textAnswer to MAX_TEXT_ANSWER_LEN in applyChangeTextAnswer and applyDraftPatch', () => {
    const empty = createEmptyProgress()
    const baseRun = {
      id: 'subj-clamp',
      subjectCode: 'fire_case',
      title: '主观 clamped',
      subtitle: '共 1 题',
      scopeKind: 'annual' as const,
      mode: 'study' as const,
      questionIds: [910001],
      currentIndex: 0,
      drafts: {},
      createdAt: 1000,
      updatedAt: 1000,
    }
    const p = { ...empty, activeRuns: { [baseRun.id]: baseRun } }
    const hugeText = '字'.repeat(MAX_TEXT_ANSWER_LEN + 250)

    const changed = applyChangeTextAnswer(p, baseRun.id, 910001, hugeText, 2000)
    expect(changed.activeRuns[baseRun.id].drafts[910001].textAnswer).toHaveLength(MAX_TEXT_ANSWER_LEN)

    const patched = applyDraftPatch(p, {}, baseRun.id, 910001, { textAnswer: hugeText }, 3000)
    expect(patched.activeRuns[baseRun.id].drafts[910001].textAnswer).toHaveLength(MAX_TEXT_ANSWER_LEN)
  })

  it('persists valid lastSubjectCode strings and ignores non-string values in sanitizeSettingsForStorage', () => {
    const valid = sanitizeSettingsForStorage({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSubjectCode: '  fire_case  ',
    })
    expect(valid.lastSubjectCode).toBe('fire_case')

    const blank = sanitizeSettingsForStorage({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSubjectCode: '   ',
    })
    expect(blank.lastSubjectCode).toBeUndefined()

    const invalidType = sanitizeSettingsForStorage({
      ...DEFAULT_LOCAL_SETTINGS,
      lastSubjectCode: 123 as unknown as string,
    })
    expect(invalidType.lastSubjectCode).toBeUndefined()
  })

  it('rejects prototype-named subject codes and keeps history pack lookups prototype-safe', () => {
    const report = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { 'bad-active': activeRaw({ id: 'bad-active', subjectCode: 'toString' }) },
      settledRuns: {
        'bad-settled': settledRaw([objectiveItemRaw()], { id: 'bad-settled', subjectCode: 'constructor' }),
      },
    })
    expect(report.droppedActiveRuns).toBe(1)
    expect(report.droppedSettledRuns).toBe(1)
    expect(Object.keys(report.progress.activeRuns)).toEqual([])
    expect(Object.keys(report.progress.settledRuns)).toEqual([])

    const malformedRun = {
      id: 'legacy-malformed',
      subjectCode: 'toString',
      title: '历史异常记录',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'exam',
      questionIds: [1],
      items: [],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    } as unknown as SettledRun
    expect(getSettledRunAvailability(malformedRun, Object.prototype.toString as never)).toMatchObject({
      packLoaded: false,
      pendingCount: 0,
    })
    expect(() => buildHistorySummary([malformedRun], {})).not.toThrow()
    expect(buildHistorySummary([malformedRun], {}).count).toBe(1)
  })

  it('sanitizes hiddenSubjectCodes (trims, deduplicates, drops invalid entries and omits when empty)', () => {
    const valid = sanitizeSettingsForStorage({
      ...DEFAULT_LOCAL_SETTINGS,
      hiddenSubjectCodes: [
        ' fire_technical ',
        'fire_case',
        'fire_technical',
        '',
        '   ',
        123,
        'bad code',
        'x'.repeat(65),
      ],
    })
    expect(valid.hiddenSubjectCodes).toEqual(['fire_technical', 'fire_case'])

    const empty = sanitizeSettingsForStorage({ ...DEFAULT_LOCAL_SETTINGS, hiddenSubjectCodes: ['', 42] })
    expect('hiddenSubjectCodes' in empty).toBe(false)

    const invalidType = sanitizeSettingsForStorage({
      ...DEFAULT_LOCAL_SETTINGS,
      hiddenSubjectCodes: 'fire_case' as unknown as string[],
    })
    expect(invalidType.hiddenSubjectCodes).toBeUndefined()
  })
})
