import { describe, expect, it } from 'vitest'
import { createEmptyProgress, mergeProgress } from '../lib/merge'
import type { SyncableProgress } from '../types'

describe('mergeProgress', () => {
  it('merges distinct settled runs and preserves newer post-settlement notes without losing data', () => {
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
          items: [{ ...local.settledRuns.r1.items[0], note: '旧笔记', noteUpdatedAt: 160 }],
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
  })
})
