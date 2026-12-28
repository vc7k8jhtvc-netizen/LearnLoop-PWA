import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActiveRun, SettledRun, SyncableProgress } from '../types'
import {
  abandonActiveRun,
  clearProgressRecords,
  createEmptyProgress,
  mergeProgress,
  restoreProgressFromBackup,
  sanitizeImportedProgress,
} from '../lib/merge'
import { mergeDraftItem } from '../lib/merge/crdtRuns'
import { pruneSettledRuns, restoreHistoryArchive } from '../lib/historyArchiveOps'
import { decryptProgress, encryptProgress } from '../lib/crypto'
import { syncWithGitHub, clearGitHubSyncCache } from '../lib/githubSync'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import { captureClearVersions, clearProgressRecordsUpTo } from '../lib/merge/clearRecords'
import { sanitizePendingCloudClear } from '../lib/storageCloudClear'
import { promotePostClearLocalRecords } from '../lib/githubSync/postClearPromote'

const draft: ActiveRun = {
  id: 'run',
  subjectCode: 'fire_case',
  title: '案例',
  subtitle: '',
  scopeKind: 'annual',
  mode: 'exam',
  questionIds: [910025],
  currentIndex: 0,
  createdAt: 100,
  updatedAt: 200,
  drafts: { 910025: { selected: [], excluded: [], textAnswer: '甲', updatedAt: 200, note: '' } },
}
function submitted(textAnswer: string, at: number, graded = false, id = 'run'): SettledRun {
  return {
    id,
    subjectCode: 'fire_case',
    title: '案例',
    subtitle: '',
    scopeKind: 'annual',
    mode: 'exam',
    questionIds: [910025],
    items: [
      {
        questionId: 910025,
        canonicalId: 910025,
        questionType: 'short_answer',
        textAnswer,
        selected: [],
        correctOptionIds: [],
        note: '',
        noteUpdatedAt: 0,
        maxScore: 4,
        ...(graded
          ? {
              gradingStatus: 'ai_assisted' as const,
              earnedScore: 4,
              outcome: 'correct' as const,
              manualScoreOverride: 4,
              aiComment: '命中',
              selfGradedAt: at + 10,
              rubricScores: { r1: 1 as const },
            }
          : { gradingStatus: 'pending' as const, earnedScore: 0, outcome: 'skipped' as const }),
      },
    ],
    totalScore: graded ? 4 : 0,
    maxScore: 4,
    correctCount: graded ? 1 : 0,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: graded ? 0 : 1,
    ...(graded ? {} : { pendingCount: 1 }),
    startedAt: 100,
    settledAt: at,
    updatedAt: graded ? at + 10 : at,
  }
}
function snapshot(...runs: SettledRun[]): SyncableProgress {
  return {
    ...createEmptyProgress(),
    schemaVersion: 2,
    updatedAt: Math.max(200, ...runs.map((r) => r.updatedAt)),
    settledRuns: Object.fromEntries(runs.map((r) => [r.id, r])),
  }
}
const read = (x: SyncableProgress) => sanitizeImportedProgress(JSON.parse(JSON.stringify(x)))
const backup = { ...snapshot(), activeRuns: { run: draft } }
afterEach(() => {
  vi.unstubAllGlobals()
  clearGitHubSyncCache()
})

describe('explicit recovery and divergent submissions', () => {
  it('reports only restored drafts that survive abandonment markers and repeated import', () => {
    const cleared = abandonActiveRun(backup, 'run', 300)
    const restored = restoreProgressFromBackup(cleared, read(backup), 400)
    const loaded = read(restored.progress)
    expect(Object.keys(loaded.activeRuns)).toHaveLength(1)
    expect(loaded.activeRuns.run).toBeUndefined()
    expect(restored.restoredActiveCount).toBe(1)
    expect(restoreProgressFromBackup(loaded, read(backup), 500).skippedActiveCount).toBe(1)
    expect(mergeProgress(cleared, backup).activeRuns).toEqual({})
  })
  it('keeps clean imports marker-free and revives explicit restores over local abandonment', () => {
    const cleared = abandonActiveRun(backup, 'run', 300)
    const fresh = read(restoreProgressFromBackup(snapshot(), read(backup), 400).progress)
    expect(fresh.activeRuns.run?.backupRestoreAt).toBeUndefined()
    const joined = read(mergeProgress(fresh, cleared))
    // The imported draft (updatedAt 200) is older than the abandonment marker (300).
    expect(joined.activeRuns).toEqual({})
    expect(mergeProgress(cleared, fresh)).toEqual(joined)
    expect(mergeProgress(joined, fresh)).toEqual(joined)
    expect(Object.keys(mergeProgress(fresh, backup).activeRuns)).toHaveLength(1)

    // Explicit restore on the device that already applied abandonment revives it under a fresh id.
    const restoredOverAbandon = read(restoreProgressFromBackup(cleared, read(backup), 400).progress)
    expect(restoredOverAbandon.activeRuns.run).toBeUndefined()
    const revivedJoined = read(mergeProgress(restoredOverAbandon, cleared))
    expect(Object.values(revivedJoined.activeRuns).map((r) => r.drafts[910025].textAnswer)).toEqual(['甲'])
    const removed = abandonActiveRun(fresh, 'run', 500)
    expect(mergeProgress(removed, fresh).activeRuns).toEqual({})
  })
  it('keeps archive revival across a clean import and a stale peer but permits later deletion', () => {
    const first = snapshot(submitted('甲', 200))
    const old = pruneSettledRuns(first, ['run'], 300).progress
    const revived = restoreHistoryArchive(old, first, 400).progress
    revived.restoredRunIds!.unrelated = 800
    revived.appliedCloudClears = { other: true }
    const fresh = restoreProgressFromBackup(snapshot(), read(revived), 500).progress
    expect(fresh.restoredRunIds).toEqual({ run: 301 })
    expect(fresh.appliedCloudClears).toBeUndefined()
    const joined = read(mergeProgress(old, fresh))
    expect(joined.settledRuns.run).toBeDefined()
    const restoredOverOld = restoreProgressFromBackup(old, read(revived), 500).progress
    expect(Object.keys(mergeProgress(restoredOverOld, revived).settledRuns)).toEqual(['run'])
    expect(mergeProgress(pruneSettledRuns(joined, ['run'], 600).progress, fresh).settledRuns).toEqual({})
  })
  it('keeps conflicting answers separate from the winning submission and its grade', () => {
    const a = snapshot(submitted('甲', 200)),
      b = snapshot(submitted('乙', 300, true))
    const result = read(mergeProgress(a, b))
    expect(result.settledRuns.run).toMatchObject({
      totalScore: 0,
      pendingCount: 1,
      items: [{ textAnswer: '甲', gradingStatus: 'pending', otherAnswers: ['乙'] }],
    })
    expect(result.settledRuns.run.items[0].aiComment).toBeUndefined()
    expect(result.settledRuns.run.items[0].manualScoreOverride).toBeUndefined()
    expect(result).toEqual(mergeProgress(b, a))
    expect(result).toEqual(mergeProgress(b, result))
    const c = snapshot(submitted('甲', 200, true))
    expect(mergeProgress(result, c).settledRuns.run.totalScore).toBe(4)
  })
  it('does not import an obsolete grade into a newer draft answer', () => {
    const one = { ...draft.drafts[910025], gradingStatus: 'self' as const, manualScoreOverride: 4, selfGradedAt: 350 }
    const two = { ...draft.drafts[910025], textAnswer: '乙', updatedAt: 300 }
    expect(mergeDraftItem(one, two).manualScoreOverride).toBeUndefined()
    expect(mergeDraftItem(two, one)).toEqual(mergeDraftItem(one, two))
  })
})

describe('delayed cloud clear', () => {
  it('falls back to the original cutoff when resuming a legacy request', () => {
    const before = snapshot(submitted('旧题', 200), submitted('新题', 400, false, 'new'))
    const cleared = clearProgressRecordsUpTo(before, {}, 300).progress
    expect(Object.keys(cleared.settledRuns)).toEqual(['new'])
    expect(cleared.deletedRunIds).toEqual({ run: 300 })
  })
  it('persists the confirmed scope and preserves work from a device with a slower clock', () => {
    const original = read(backup)
    original.questionNotes['1'] = { canonicalId: 1, text: '旧笔记', updatedAt: 150 }
    original.starredQuestions = { '1': { canonicalId: 1, starred: true, updatedAt: 150 } }
    original.starredTables = { t: { tableId: 't', starred: true, updatedAt: 150 } }
    const options = { includeNotes: true, includeStarred: true }
    const intent = {
      ...options,
      requestedAt: 500,
      operationId: 'clear-123',
      target: { owner: 'demo', repo: 'demo', branch: 'sync', path: 'progress.json' },
      clearVersions: captureClearVersions(original, options),
    }
    expect(JSON.stringify(intent)).not.toContain('旧笔记')
    const stored = sanitizePendingCloudClear(JSON.parse(JSON.stringify(intent)))!
    expect(stored).toEqual(intent)
    expect(sanitizePendingCloudClear({ ...intent, clearVersions: { 'active:run': 'bad' } })).toBeNull()
    const local = clearProgressRecordsUpTo(original, options, 500, stored).progress
    const remote = read(original)
    remote.activeRuns.run.updatedAt = 250
    remote.activeRuns.run.drafts[910025].textAnswer = '续写'
    remote.activeRuns.run.drafts[910025].updatedAt = 250
    remote.settledRuns.new = submitted('新题', 250, false, 'new')
    remote.questionNotes['1'] = { canonicalId: 1, text: '新笔记', updatedAt: 250 }
    remote.starredQuestions!['1'].updatedAt = 250
    remote.starredTables!.t.updatedAt = 250
    const surviving = clearProgressRecordsUpTo(remote, options, 500, stored).progress
    const joined = read(mergeProgress(local, promotePostClearLocalRecords(surviving, local, 500, stored)))
    expect(joined.questionNotes['1'].text).toBe('新笔记')
    expect(joined.starredQuestions?.['1'].starred).toBe(true)
    expect(joined.starredTables?.t.starred).toBe(true)
    expect(joined.settledRuns.new).toBeDefined()
    expect(Object.values(joined.activeRuns).map((r) => r.drafts[910025].textAnswer)).toEqual(['续写'])
    expect(mergeProgress(remote, joined).activeRuns).toEqual(joined.activeRuns)
  })
  it('preserves a newly submitted remote draft against the local clear of its original ID', () => {
    const scope = { clearVersions: captureClearVersions(backup, {}) }
    const local = clearProgressRecordsUpTo(backup, {}, 500, scope).progress
    const peer = clearProgressRecordsUpTo(snapshot(submitted('刚交卷', 250)), {}, 500, scope).progress
    const merged = mergeProgress(local, promotePostClearLocalRecords(peer, local, 500, scope))
    expect(read(merged).settledRuns.run.items[0].textAnswer).toBe('刚交卷')
    expect(merged.activeRuns).toEqual({})
  })
  it('retains new remote submissions and edits on an encrypted conflict retry, even on rejoin', async () => {
    const old = snapshot(submitted('甲', 200))
    const local = clearProgressRecords(old, {}, 300).progress
    const edited = submitted('甲', 200, true)
    edited.updatedAt = 450
    edited.items[0].selfGradedAt = 450
    const remote = snapshot(edited, submitted('乙', 500, false, 'new'))
    const creds = { githubToken: 'fixture', syncPassphrase: 'test-only-fixture' }
    const versions = await Promise.all(
      [old, remote].map(async (progress) =>
        Buffer.from(JSON.stringify(await encryptProgress(progress, creds.syncPassphrase, 10000))).toString('base64'),
      ),
    )
    let writes = 0
    let uploaded = ''
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        if (++writes === 1) return Response.json({}, { status: 409 })
        uploaded = JSON.parse(String(init.body)).content
        return Response.json({ content: { sha: 'c'.repeat(40) } })
      }
      return Response.json({
        type: 'file',
        sha: (writes ? 'b' : 'a').repeat(40),
        encoding: 'base64',
        content: versions[writes],
      })
    })
    const result = await syncWithGitHub(local, DEFAULT_LOCAL_SETTINGS, creds, {
      clearOptions: {},
      clearVersions: captureClearVersions(old, {}),
      clearRequestedAt: 300,
      clearOperationId: 'clear-123',
    })
    const saved = await decryptProgress(JSON.parse(Buffer.from(uploaded, 'base64').toString()), creds.syncPassphrase)
    expect(writes).toBe(2)
    expect(saved.settledRuns.new).toBeDefined()
    expect(saved.settledRuns.run.totalScore).toBe(4)
    expect(mergeProgress(local, result.progress).settledRuns).toEqual(saved.settledRuns)
    expect(mergeProgress(remote, saved).settledRuns).toEqual(saved.settledRuns)
  })
})
