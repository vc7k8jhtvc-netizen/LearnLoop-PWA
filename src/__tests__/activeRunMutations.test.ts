import { describe, expect, it } from 'vitest'
import { applyChangeTextAnswer } from '../hooks/progress/activeRunMutations'
import { createEmptyProgress } from '../lib/merge'
import { mergeProgress } from '../lib/merge/mergeCore'
import type { ActiveRun, SettledRun, SyncableProgress } from '../types'

describe('applyChangeTextAnswer', () => {
  it('preserves a debounced answer as an alternate when another tab settles the run first', () => {
    const runId = 'shared-run'
    const questionId = 21
    const activeRun: ActiveRun = {
      id: runId,
      subjectCode: 'fire_case',
      title: '案例练习',
      subtitle: '共 1 题',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [questionId],
      currentIndex: 0,
      drafts: {
        [questionId]: { selected: [], excluded: [], note: '', textAnswer: '原作答', updatedAt: 100 },
      },
      createdAt: 10,
      updatedAt: 100,
    }
    const submittedRun: SettledRun = {
      id: runId,
      subjectCode: 'fire_case',
      title: '案例练习',
      subtitle: '共 1 题',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [questionId],
      items: [
        {
          questionId,
          canonicalId: questionId,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '原作答',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 0,
      maxScore: 4,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      pendingCount: 1,
      startedAt: 10,
      settledAt: 200,
      updatedAt: 200,
    }
    const tabA: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [runId]: activeRun },
    }
    const tabB: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { [runId]: submittedRun },
    }

    // The remote submit reaches this tab before its 350 ms debounce commits.
    const afterRemoteSubmit = mergeProgress(tabA, tabB)
    expect(afterRemoteSubmit.activeRuns[runId]).toBeUndefined()
    expect(afterRemoteSubmit.settledRuns[runId].items[0].textAnswer).toBe('原作答')

    const afterFlush = applyChangeTextAnswer(afterRemoteSubmit, runId, questionId, '刚输入的作答', 250)
    expect(afterFlush.settledRuns[runId].items[0].textAnswer).toBe('原作答')
    expect(afterFlush.settledRuns[runId].items[0].otherAnswers).toEqual(['刚输入的作答'])

    // A subsequent cross-tab merge keeps the flushed text visible in run history.
    const synced = mergeProgress(tabB, afterFlush)
    expect(synced.settledRuns[runId].items[0].otherAnswers).toEqual(['刚输入的作答'])
  })
})
