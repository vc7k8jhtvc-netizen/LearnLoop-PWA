import { describe, expect, it } from 'vitest'
import {
  HISTORY_ARCHIVE_FORMAT,
  HISTORY_RETENTION_RECOMMENDED_RUNS,
  buildSettledRunArchive,
  inspectProgressStorageHealth,
  previewSettledRunArchive,
  pruneSettledRuns,
  restoreHistoryArchive,
  selectRunsToArchive,
} from '../lib/historyArchive'
import { MAX_ENCRYPT_PLAINTEXT_BYTES, SYNC_PAYLOAD_WARN_BYTES } from '../lib/crypto'
import {
  clearProgressRecords,
  createEmptyProgress,
  mergeProgress,
  restoreProgressFromBackup,
  sanitizeProgressWithReport,
} from '../lib/merge'

import { parseImportedBackupWithReport } from '../lib/storageRecovery'
import type { SettledRun, SyncableProgress } from '../types'

function makeSettledRun(id: string, settledAt: number, noteText = ''): SettledRun {
  return {
    id,
    subjectCode: 'fire_technical',
    title: `模拟卷 ${id}`,
    subtitle: '技术实务 · 共 1 题',
    scopeKind: 'annual',
    mode: 'exam',
    questionIds: [903662],
    items: [
      {
        questionId: 903662,
        canonicalId: 903662,
        selected: ['A'],
        correctOptionIds: ['A'],
        outcome: 'correct',
        earnedScore: 1,
        maxScore: 1,
        note: noteText,
        noteUpdatedAt: noteText ? settledAt : 0,
      },
    ],
    totalScore: 1,
    maxScore: 1,
    correctCount: 1,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: Math.max(0, settledAt - 60_000),
    settledAt,
    updatedAt: settledAt,
  }
}

describe('historyArchive retention & size health', () => {
  it('classifies progress health as healthy, warning (count or 8MB), and over_limit (24MB)', () => {
    const small = createEmptyProgress()
    small.settledRuns.r1 = makeSettledRun('r1', 1000)
    expect(inspectProgressStorageHealth(small).status).toBe('healthy')

    const manyRuns = createEmptyProgress()
    for (let i = 0; i <= HISTORY_RETENTION_RECOMMENDED_RUNS; i++) {
      manyRuns.settledRuns[`r_${String(i).padStart(3, '0')}`] = makeSettledRun(
        `r_${String(i).padStart(3, '0')}`,
        1000 + i,
      )
    }
    const countHealth = inspectProgressStorageHealth(manyRuns)
    expect(countHealth.settledRunCount).toBe(HISTORY_RETENTION_RECOMMENDED_RUNS + 1)
    expect(countHealth.status).toBe('warning')

    const warnPayload = createEmptyProgress()
    warnPayload.questionNotes['1'] = {
      canonicalId: 1,
      text: 'x'.repeat(SYNC_PAYLOAD_WARN_BYTES + 128),
      updatedAt: 1000,
    }
    expect(inspectProgressStorageHealth(warnPayload).status).toBe('warning')

    const overPayload = createEmptyProgress()
    overPayload.questionNotes['1'] = {
      canonicalId: 1,
      text: 'x'.repeat(MAX_ENCRYPT_PLAINTEXT_BYTES + 128),
      updatedAt: 1000,
    }
    expect(inspectProgressStorageHealth(overPayload).status).toBe('over_limit')
  })

  it('selects oldest runs deterministically for keep_latest and older_than_days policies', () => {
    const progress = createEmptyProgress()
    const dayMs = 86_400_000
    const now = 200 * dayMs
    progress.settledRuns.run_b = makeSettledRun('run_b', 10 * dayMs)
    progress.settledRuns.run_a = makeSettledRun('run_a', 10 * dayMs)
    progress.settledRuns.run_c = makeSettledRun('run_c', 50 * dayMs)
    progress.settledRuns.run_d = makeSettledRun('run_d', 150 * dayMs)

    expect(selectRunsToArchive(progress, { kind: 'keep_latest', keepCount: 2 }, now).map((r) => r.id)).toEqual([
      'run_a',
      'run_b',
    ])

    expect(selectRunsToArchive(progress, { kind: 'older_than_days', maxAgeDays: 90 }, now).map((r) => r.id)).toEqual([
      'run_a',
      'run_b',
      'run_c',
    ])
  })

  it('builds a re-importable archive, tombstones pruned runs against cloud resurrection, and preserves activeRuns/notes/stars/promptTemplate', () => {
    const progress: SyncableProgress = {
      schemaVersion: 1,
      updatedAt: 5000,
      activeRuns: {
        active_1: {
          id: 'active_1',
          subjectCode: 'fire_technical',
          title: '进行中',
          subtitle: '1题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [903662],
          currentIndex: 0,
          drafts: {},
          createdAt: 4000,
          updatedAt: 4500,
        },
      },
      settledRuns: {
        old_1: makeSettledRun('old_1', 1000, '旧轮笔记'),
        old_2: makeSettledRun('old_2', 2000),
        recent_3: makeSettledRun('recent_3', 4000),
      },
      deletedRunIds: {},
      questionNotes: {
        '903662': { canonicalId: 903662, text: '核心考点笔记', updatedAt: 4200 },
        '999999': { canonicalId: 999999, text: '未引用笔记', updatedAt: 4200 },
      },
      starredQuestions: {
        '903662': { canonicalId: 903662, starred: true, updatedAt: 4300 },
      },
      promptTemplate: { text: '保留我的模板', updatedAt: 4100 },
    }

    const preview = previewSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 1 }, 6000)
    expect(preview.archiveRunIds).toEqual(['old_1', 'old_2'])
    expect(preview.keptRunCount).toBe(1)
    expect(preview.estimatedSavedBytes).toBeGreaterThan(0)

    const result = buildSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 1 }, 6000)
    expect(result.archive.format).toBe(HISTORY_ARCHIVE_FORMAT)
    expect(result.archivedRunIds).toEqual(['old_1', 'old_2'])
    expect(Object.keys(result.archive.progress.settledRuns)).toEqual(['old_1', 'old_2'])
    expect(result.archive.progress.questionNotes['903662']?.text).toBe('核心考点笔记')
    expect(result.archive.progress.questionNotes['999999']).toBeUndefined()

    // Pruned progress preserves activeRuns, kept settledRuns, notes, stars, promptTemplate, and adds tombstones
    expect(Object.keys(result.prunedProgress.settledRuns)).toEqual(['recent_3'])
    expect(result.prunedProgress.deletedRunIds.old_1).toBeGreaterThanOrEqual(6000)
    expect(result.prunedProgress.deletedRunIds.old_2).toBeGreaterThanOrEqual(6000)
    expect(result.prunedProgress.activeRuns.active_1).toBeDefined()
    expect(result.prunedProgress.questionNotes['903662']?.text).toBe('核心考点笔记')
    expect(result.prunedProgress.questionNotes['999999']?.text).toBe('未引用笔记')
    expect(result.prunedProgress.starredQuestions?.['903662']?.starred).toBe(true)
    expect(result.prunedProgress.promptTemplate?.text).toBe('保留我的模板')

    // Merging with a stale cloud snapshot does not resurrect archived runs
    const mergedWithStaleCloud = mergeProgress(progress, result.prunedProgress)
    expect(Object.keys(mergedWithStaleCloud.settledRuns)).toEqual(['recent_3'])

    // Archive JSON is directly importable via parseImportedBackupWithReport
    const parsedReport = parseImportedBackupWithReport(JSON.parse(result.archiveJson))
    expect(Object.keys(parsedReport.progress.settledRuns)).toEqual(['old_1', 'old_2'])
    expect(parsedReport.progress.questionNotes['903662']?.text).toBe('核心考点笔记')

    // Explicit archive restore outranks the retained tombstones and remains visible after
    // merging with a stale peer that only knows about the earlier deletion.
    const restored = restoreHistoryArchive(result.prunedProgress, parsedReport.progress, 8000)
    expect(restored.restoredCount).toBe(2)
    expect(Object.keys(restored.progress.settledRuns).sort()).toEqual(['old_1', 'old_2', 'recent_3'])
    expect(restored.progress.deletedRunIds.old_1).toBeGreaterThanOrEqual(6000)
    expect(restored.progress.restoredRunIds?.old_1).toBeGreaterThan(restored.progress.deletedRunIds.old_1)
    const sanitizedRestored = sanitizeProgressWithReport(restored.progress)
    expect(sanitizedRestored.progress.settledRuns.old_1).toBeDefined()
    expect(sanitizedRestored.droppedRestoredIds).toBe(0)
    const mergedWithStaleTombstone = mergeProgress(result.prunedProgress, restored.progress)
    expect(mergedWithStaleTombstone.settledRuns.old_1).toBeDefined()
    expect(mergedWithStaleTombstone.settledRuns.old_2).toBeDefined()

    // A later explicit deletion still wins over an earlier restoration.
    const deletedAgain = pruneSettledRuns(restored.progress, ['old_1'], 9000)
    const mergedAfterNewDeletion = mergeProgress(restored.progress, deletedAgain.progress)
    expect(mergedAfterNewDeletion.settledRuns.old_1).toBeUndefined()
    expect(mergedAfterNewDeletion.settledRuns.old_2).toBeDefined()

    // Pruning non-existent IDs is a safe no-op
    const noop = pruneSettledRuns(progress, ['missing_run'], 7000)
    expect(noop.prunedCount).toBe(0)
    expect(noop.progress).toBe(progress)
  })

  it('preserves post-export review edits and merges them when importing a full backup', () => {
    const original = createEmptyProgress()
    original.settledRuns.old = makeSettledRun('old', 1000)
    const exported = buildSettledRunArchive(original, { kind: 'keep_latest', keepCount: 0 }, 1100)
    const edited = structuredClone(original)
    const run = edited.settledRuns.old
    run.updatedAt = 1200
    run.items[0].reviewNote = 'updated review'
    run.items[0].reviewNoteUpdatedAt = 1200
    run.items[0].mistakeAnnotation = { reasons: ['careless_reading'], note: 'updated cause', updatedAt: 1200 }

    const pruned = pruneSettledRuns(edited, exported.archivedRunIds, 1300, exported.runFingerprints)
    expect(pruned.prunedCount).toBe(0)
    expect(pruned.progress).toBe(edited)
    const restored = restoreProgressFromBackup(original, edited, 1400)
    expect(restored.progress.settledRuns.old.items[0]).toEqual(run.items[0])
    expect(Object.keys(restored.progress.settledRuns)).toEqual(['old'])
  })

  it('explicitly restores tombstoned archive runs, notes, and stars with fresh run IDs', () => {
    const archived = createEmptyProgress()
    archived.settledRuns.old_1 = makeSettledRun('old_1', 1000, '归档原始笔记')
    archived.questionNotes['903662'] = {
      canonicalId: 903662,
      text: '归档笔记',
      updatedAt: 1000,
    }
    archived.starredQuestions = {
      '903662': { canonicalId: 903662, starred: true, updatedAt: 1000 },
    }

    const current = createEmptyProgress()
    current.updatedAt = 9000
    current.deletedRunIds.old_1 = 9000
    current.questionNotes['903662'] = { canonicalId: 903662, text: '', updatedAt: 9500 }
    current.starredQuestions = {
      '903662': { canonicalId: 903662, starred: false, updatedAt: 9500 },
    }

    // Ordinary CRDT merge still honors the tombstones.
    expect(mergeProgress(current, archived).settledRuns.old_1).toBeUndefined()

    const restored = restoreProgressFromBackup(current, archived, 10_000)
    const restoredId = Object.keys(restored.progress.settledRuns).find((id) => id.startsWith('old_1-restored-10000'))
    expect(restoredId).toBeTruthy()
    expect(restored.progress.settledRuns[restoredId!]?.id).toBe(restoredId)
    expect(restored.restoredSettledCount).toBe(1)
    expect(restored.progress.questionNotes['903662']?.text).toBe('归档笔记')
    expect(restored.progress.questionNotes['903662']?.updatedAt).toBeGreaterThan(9500)
    expect(restored.progress.starredQuestions?.['903662']?.starred).toBe(true)
    expect(restored.progress.starredQuestions?.['903662']?.updatedAt).toBeGreaterThan(9500)

    const repeated = restoreProgressFromBackup(restored.progress, archived, 11_000)
    expect(repeated.progress.settledRuns[restoredId!]).toBeDefined()
    expect(repeated.skippedSettledCount).toBe(1)
    expect(repeated.skippedNoteCount).toBeGreaterThanOrEqual(1)
    expect(repeated.skippedStarredCount).toBeGreaterThanOrEqual(1)
  })

  it('canonicalizes empty rubricScores before computing archive fingerprints for pruneSettledRuns', () => {
    const progress = createEmptyProgress()
    const run = makeSettledRun('subj_old', 1000)
    run.items[0] = {
      ...run.items[0],
      questionType: 'short_answer',
      rubricScores: {},
    }
    progress.settledRuns.subj_old = run

    const exported = buildSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 0 }, 1500)
    const cleanRun = { ...run, items: [{ ...run.items[0] }] }
    delete cleanRun.items[0].rubricScores
    const cleanedProgress = {
      ...progress,
      settledRuns: { subj_old: cleanRun },
    }
    const pruned = pruneSettledRuns(cleanedProgress, exported.archivedRunIds, 2000, exported.runFingerprints)
    expect(pruned.prunedCount).toBe(1)
    expect(pruned.progress.settledRuns.subj_old).toBeUndefined()
  })

  it('skips unchanged non-tombstoned settled runs on archive re-import and keeps skipped older notes out of importedNoteCount', () => {
    const progress = createEmptyProgress()
    progress.updatedAt = 2000
    progress.settledRuns.r_keep = makeSettledRun('r_keep', 1500, '旧笔记')
    const archive = buildSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 0 }, 2000)

    const reimported = restoreHistoryArchive(progress, archive.archive.progress, 3000)
    expect(reimported.restoredCount).toBe(0)
    expect(reimported.progress.settledRuns.r_keep).toEqual(progress.settledRuns.r_keep)

    const localNewer = createEmptyProgress()
    localNewer.updatedAt = 5000
    localNewer.questionNotes['903662'] = { canonicalId: 903662, text: '本地更新的笔记', updatedAt: 5000 }

    const backupOlder = createEmptyProgress()
    backupOlder.updatedAt = 1000
    backupOlder.questionNotes['903662'] = { canonicalId: 903662, text: '备份里的旧笔记', updatedAt: 1000 }

    const restored = restoreProgressFromBackup(localNewer, backupOlder, 6000)
    expect(restored.importedNoteCount).toBe(0)
    expect(restored.skippedNoteCount).toBe(1)
    expect(restored.progress.questionNotes['903662']?.text).toBe('本地更新的笔记')
  })

  it('merges overlapping live settled runs without minting higher restoredRunIds (C1)', () => {
    const local = createEmptyProgress()
    local.updatedAt = 2000
    local.settledRuns.r_live = makeSettledRun('r_live', 1500, '本地笔记')
    local.restoredRunIds = { r_live: 1500 }

    const archived = createEmptyProgress()
    archived.updatedAt = 2500
    const archRun = makeSettledRun('r_live', 1500, '本地笔记')
    archRun.updatedAt = 2500
    archRun.items[0].reviewNote = '归档补充复盘'
    archRun.items[0].reviewNoteUpdatedAt = 2500
    archived.settledRuns.r_live = archRun

    const restored = restoreHistoryArchive(local, archived, 5000)
    expect(restored.progress.settledRuns.r_live?.items[0].reviewNote).toBe('归档补充复盘')
    // Must not mint a new restoredRunIds timestamp (5000) on a live run merge
    expect(restored.progress.restoredRunIds?.r_live).toBe(1500)

    // Subsequent deletion tombstone after original restore time (e.g., 3000) must succeed
    const cleared = structuredClone(restored.progress)
    delete cleared.settledRuns.r_live
    cleared.deletedRunIds.r_live = 3000
    const merged = mergeProgress(cleared, restored.progress)
    expect(merged.settledRuns.r_live).toBeUndefined()
  })

  it('removes restoredRunIds entries when pruning settled runs (M7)', () => {
    const progress = createEmptyProgress()
    progress.settledRuns.r_prune = makeSettledRun('r_prune', 1000)
    progress.restoredRunIds = { r_prune: 2000, r_other: 2000 }
    const exported = buildSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 0 }, 1500)

    const pruned = pruneSettledRuns(progress, exported.archivedRunIds, 3000, exported.runFingerprints)
    expect(pruned.prunedCount).toBe(1)
    expect(pruned.progress.settledRuns.r_prune).toBeUndefined()
    expect(pruned.progress.restoredRunIds?.r_prune).toBeUndefined()
    expect(pruned.progress.restoredRunIds?.r_other).toBe(2000)
  })

  it('restores archive-referenced notes that were cleared after archive export while preserving newer local notes', () => {
    const progress = createEmptyProgress()
    progress.updatedAt = 2000
    progress.settledRuns.r_note = makeSettledRun('r_note', 1000)
    progress.questionNotes['903662'] = { canonicalId: 903662, text: '归档原始笔记', updatedAt: 1000 }
    const exported = buildSettledRunArchive(progress, { kind: 'keep_latest', keepCount: 0 }, 2000)
    const cleared = clearProgressRecords(exported.prunedProgress, { includeNotes: true }, 3000).progress
    expect(cleared.questionNotes['903662']?.text).toBe('')
    expect(cleared.questionNotes['903662']?.updatedAt).toBeGreaterThanOrEqual(3000)

    const restored = restoreHistoryArchive(cleared, exported.archive.progress, 4000)
    expect(restored.progress.settledRuns.r_note).toBeDefined()
    expect(restored.progress.questionNotes['903662']?.text).toBe('归档原始笔记')
    expect(restored.progress.questionNotes['903662']?.updatedAt).toBeGreaterThan(
      cleared.questionNotes['903662']!.updatedAt,
    )
    expect(restored.progress.questionNotes['903662']?.updatedAt).toBeLessThan(4000)

    // A newer non-empty local note must win over the archived copy.
    const locallyEdited = structuredClone(cleared)
    locallyEdited.questionNotes['903662'] = {
      canonicalId: 903662,
      text: '清除后本地更新笔记',
      updatedAt: 5000,
    }
    const preserved = restoreHistoryArchive(locallyEdited, exported.archive.progress, 6000)
    expect(preserved.progress.questionNotes['903662']?.text).toBe('清除后本地更新笔记')
    expect(preserved.progress.questionNotes['903662']?.updatedAt).toBe(5000)
  })

  it('restores cleared archive notes even when every archived run is already live and unchanged', () => {
    const archived = createEmptyProgress()
    archived.updatedAt = 2000
    archived.settledRuns.r_live_note = makeSettledRun('r_live_note', 1000)
    archived.questionNotes['903662'] = { canonicalId: 903662, text: '归档笔记', updatedAt: 1000 }

    const current = createEmptyProgress()
    current.updatedAt = 5000
    current.settledRuns.r_live_note = makeSettledRun('r_live_note', 1000)
    current.questionNotes['903662'] = { canonicalId: 903662, text: '', updatedAt: 4500 }

    const restored = restoreHistoryArchive(current, archived, 6000)
    expect(restored.restoredRunIds).toEqual([])
    expect(restored.restoredNoteCount).toBe(1)
    expect(restored.restoredCount).toBe(1)
    expect(restored.progress.questionNotes['903662']?.text).toBe('归档笔记')
    expect(restored.progress.questionNotes['903662']?.updatedAt).toBeGreaterThan(4500)
    expect(restored.progress.settledRuns.r_live_note).toEqual(current.settledRuns.r_live_note)
  })

  it('imports missing archive runs without minting restoration markers on a clean device', () => {
    const source = createEmptyProgress()
    source.updatedAt = 2000
    source.settledRuns.r_clean = makeSettledRun('r_clean', 1000)
    const exported = buildSettledRunArchive(source, { kind: 'keep_latest', keepCount: 0 }, 2000)
    const restored = restoreHistoryArchive(createEmptyProgress(), exported.archive.progress, 5000)
    expect(Object.keys(restored.progress.settledRuns)).toEqual(['r_clean'])
    expect(restored.progress.restoredRunIds).toBeUndefined()
    expect(restored.progress.settledRuns.r_clean?.updatedAt).toBe(1000)
  })
})
