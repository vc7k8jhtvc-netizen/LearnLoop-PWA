import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProgress, sanitizeProgressWithReport } from '../lib/merge'
import { PROGRESS_LOCAL_KEY } from '../lib/storageBroadcast'
import { loadProgress, resetProgressStorage, resetStorageStateForTests } from '../lib/storage'
import { exportRawStorageSnapshot } from '../lib/storageRecovery'
import {
  PROGRESS_DROP_QUARANTINE_LOCAL_KEY,
  clearProgressDropQuarantine,
  getInMemoryProgressDropQuarantine,
  loadProgressDropQuarantine,
  quarantineDroppedProgressRuns,
  resetProgressDropNoticeForTests,
  takeProgressDropNotice,
} from '../lib/progressDropQuarantine'

function createMockLocalStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  }
}

describe('local dropped progress quarantine', () => {
  let storage: ReturnType<typeof createMockLocalStorage>

  beforeEach(() => {
    storage = createMockLocalStorage()
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('indexedDB', undefined)
    resetStorageStateForTests()
    resetProgressDropNoticeForTests()
  })

  afterEach(() => {
    resetStorageStateForTests()
    resetProgressDropNoticeForTests()
    vi.unstubAllGlobals()
  })

  it('preserves raw dropped runs before overwriting and exposes a user notice', async () => {
    const invalidSettledRun = {
      id: 'broken-run',
      subjectCode: 'fire_case',
      title: '损坏的轮次',
      subtitle: '',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [1],
      items: [{ questionId: 1 }],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 0,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 200,
    }
    const raw = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 1000,
      questionNotes: { '1': { canonicalId: 1, text: '正常笔记', updatedAt: 1000 } },
      settledRuns: { 'broken-run': invalidSettledRun },
    }
    storage.setItem(PROGRESS_LOCAL_KEY, JSON.stringify({ __v: 1, revision: 1, savedAt: 1000, data: raw }))

    const loaded = await loadProgress()
    expect(Object.keys(loaded.settledRuns)).toEqual([])
    expect(loaded.questionNotes['1']?.text).toBe('正常笔记')

    const notice = takeProgressDropNotice()
    expect(notice).toMatchObject({ droppedSettledRuns: 1, droppedActiveRuns: 0, droppedTotal: 1 })
    expect(notice?.savedTo).toBe('localStorage')
    expect(takeProgressDropNotice()).toBeNull()

    const quarantined = JSON.parse(storage.getItem(PROGRESS_DROP_QUARANTINE_LOCAL_KEY) ?? '{}') as {
      droppedTotal?: number
      runs?: Array<{ kind: string; runId: string; raw: unknown }>
    }
    expect(quarantined.droppedTotal).toBe(1)
    expect(quarantined.runs).toHaveLength(1)
    expect(quarantined.runs?.[0]).toMatchObject({
      kind: 'settled',
      runId: 'broken-run',
      raw: invalidSettledRun,
    })
  })

  it('reads back legacy partial all-1 rubric runs without dropping or quarantining them', async () => {
    const legacyRun = {
      id: 'legacy-911026',
      subjectCode: 'other_safety',
      title: '其他安全主观题',
      subtitle: '共 1 题',
      scopeKind: 'annual',
      mode: 'study',
      questionIds: [911026],
      items: [
        {
          questionId: 911026,
          canonicalId: 911026,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '只命中第一要点',
          gradingStatus: 'ai_assisted',
          rubricScores: { r1: 1 },
          outcome: 'omission',
          earnedScore: 3,
          maxScore: 6,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 3,
      maxScore: 6,
      correctCount: 0,
      omissionCount: 1,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 200,
    }
    const raw = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 1000,
      settledRuns: { 'legacy-911026': legacyRun },
    }
    storage.setItem(PROGRESS_LOCAL_KEY, JSON.stringify({ __v: 1, revision: 1, savedAt: 1000, data: raw }))

    const loaded = await loadProgress()
    expect(loaded.settledRuns['legacy-911026']?.items[0]).toMatchObject({
      rubricScores: { r1: 1 },
      earnedScore: 3,
      maxScore: 6,
    })
    expect(takeProgressDropNotice()).toBeNull()
  })

  it('quarantines an unreadable whole snapshot and metadata-only drops instead of silently overwriting', async () => {
    storage.setItem(
      PROGRESS_LOCAL_KEY,
      JSON.stringify({ __v: 1, revision: 3, savedAt: 1000, data: { schemaVersion: 99, activeRuns: [] } }),
    )
    const loaded = await loadProgress()
    expect(Object.keys(loaded.activeRuns)).toEqual([])
    const notice = takeProgressDropNotice()
    expect(notice).toMatchObject({ droppedTotal: 1, savedTo: 'localStorage' })
    const quarantined = JSON.parse(storage.getItem(PROGRESS_DROP_QUARANTINE_LOCAL_KEY) ?? '{}') as {
      runs?: Array<{ raw?: unknown }>
    }
    expect(quarantined.runs?.[0]?.raw).toEqual({ schemaVersion: 99, activeRuns: [] })

    storage.clear()
    resetStorageStateForTests()
    resetProgressDropNoticeForTests()
    const noteLossRaw = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 2000,
      questionNotes: {
        '1': { canonicalId: 1, text: '保留', updatedAt: 2000 },
        '2': { canonicalId: 2, text: 'x'.repeat(100_001), updatedAt: 2000 },
      },
    }
    storage.setItem(PROGRESS_LOCAL_KEY, JSON.stringify({ __v: 1, revision: 4, savedAt: 2000, data: noteLossRaw }))
    const partial = await loadProgress()
    expect(partial.questionNotes['1']?.text).toBe('保留')
    expect(partial.questionNotes['2']).toBeUndefined()
    const partialNotice = takeProgressDropNotice()
    expect(partialNotice?.droppedTotal).toBeGreaterThan(0)
    const partialQuarantine = JSON.parse(storage.getItem(PROGRESS_DROP_QUARANTINE_LOCAL_KEY) ?? '{}') as {
      runs?: Array<{ raw?: unknown }>
    }
    expect(partialQuarantine.runs?.some((entry) => JSON.stringify(entry.raw) === JSON.stringify(noteLossRaw))).toBe(
      true,
    )
  })

  it('keeps the quarantine record in memory when both persistent backends fail', async () => {
    const report = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 1000,
      activeRuns: { 'bad-run': { id: 'bad-run' } },
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
    })
    expect(report.droppedActiveRuns).toBe(1)
    const throwingStorage = {
      ...storage,
      setItem: () => {
        throw new Error('quota exceeded')
      },
    }
    vi.stubGlobal('localStorage', throwingStorage)
    vi.stubGlobal('indexedDB', undefined)

    const notice = await quarantineDroppedProgressRuns([{ source: 'test', report }])
    expect(notice).toMatchObject({ droppedActiveRuns: 1, savedTo: 'memory' })
    expect(getInMemoryProgressDropQuarantine()?.runs[0]?.runId).toBe('bad-run')
    expect((await loadProgressDropQuarantine())?.runs[0]?.runId).toBe('bad-run')

    await clearProgressDropQuarantine()
    expect(getInMemoryProgressDropQuarantine()).toBeNull()
    expect(await loadProgressDropQuarantine()).toBeNull()
  })

  it('loads, exports, and reset-clears a successfully stored quarantine record', async () => {
    const report = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 1000,
      activeRuns: { 'bad-run': { id: 'bad-run' } },
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
    })
    const notice = await quarantineDroppedProgressRuns([{ source: 'test', report }])
    expect(notice?.savedTo).toBe('localStorage')

    const loaded = await loadProgressDropQuarantine()
    expect(loaded?.runs[0]).toMatchObject({ kind: 'active', runId: 'bad-run' })
    const exported = JSON.parse(await exportRawStorageSnapshot()) as {
      progressDropQuarantine?: { runs?: Array<{ runId?: string }> }
    }
    expect(exported.progressDropQuarantine?.runs?.[0]?.runId).toBe('bad-run')

    await resetProgressStorage()
    expect(storage.getItem(PROGRESS_DROP_QUARANTINE_LOCAL_KEY)).toBeNull()
    expect(getInMemoryProgressDropQuarantine()).toBeNull()
    expect(await loadProgressDropQuarantine()).toBeNull()
  })
})
