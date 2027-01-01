import { describe, expect, it } from 'vitest'
import {
  abandonActiveRun,
  canonicalProgressFingerprint,
  clearProgressRecords,
  clearProgressRecordsUpTo,
  cloneProgress,
  createEmptyProgress,
  mergeProgress,
  migrateLegacyStarredTables,
  restoreProgressFromBackup,
  sanitizeProgressWithReport,
} from '../lib/merge'
import { mergeSettledRun } from '../lib/merge/crdtRuns'
import type { SettledRun, SyncableProgress } from '../types'

describe('mergeProgress', () => {
  it('keeps the submitted note immutable while merging post-settlement review notes and mistake annotations', () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      settledRuns: {
        r1: {
          id: 'r1',
          subjectCode: 'fire_technical',
          title: '2025年真题',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '本地更新的复盘笔记',
              noteUpdatedAt: 200,
            },
          ],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 150,
          updatedAt: 200,
        },
      },
    }

    const remote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 250,
      settledRuns: {
        r1: {
          ...local.settledRuns.r1,
          items: [
            {
              ...local.settledRuns.r1.items[0],
              reviewNote: '远端旧复盘',
              reviewNoteUpdatedAt: 160,
              mistakeAnnotation: {
                reasons: ['memory_error'],
                note: '远端旧错因',
                updatedAt: 180,
              },
            },
          ],
          updatedAt: 160,
        },
        r2: {
          ...local.settledRuns.r1,
          id: 'r2',
          title: '2024年真题',
          settledAt: 250,
          updatedAt: 250,
        },
      },
    }

    const mergedAB = mergeProgress(local, remote)
    const mergedBA = mergeProgress(remote, local)

    expect(Object.keys(mergedAB.settledRuns).sort()).toEqual(['r1', 'r2'])
    expect(mergedAB.settledRuns.r1.items[0].note).toBe('本地更新的复盘笔记')
    expect(mergedBA.settledRuns.r1.items[0].note).toBe('本地更新的复盘笔记')
  })

  it('prefers settled over active for the same run and respects delete tombstones', () => {
    const local: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 300,
      activeRuns: {
        r1: {
          id: 'r1',
          subjectCode: 'fire_technical',
          title: '进行中',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: { 1: { selected: ['A'], excluded: [], note: '草稿', updatedAt: 120 } },
          createdAt: 100,
          updatedAt: 120,
        },
        rDeleted: {
          id: 'rDeleted',
          subjectCode: 'fire_technical',
          title: '已放弃',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [2],
          currentIndex: 0,
          drafts: {},
          createdAt: 100,
          updatedAt: 110,
        },
      },
    }

    const remote: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 300,
      deletedRunIds: { rDeleted: 250 },
      settledRuns: {
        r1: {
          id: 'r1',
          subjectCode: 'fire_technical',
          title: '已交卷',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: 200,
        },
      },
    }

    const merged = mergeProgress(local, remote)
    expect(merged.activeRuns.r1).toBeUndefined()
    expect(merged.settledRuns.r1).toBeDefined()
    expect(merged.activeRuns.rDeleted).toBeUndefined()

    const abandoned = abandonActiveRun(local, 'r1', 350)
    const reloaded = sanitizeProgressWithReport(abandoned).progress
    // Older clients already round-trip true values in appliedCloudClears.
    const olderClientBackup = { ...local, appliedCloudClears: reloaded.appliedCloudClears }
    expect(reloaded.deletedRunIds.r1).toBeUndefined()
    expect(sanitizeProgressWithReport(olderClientBackup).progress.activeRuns.r1).toBeUndefined()
    expect(mergeProgress(local, reloaded).activeRuns.r1).toBeUndefined()
    expect(mergeProgress(reloaded, remote).settledRuns.r1).toEqual(remote.settledRuns.r1)
    expect(mergeProgress(remote, reloaded).settledRuns.r1).toEqual(remote.settledRuns.r1)
    expect(mergeProgress(remote, { ...reloaded, deletedRunIds: { r1: 400 } }).settledRuns.r1).toBeUndefined()
  })

  it('is strictly commutative even when timestamps match exactly with differing content', () => {
    const baseSettledItem = {
      questionId: 10,
      canonicalId: 10,
      selected: ['A'],
      correctOptionIds: ['A'],
      outcome: 'correct' as const,
      earnedScore: 1,
      maxScore: 1,
      note: '设备甲笔记',
      noteUpdatedAt: 500,
    }

    const a: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      activeRuns: {
        run1: {
          id: 'run1',
          subjectCode: 'fire_technical',
          title: '2026年真题',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1, 2],
          currentIndex: 1,
          drafts: {
            1: {
              selected: ['A'],
              excluded: ['C'],
              note: '草稿笔记A',
              noteUpdatedAt: 500,
              updatedAt: 500,
            },
          },
          createdAt: 100,
          updatedAt: 500,
        },
      },
      settledRuns: {
        s1: {
          id: 's1',
          subjectCode: 'fire_technical',
          title: '2025年真题',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [10],
          items: [baseSettledItem],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 400,
          updatedAt: 500,
        },
      },
      questionNotes: {
        '10': { canonicalId: 10, text: '知识点笔记甲', updatedAt: 500 },
      },
      promptTemplate: { text: '提示词甲', updatedAt: 500 },
    }

    const b: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      activeRuns: {
        run1: {
          id: 'run1',
          subjectCode: 'fire_technical',
          title: '2026年真题',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'study',
          questionIds: [1, 2],
          currentIndex: 0,
          drafts: {
            1: {
              selected: ['B'],
              excluded: [],
              note: '草稿笔记B',
              noteUpdatedAt: 500,
              updatedAt: 500,
            },
          },
          createdAt: 100,
          updatedAt: 500,
        },
      },
      settledRuns: {
        s1: {
          ...a.settledRuns.s1,
          items: [{ ...baseSettledItem, note: '设备乙笔记', noteUpdatedAt: 500 }],
        },
      },
      questionNotes: {
        '10': { canonicalId: 10, text: '知识点笔记乙', updatedAt: 500 },
      },
      promptTemplate: { text: '提示词乙', updatedAt: 500 },
    }

    const ab = mergeProgress(a, b)
    const ba = mergeProgress(b, a)

    expect(ab).toEqual(ba)
  })

  it('tracks draft noteUpdatedAt independently from option selections', () => {
    const devA: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1005,
      activeRuns: {
        run1: {
          id: 'run1',
          subjectCode: 'fire_technical',
          title: '2026年真题',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {
            1: {
              selected: ['B'],
              excluded: [],
              note: '10:00写的旧笔记',
              noteUpdatedAt: 1000,
              updatedAt: 1005,
            },
          },
          createdAt: 900,
          updatedAt: 1005,
        },
      },
    }

    const devB: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1003,
      activeRuns: {
        run1: {
          id: 'run1',
          subjectCode: 'fire_technical',
          title: '2026年真题',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {
            1: {
              selected: ['A'],
              excluded: [],
              note: '10:03更新的新笔记',
              noteUpdatedAt: 1003,
              updatedAt: 1003,
            },
          },
          createdAt: 900,
          updatedAt: 1003,
        },
      },
    }

    const merged = mergeProgress(devA, devB)
    expect(merged.activeRuns.run1.drafts[1].selected).toEqual(['B'])
    expect(merged.activeRuns.run1.drafts[1].note).toBe('10:03更新的新笔记')
    expect(merged.activeRuns.run1.drafts[1].noteUpdatedAt).toBe(1003)
  })

  it('quarantines malformed runs and notes during deep schema sanitization while keeping valid records', () => {
    const raw = {
      schemaVersion: 1,
      updatedAt: 1000,
      activeRuns: {
        validActive: {
          id: 'validActive',
          subjectCode: 'fire_technical',
          title: '有效进行中',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1, 2],
          currentIndex: 1,
          drafts: {
            '1': { selected: ['A'], excluded: [], note: '合法笔记', updatedAt: 900 },
          },
          createdAt: 800,
          updatedAt: 900,
        },
        corruptActiveDraft: {
          id: 'corruptActiveDraft',
          subjectCode: 'fire_technical',
          title: '草稿结构损坏',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1, 2],
          currentIndex: 0,
          drafts: {
            '1': 'corrupt-draft',
          },
          createdAt: 800,
          updatedAt: 900,
        },
        corruptActive: {
          id: 'corruptActive',
          subjectCode: 'fire_technical',
          title: '缺题号列表',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [],
          currentIndex: 0,
          drafts: {},
          createdAt: 800,
          updatedAt: 900,
        },
      },
      settledRuns: {
        validSettled: {
          id: 'validSettled',
          subjectCode: 'fire_technical',
          title: '有效成绩',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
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
        },
        badItemSettled: {
          id: 'badItemSettled',
          subjectCode: 'fire_technical',
          title: '损坏子项',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: 'not-an-array',
              correctOptionIds: ['A'],
              outcome: 'invalid_outcome',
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
        },
      },
      deletedRunIds: {
        okDel: 500,
        badDel: -1,
      },
      questionNotes: {
        '1': { canonicalId: 1, text: '正常笔记', updatedAt: 500 },
        badNote: { canonicalId: -5, text: 123, updatedAt: 'bad' },
      },
    }

    const report = sanitizeProgressWithReport(raw)
    expect(report.droppedActiveRuns).toBe(2)
    expect(report.droppedSettledRuns).toBe(1)
    expect(report.droppedDeletedIds).toBe(1)
    expect(report.droppedNotes).toBe(1)
    expect(Object.keys(report.progress.activeRuns)).toEqual(['validActive'])
    expect(report.progress.activeRuns.validActive.currentIndex).toBe(1)
    expect(report.progress.activeRuns.validActive.drafts[1]?.note).toBe('合法笔记')
    expect(Object.keys(report.progress.settledRuns)).toEqual(['validSettled'])
    expect(report.progress.questionNotes['1']?.text).toBe('正常笔记')
  })

  it('applies deletedRunIds symmetrically at equal timestamps and rejects prototype keys', () => {
    const settled = {
      id: 'run_same_ms',
      subjectCode: 'fire_technical',
      title: '2026年真题整卷',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      items: [],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      startedAt: 1000,
      settledAt: 1000,
      updatedAt: 2000,
    }
    const local = { ...createEmptyProgress(), updatedAt: 2000, settledRuns: { run_same_ms: settled } }
    const remote = { ...createEmptyProgress(), updatedAt: 2000, deletedRunIds: { run_same_ms: 2000 } }
    const merged = mergeProgress(local, remote)
    expect(merged.settledRuns.run_same_ms).toBeUndefined()

    const poisoned = JSON.parse(
      '{"schemaVersion":1,"updatedAt":100,"activeRuns":{},"settledRuns":{},"deletedRunIds":{"__proto__":123,"ok":456},"questionNotes":{"constructor":{"canonicalId":1,"text":"bad","updatedAt":1}}}',
    )
    const report = sanitizeProgressWithReport(poisoned)
    expect(report.droppedDeletedIds).toBe(1)
    expect(report.droppedNotes).toBe(1)
    expect(report.progress.deletedRunIds.ok).toBe(456)

    const pA = {
      ...createEmptyProgress(),
      updatedAt: 100,
      questionNotes: {
        '2': { canonicalId: 2, text: 'b', updatedAt: 1 },
        '1': { canonicalId: 1, text: 'a', updatedAt: 1 },
      },
    }
    const pB = {
      ...createEmptyProgress(),
      updatedAt: 999,
      questionNotes: {
        '1': { canonicalId: 1, text: 'a', updatedAt: 1 },
        '2': { canonicalId: 2, text: 'b', updatedAt: 1 },
      },
    }
    expect(canonicalProgressFingerprint(pA)).toBe(canonicalProgressFingerprint(pB))
  })

  it('keeps active run merge strictly commutative when only paperYear or isFullPaper differ, and quarantines mismatched note keys or negative settled scores', () => {
    const baseActive = {
      id: 'run_meta',
      subjectCode: 'fire_technical',
      title: '2026年真题',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      currentIndex: 0,
      drafts: {},
      createdAt: 100,
      updatedAt: 500,
    }
    const p1: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      activeRuns: { run_meta: { ...baseActive, paperYear: '2026', isFullPaper: true } },
    }
    const p2: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      activeRuns: { run_meta: { ...baseActive, paperYear: '2026', isFullPaper: false } },
    }
    expect(mergeProgress(p1, p2)).toEqual(mergeProgress(p2, p1))

    const report = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 1000,
      activeRuns: {},
      settledRuns: {
        emptyQs: {
          id: 'emptyQs',
          subjectCode: 'fire_technical',
          title: '空题列表',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [],
          items: [],
          totalScore: 0,
          maxScore: 0,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: 200,
        },
        negScore: {
          id: 'negScore',
          subjectCode: 'fire_technical',
          title: '负分异常',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [],
          totalScore: -5,
          maxScore: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: 200,
        },
      },
      deletedRunIds: {},
      questionNotes: {
        wrongKey: { canonicalId: 903662, text: '键与canonicalId不一致', updatedAt: 100 },
        '903662': { canonicalId: 903662, text: '合法笔记', updatedAt: 100 },
      },
    })

    expect(report.droppedSettledRuns).toBe(2)
    expect(report.droppedNotes).toBe(1)
    expect(Object.keys(report.progress.questionNotes)).toEqual(['903662'])
  })

  it('quarantines settled and active runs with internal consistency mismatches while keeping valid historical backups lossless', () => {
    const validSettled = {
      id: 'valid_multi',
      subjectCode: 'fire_technical',
      title: '2026年真题',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1, 2, 3, 4],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct' as const,
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 2,
          canonicalId: 2,
          selected: ['A'],
          correctOptionIds: ['A', 'B'],
          outcome: 'omission' as const,
          earnedScore: 0.5,
          maxScore: 2,
          note: '少选',
          noteUpdatedAt: 100,
        },
        {
          questionId: 3,
          canonicalId: 3,
          selected: ['C'],
          correctOptionIds: ['A'],
          outcome: 'wrong' as const,
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 4,
          canonicalId: 4,
          selected: [],
          correctOptionIds: ['B'],
          outcome: 'skipped' as const,
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1.5,
      maxScore: 5,
      correctCount: 1,
      omissionCount: 1,
      wrongCount: 1,
      skippedCount: 1,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 200,
    }

    const baseActive = {
      id: 'valid_active',
      subjectCode: 'fire_technical',
      title: '进行中',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [10, 20],
      currentIndex: 1,
      drafts: {
        '10': { selected: ['A'], excluded: [], note: '', updatedAt: 100 },
      },
      createdAt: 100,
      updatedAt: 150,
    }

    const report = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 1000,
      activeRuns: {
        valid_active: baseActive,
        oob_index: { ...baseActive, id: 'oob_index', currentIndex: 2 },
        float_index: { ...baseActive, id: 'float_index', currentIndex: 0.5 },
        dup_qids: { ...baseActive, id: 'dup_qids', questionIds: [10, 10], currentIndex: 0 },
        stray_draft: {
          ...baseActive,
          id: 'stray_draft',
          drafts: { '999': { selected: ['A'], excluded: [], note: '', updatedAt: 100 } },
        },
      },
      settledRuns: {
        valid_multi: validSettled,
        extra_item: {
          ...validSettled,
          id: 'extra_item',
          questionIds: [1],
          items: [validSettled.items[0], validSettled.items[1]],
        },
        dup_items: {
          ...validSettled,
          id: 'dup_items',
          questionIds: [1, 2],
          items: [validSettled.items[0], validSettled.items[0]],
          totalScore: 2,
          maxScore: 2,
          correctCount: 2,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
        },
        inflated_totals: {
          ...validSettled,
          id: 'inflated_totals',
          totalScore: 999,
          maxScore: 5,
          correctCount: 999,
        },
        swapped_counts: {
          ...validSettled,
          id: 'swapped_counts',
          correctCount: 2,
          omissionCount: 0,
        },
        item_over_max: {
          ...validSettled,
          id: 'item_over_max',
          questionIds: [1],
          items: [{ ...validSettled.items[0], earnedScore: 5, maxScore: 1 }],
          totalScore: 5,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
        },
        outcome_mismatch: {
          ...validSettled,
          id: 'outcome_mismatch',
          questionIds: [1],
          items: [{ ...validSettled.items[0], outcome: 'wrong' }],
          totalScore: 1,
          maxScore: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 1,
          skippedCount: 0,
        },
        skipped_with_selection: {
          ...validSettled,
          id: 'skipped_with_selection',
          questionIds: [4],
          items: [{ ...validSettled.items[3], selected: ['B'], outcome: 'skipped', earnedScore: 0 }],
          totalScore: 0,
          maxScore: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 1,
        },
      },
      deletedRunIds: {},
      questionNotes: {},
    })

    expect(Object.keys(report.progress.activeRuns)).toEqual(['valid_active'])
    expect(report.droppedActiveRuns).toBe(4)
    expect(Object.keys(report.progress.settledRuns)).toEqual(['valid_multi'])
    expect(report.droppedSettledRuns).toBe(7)
    expect(report.progress.settledRuns.valid_multi).toEqual(validSettled)
  })

  it('preserves search scopeKind and shuffleQuestions/shuffleOptions flags commutatively', () => {
    const runA = {
      id: 'search_run_1',
      subjectCode: 'fire_technical',
      title: '检索「防火间距」',
      subtitle: '技术实务 · 共 1 题',
      scopeKind: 'search' as const,
      shuffleQuestions: true,
      shuffleOptions: true,
      mode: 'study' as const,
      questionIds: [1],
      currentIndex: 0,
      drafts: {},
      createdAt: 100,
      updatedAt: 200,
    }
    const sanitized = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 200,
      activeRuns: { search_run_1: runA },
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
    })
    expect(sanitized.droppedActiveRuns).toBe(0)
    expect(sanitized.progress.activeRuns.search_run_1?.scopeKind).toBe('search')
    expect(sanitized.progress.activeRuns.search_run_1?.shuffleQuestions).toBe(true)
    expect(sanitized.progress.activeRuns.search_run_1?.shuffleOptions).toBe(true)

    const p1: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      activeRuns: { search_run_1: runA },
    }
    const p2: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      activeRuns: { search_run_1: { ...runA, shuffleOptions: false } },
    }
    expect(mergeProgress(p1, p2)).toEqual(mergeProgress(p2, p1))
  })

  it('merges flagged drafts, active elapsedMs, and starredQuestions commutatively & associatively and quarantines bad starred records', () => {
    const baseRun = {
      id: 'run_flag_timer',
      subjectCode: 'fire_technical',
      title: '模拟',
      subtitle: '技术实务',
      scopeKind: 'mock' as const,
      mode: 'exam' as const,
      timerLimitSec: 9000,
      questionIds: [1],
      currentIndex: 0,
      createdAt: 100,
      updatedAt: 200,
    }

    const devA: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      activeRuns: {
        [baseRun.id]: {
          ...baseRun,
          elapsedMs: 120_000,
          drafts: {
            1: { selected: ['A'], excluded: [], note: '', flagged: true, updatedAt: 200 },
          },
        },
      },
      starredQuestions: {
        '1': { canonicalId: 1, starred: true, updatedAt: 200 },
      },
    }

    const devB: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 300,
      activeRuns: {
        [baseRun.id]: {
          ...baseRun,
          elapsedMs: 250_000,
          updatedAt: 300,
          drafts: {
            1: { selected: ['A'], excluded: [], note: '', flagged: false, updatedAt: 300 },
          },
        },
      },
      starredQuestions: {
        '1': { canonicalId: 1, starred: false, updatedAt: 300 },
        '2': { canonicalId: 2, starred: true, updatedAt: 250 },
      },
    }

    const devC: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 280,
      starredQuestions: {
        '2': { canonicalId: 2, starred: false, updatedAt: 220 },
      },
    }

    const ab = mergeProgress(devA, devB)
    const ba = mergeProgress(devB, devA)
    expect(ab).toEqual(ba)
    expect(ab.activeRuns[baseRun.id]?.elapsedMs).toBe(250_000)
    expect(ab.activeRuns[baseRun.id]?.drafts[1]?.flagged).toBeUndefined()
    expect(ab.starredQuestions?.['1']?.starred).toBe(false)
    expect(ab.starredQuestions?.['2']?.starred).toBe(true)

    const ab_c = mergeProgress(ab, devC)
    const a_bc = mergeProgress(devA, mergeProgress(devB, devC))
    expect(ab_c).toEqual(a_bc)

    const sanitized = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: 300,
      activeRuns: {},
      settledRuns: {},
      deletedRunIds: {},
      questionNotes: {},
      starredQuestions: {
        '10': { canonicalId: 10, starred: true, updatedAt: 100 },
        '99': { canonicalId: 10, starred: true, updatedAt: 100 }, // mismatched key
        bad: { canonicalId: -1, starred: 'yes', updatedAt: 100 },
      },
    })
    expect(sanitized.droppedStarred).toBe(2)
    expect(Object.keys(sanitized.progress.starredQuestions ?? {})).toEqual(['10'])
  })

  it('deep-clones mistakeAnnotation in cloneProgress and keeps settled merge commutative when only noteUpdatedAt differs (P2-1/P3)', () => {
    const baseItem = {
      questionId: 1,
      canonicalId: 1,
      selected: ['A'],
      correctOptionIds: ['B'],
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 1,
      note: '原笔记',
      noteUpdatedAt: 100,
      mistakeAnnotation: {
        reasons: ['concept_unclear' as const],
        note: '概念不清',
        updatedAt: 200,
      },
    }
    const baseRun = {
      id: 's_clone',
      subjectCode: 'fire_technical',
      title: '测试',
      subtitle: '',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      items: [baseItem],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 0,
      startedAt: 50,
      settledAt: 100,
      updatedAt: 200,
    }
    const orig: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      settledRuns: { s_clone: baseRun },
    }

    const cloned = cloneProgress(orig)
    cloned.settledRuns.s_clone.items[0].mistakeAnnotation!.reasons.push('careless_reading')
    cloned.settledRuns.s_clone.items[0].mistakeAnnotation!.note = '已修改'
    expect(orig.settledRuns.s_clone.items[0].mistakeAnnotation!.reasons).toEqual(['concept_unclear'])
    expect(orig.settledRuns.s_clone.items[0].mistakeAnnotation!.note).toBe('概念不清')

    // Equal settledAt with differing item.noteUpdatedAt must remain strictly commutative
    const peer: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 200,
      settledRuns: {
        s_clone: {
          ...baseRun,
          items: [{ ...baseItem, noteUpdatedAt: 150 }],
        },
      },
    }
    expect(mergeProgress(orig, peer)).toEqual(mergeProgress(peer, orig))
  })

  it('rejects negative timestamps, deduplicates/strips empty option strings, and normalizes cross-collection runId conflicts (P2-6)', () => {
    const validSettled = {
      id: 'run_conflict_settled',
      subjectCode: 'fire_technical',
      title: '冲突测试',
      subtitle: '',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [1],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A', 'A', '', '  '],
          correctOptionIds: ['A', '', 'A'],
          acceptedAnswerSets: [['A', '', 'A'], ['']],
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

    const report = sanitizeProgressWithReport({
      schemaVersion: 1,
      updatedAt: -10,
      activeRuns: {
        run_conflict_settled: {
          id: 'run_conflict_settled',
          subjectCode: 'fire_technical',
          title: '应被 settled 覆盖',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 100,
          updatedAt: 150,
        },
        run_conflict_deleted: {
          id: 'run_conflict_deleted',
          subjectCode: 'fire_technical',
          title: '应被 deleted 覆盖',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 100,
          updatedAt: 150,
        },
        run_neg_ts: {
          id: 'run_neg_ts',
          subjectCode: 'fire_technical',
          title: '负时间戳',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: -1,
          updatedAt: 100,
        },
        run_clean_draft: {
          id: 'run_clean_draft',
          subjectCode: 'fire_technical',
          title: '选项去重',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {
            '1': {
              selected: ['B', '', 'B', '  '],
              excluded: ['C', 'C', ''],
              note: '',
              updatedAt: 100,
            },
          },
          createdAt: 100,
          updatedAt: 100,
        },
      },
      settledRuns: {
        run_conflict_settled: validSettled,
        run_conflict_deleted: { ...validSettled, id: 'run_conflict_deleted' },
        run_neg_settled: { ...validSettled, id: 'run_neg_settled', settledAt: -5 },
      },
      deletedRunIds: {
        run_conflict_deleted: 300,
      },
      questionNotes: {
        '1': { canonicalId: 1, text: '负时间戳笔记', updatedAt: -1 },
      },
      starredQuestions: {
        '1': { canonicalId: 1, starred: true, updatedAt: -1 },
      },
    })

    expect(report.progress.updatedAt).toBeGreaterThanOrEqual(0)
    expect(report.droppedActiveRuns).toBe(1)
    expect(report.droppedSettledRuns).toBe(1)
    expect(report.droppedNotes).toBe(1)
    expect(report.droppedStarred).toBe(1)
    // deletedRunIds > settledRuns > activeRuns
    expect(report.progress.settledRuns.run_conflict_deleted).toBeUndefined()
    expect(report.progress.activeRuns.run_conflict_deleted).toBeUndefined()
    expect(report.progress.settledRuns.run_conflict_settled).toBeDefined()
    expect(report.progress.activeRuns.run_conflict_settled).toBeUndefined()
    // Option deduplication & empty string stripping
    expect(report.progress.activeRuns.run_clean_draft.drafts[1].selected).toEqual(['B'])
    expect(report.progress.activeRuns.run_clean_draft.drafts[1].excluded).toEqual(['C'])
    expect(report.progress.settledRuns.run_conflict_settled.items[0].selected).toEqual(['A'])
    expect(report.progress.settledRuns.run_conflict_settled.items[0].correctOptionIds).toEqual(['A'])
    expect(report.progress.settledRuns.run_conflict_settled.items[0].acceptedAnswerSets).toEqual([['A']])
  })

  it('clears runs with tombstones by default while preserving notes, stars, and promptTemplate across merges', () => {
    const progress: SyncableProgress = {
      schemaVersion: 1,
      updatedAt: 5000,
      activeRuns: {
        active_1: {
          id: 'active_1',
          subjectCode: 'fire_technical',
          title: '进行中练习',
          subtitle: '1 题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          drafts: {},
          createdAt: 1000,
          updatedAt: 5000,
        },
      },
      settledRuns: {
        settled_1: {
          id: 'settled_1',
          subjectCode: 'fire_technical',
          title: '已结算练习',
          subtitle: '1 题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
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
          startedAt: 1000,
          settledAt: 2000,
          updatedAt: 2000,
        },
      },
      deletedRunIds: {},
      questionNotes: {
        '1': { canonicalId: 1, text: '核心考点笔记', updatedAt: 4000 },
      },
      starredQuestions: {
        '1': { canonicalId: 1, starred: true, updatedAt: 4000 },
      },
      promptTemplate: { text: '自定义模板', updatedAt: 3000 },
    }

    const cleared = clearProgressRecords(progress, {}, 6000)
    expect(cleared.changed).toBe(true)
    expect(cleared.clearedSettledCount).toBe(1)
    expect(cleared.clearedActiveCount).toBe(1)
    expect(cleared.clearedNoteCount).toBe(0)
    expect(cleared.clearedStarredCount).toBe(0)
    expect(cleared.progress.settledRuns).toEqual({})
    expect(cleared.progress.activeRuns).toEqual({})
    expect(cleared.progress.deletedRunIds.settled_1).toBe(6000)
    expect(cleared.progress.deletedRunIds.active_1).toBe(6000)
    expect(cleared.progress.questionNotes['1']?.text).toBe('核心考点笔记')
    expect(cleared.progress.starredQuestions?.['1']?.starred).toBe(true)
    expect(cleared.progress.promptTemplate?.text).toBe('自定义模板')

    // Merging with an older peer snapshot must NOT resurrect cleared runs
    const merged = mergeProgress(cleared.progress, progress)
    expect(merged.settledRuns).toEqual({})
    expect(merged.activeRuns).toEqual({})
    expect(merged.questionNotes['1']?.text).toBe('核心考点笔记')
  })

  it('wipes notes and starred flags with bumped LWW timestamps even when local clock lags, and returns changed=false on empty', () => {
    const empty = { ...createEmptyProgress(), updatedAt: 1234 }
    const noOp = clearProgressRecords(empty, { includeNotes: true, includeStarred: true }, 9999)
    expect(noOp.changed).toBe(false)
    expect(noOp.progress).toBe(empty)

    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 8000,
      questionNotes: {
        '10': { canonicalId: 10, text: '待清除笔记', updatedAt: 9000 },
        '11': { canonicalId: 11, text: '', updatedAt: 100 },
      },
      starredQuestions: {
        '10': { canonicalId: 10, starred: true, updatedAt: 9000 },
        '11': { canonicalId: 11, starred: false, updatedAt: 100 },
      },
    }

    // Pass now=5000 (older than existing updatedAt=9000) to verify clock-skew protection
    const wiped = clearProgressRecords(progress, { includeNotes: true, includeStarred: true }, 5000)
    expect(wiped.changed).toBe(true)
    expect(wiped.clearedNoteCount).toBe(1)
    expect(wiped.clearedStarredCount).toBe(1)
    expect(wiped.progress.questionNotes['10']).toEqual({
      canonicalId: 10,
      text: '',
      updatedAt: 9001,
    })
    expect(wiped.progress.questionNotes['11']?.updatedAt).toBe(100)
    expect(wiped.progress.starredQuestions?.['10']).toEqual({
      canonicalId: 10,
      starred: false,
      updatedAt: 9001,
    })
    expect(wiped.progress.starredQuestions?.['11']?.updatedAt).toBe(100)

    const merged = mergeProgress(wiped.progress, progress)
    expect(merged.questionNotes['10']?.text).toBe('')
    expect(merged.starredQuestions?.['10']?.starred).toBe(false)

    const sanitized = sanitizeProgressWithReport(wiped.progress)
    expect(sanitized.droppedNotes).toBe(0)
    expect(sanitized.droppedStarred).toBe(0)
  })

  it('filters merged active-run drafts to the winning questionIds set', () => {
    const base = createEmptyProgress()
    const active = {
      id: 'run1',
      subjectCode: 'fire_technical',
      title: '边界草稿',
      subtitle: '',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      currentIndex: 0,
      drafts: {
        1: { selected: ['A'], excluded: [], note: '', updatedAt: 100 },
        2: { selected: ['B'], excluded: [], note: '越界', updatedAt: 200 },
      },
      createdAt: 10,
      updatedAt: 200,
    }
    const merged = mergeProgress(
      { ...base, activeRuns: { run1: active } },
      { ...base, activeRuns: { run1: { ...active, updatedAt: 300 } } },
    )
    expect(Object.keys(merged.activeRuns.run1.drafts)).toEqual(['1'])
  })

  it('normalizes zero tombstones, elapsedMs, revealed flags, and review timestamps before CRDT comparison', () => {
    const raw: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      deletedRunIds: { gone: 0 },
      activeRuns: {
        run1: {
          id: 'run1',
          subjectCode: 'fire_technical',
          title: '零值',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          currentIndex: 0,
          elapsedMs: 0,
          drafts: {
            1: { selected: [], excluded: [], note: '', revealed: false, updatedAt: 100 },
          },
          createdAt: 100,
          updatedAt: 200,
        },
      },
      settledRuns: {
        settled1: {
          id: 'settled1',
          subjectCode: 'fire_technical',
          title: '零时间',
          subtitle: '',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
              reviewNote: '',
              reviewNoteUpdatedAt: 0,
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
        },
      },
    }

    const normalized = sanitizeProgressWithReport(raw).progress
    expect(normalized.deletedRunIds.gone).toBeUndefined()
    expect(normalized.activeRuns.run1.elapsedMs).toBeUndefined()
    expect(normalized.activeRuns.run1.drafts[1].revealed).toBeUndefined()
    expect(normalized.settledRuns.settled1.items[0].reviewNoteUpdatedAt).toBeUndefined()

    const merged = mergeProgress(normalized, normalized)
    expect(canonicalProgressFingerprint(merged)).toBe(canonicalProgressFingerprint(normalized))
    expect(canonicalProgressFingerprint(mergeProgress(normalized, raw))).toBe(
      canonicalProgressFingerprint(mergeProgress(raw, normalized)),
    )
  })

  it('sanitizes and deterministically caps starredTables up to 5000 entries', () => {
    const rawTables: Record<string, unknown> = {
      '': { tableId: '', starred: true, updatedAt: 10 },
      badKeyMismatch: { tableId: 'other', starred: true, updatedAt: 10 },
      ' padded ': { tableId: ' padded ', starred: true, updatedAt: 10 },
      ['x'.repeat(161)]: { tableId: 'x'.repeat(161), starred: true, updatedAt: 10 },
    }
    for (let i = 0; i < 5005; i++) {
      const id = `fire_technical:kp_${String(i).padStart(4, '0')}:t0`
      rawTables[id] = { tableId: id, starred: i % 2 === 0, updatedAt: i === 5004 ? 10_000 : 1000 + i }
    }
    const raw = {
      ...createEmptyProgress(),
      starredTables: rawTables,
    }

    const report = sanitizeProgressWithReport(raw)
    expect(report.droppedStarred).toBe(4 + 5)
    const kept = report.progress.starredTables ?? {}
    expect(Object.keys(kept)).toHaveLength(5000)
    // Oldest entries (updatedAt 1000..1004, keys kp_0000..kp_0004) are dropped deterministically
    expect(kept['fire_technical:kp_0000:t0']).toBeUndefined()
    expect(kept['fire_technical:kp_0004:t0']).toBeUndefined()
    expect(kept['fire_technical:kp_0005:t0']?.updatedAt).toBe(1005)
    expect(kept['fire_technical:kp_5004:t0']?.updatedAt).toBe(10_000)
  })

  it('counts malformed appliedCloudClears and promptTemplate entries in droppedMeta', () => {
    const raw = {
      ...createEmptyProgress(),
      appliedCloudClears: {
        'valid-clear': true,
        '': true,
        badValue: false,
      },
      promptTemplate: {
        text: 123,
        updatedAt: -5,
      },
    }
    const report = sanitizeProgressWithReport(raw)
    expect(report.droppedMeta).toBe(3)
    expect(report.progress.appliedCloudClears).toEqual({ 'valid-clear': true })
    expect(report.progress.promptTemplate).toBeUndefined()
  })

  it('merges starredTables commutatively via LWW with true tie-break, backup restore, and clear cutoffs', () => {
    const a: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 500,
      starredTables: {
        t1: { tableId: 't1', starred: true, updatedAt: 100 },
        t2: { tableId: 't2', starred: false, updatedAt: 300 },
        t3: { tableId: 't3', starred: true, updatedAt: 200 },
      },
    }
    const b: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 600,
      starredTables: {
        t1: { tableId: 't1', starred: false, updatedAt: 100 },
        t2: { tableId: 't2', starred: true, updatedAt: 250 },
        t4: { tableId: 't4', starred: true, updatedAt: 400 },
      },
    }

    const ab = mergeProgress(a, b)
    const ba = mergeProgress(b, a)
    expect(canonicalProgressFingerprint(ab)).toBe(canonicalProgressFingerprint(ba))
    expect(ab.starredTables?.t1).toEqual({ tableId: 't1', starred: true, updatedAt: 100 })
    expect(ab.starredTables?.t2).toEqual({ tableId: 't2', starred: false, updatedAt: 300 })
    expect(ab.starredTables?.t3).toEqual({ tableId: 't3', starred: true, updatedAt: 200 })
    expect(ab.starredTables?.t4).toEqual({ tableId: 't4', starred: true, updatedAt: 400 })

    // Clear with includeStarred=false keeps starredTables untouched
    const keepStar = clearProgressRecords(ab, { includeStarred: false }, 900)
    expect(keepStar.progress.starredTables?.t1?.starred).toBe(true)

    // Clear up to cutoff=250 clears t1 (100) and t3 (200) while preserving newer t4 (400)
    const partialClear = clearProgressRecordsUpTo(ab, { includeStarred: true }, 250)
    expect(partialClear.clearedStarredCount).toBe(2)
    expect(partialClear.progress.starredTables?.t1).toEqual({ tableId: 't1', starred: false, updatedAt: 250 })
    expect(partialClear.progress.starredTables?.t3).toEqual({ tableId: 't3', starred: false, updatedAt: 250 })
    expect(partialClear.progress.starredTables?.t4).toEqual({ tableId: 't4', starred: true, updatedAt: 400 })

    // Clock-skew protection: clear at older timestamp bumps updatedAt past existing updatedAt
    const skewedClear = clearProgressRecords(ab, { includeStarred: true }, 50)
    expect(skewedClear.progress.starredTables?.t4).toEqual({ tableId: 't4', starred: false, updatedAt: 401 })

    // Backup restore revives unstarred table cleanly
    const restored = restoreProgressFromBackup(skewedClear.progress, a, 1000)
    expect(restored.importedStarredCount).toBe(2)
    expect(restored.restoredStarredCount).toBe(2)
    expect(restored.skippedStarredCount).toBe(1)
    expect(restored.progress.starredTables?.t1?.starred).toBe(true)
    expect(restored.progress.starredTables?.t3?.starred).toBe(true)
    expect(restored.progress.starredTables?.t2?.starred).toBe(false)
  })

  it('migrates legacy starredTableIds once without overwriting existing records or exceeding 500 cap', () => {
    const current: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 100,
      starredTables: {
        'fire_technical:existing:t0': { tableId: 'fire_technical:existing:t0', starred: false, updatedAt: 250 },
      },
    }
    const legacyList = [
      'fire_technical:existing:t0',
      '  fire_technical:kp1:t0 ',
      '',
      '__proto__',
      'x'.repeat(161),
      ...Array.from({ length: 505 }, (_, i) => `fire_case:kp_${i}:t0`),
    ]

    const res = migrateLegacyStarredTables(current, legacyList, 500)
    expect(res.migratedCount).toBe(499)
    expect(Object.keys(res.progress.starredTables ?? {})).toHaveLength(500)
    // Existing tombstone must remain unstarred at timestamp 250
    expect(res.progress.starredTables?.['fire_technical:existing:t0']).toEqual({
      tableId: 'fire_technical:existing:t0',
      starred: false,
      updatedAt: 250,
    })
    expect(res.progress.starredTables?.['fire_technical:kp1:t0']).toEqual({
      tableId: 'fire_technical:kp1:t0',
      starred: true,
      updatedAt: 500,
    })

    const noop = migrateLegacyStarredTables(res.progress, ['fire_technical:kp1:t0'], 600)
    expect(noop.migratedCount).toBe(0)
    expect(noop.progress).toBe(res.progress)
  })

  it('uses same-reference fast path in mergeSettledRun without mutating original', () => {
    const run: SettledRun = {
      id: 'same_ref_run',
      subjectCode: 'fire_technical',
      title: '2026年真题',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      items: [],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 100,
      settledAt: 200,
      updatedAt: 200,
    }
    const merged = mergeSettledRun(run, run)
    expect(merged).not.toBe(run)
    expect(merged).toEqual(run)
  })

  it('keeps field-level merging for conflicting updates with the same immutable settled identity', () => {
    const item = {
      questionId: 1,
      canonicalId: 1,
      selected: ['A'],
      correctOptionIds: ['A'],
      outcome: 'correct' as const,
      earnedScore: 1,
      maxScore: 1,
      note: '',
      noteUpdatedAt: 100,
    }
    const run = {
      id: 'same_identity_run',
      subjectCode: 'fire_technical',
      title: '2026年真题',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [1],
      items: [item],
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
    const withReview: SettledRun = {
      ...run,
      updatedAt: 250,
      items: [{ ...item, reviewNote: 'A 端复盘', reviewNoteUpdatedAt: 250 }],
    }
    const withMistake: SettledRun = {
      ...run,
      updatedAt: 400,
      items: [
        {
          ...item,
          mistakeAnnotation: { reasons: ['concept_unclear'], note: 'B 端错因', updatedAt: 350 },
        },
      ],
    }

    const merged = mergeSettledRun(withReview, withMistake, { preferNewerOnConflict: true })
    expect(merged.updatedAt).toBe(400)
    expect(merged.items[0].reviewNote).toBe('A 端复盘')
    expect(merged.items[0].mistakeAnnotation?.note).toBe('B 端错因')
  })

  it('converges deterministically regardless of mistakeAnnotation.reasons order and omits empty rubricScores', () => {
    const makeRunWithOrder = (reasons: Array<'careless_reading' | 'concept_unclear'>, includeEmptyRubric: boolean) => ({
      ...createEmptyProgress(),
      updatedAt: 500,
      settledRuns: {
        r1: {
          id: 'r1',
          subjectCode: 'fire_case',
          title: '2025年真题',
          subtitle: '案例分析',
          scopeKind: 'annual' as const,
          mode: 'study' as const,
          questionIds: [3],
          items: [
            {
              questionId: 3,
              canonicalId: 3,
              questionType: 'short_answer' as const,
              selected: [],
              correctOptionIds: [],
              textAnswer: '回答',
              note: '',
              noteUpdatedAt: 100,
              outcome: 'wrong' as const,
              earnedScore: 0,
              maxScore: 4,
              gradingStatus: 'self' as const,
              ...(includeEmptyRubric ? { rubricScores: {} } : {}),
              mistakeAnnotation: {
                reasons,
                note: '复盘错因',
                updatedAt: 500,
              },
            },
          ],
          totalScore: 0,
          maxScore: 4,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 1,
          skippedCount: 0,
          startedAt: 100,
          settledAt: 200,
          updatedAt: 500,
        },
      },
    })

    const left = makeRunWithOrder(['concept_unclear', 'careless_reading'], true)
    const right = makeRunWithOrder(['careless_reading', 'concept_unclear'], false)
    expect(canonicalProgressFingerprint(cloneProgress(left))).toBe(canonicalProgressFingerprint(cloneProgress(right)))

    const mergedLR = mergeProgress(left, right)
    const mergedRL = mergeProgress(right, left)
    expect(canonicalProgressFingerprint(mergedLR)).toBe(canonicalProgressFingerprint(mergedRL))
    expect(mergedLR.settledRuns.r1.items[0].mistakeAnnotation?.reasons).toEqual(['careless_reading', 'concept_unclear'])
    expect(mergedLR.settledRuns.r1.items[0].rubricScores).toBeUndefined()
  })
})
