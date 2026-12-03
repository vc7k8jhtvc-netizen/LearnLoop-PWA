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
import { createEmptyProgress, mergeProgress, sanitizeProgressWithReport } from '../lib/merge'
import { parseImportedBackupWithReport } from '../lib/storage'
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
})
