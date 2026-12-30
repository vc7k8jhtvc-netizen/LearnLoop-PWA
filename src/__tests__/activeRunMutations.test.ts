import { describe, expect, it } from 'vitest'
import {
  applyChangeRunMode,
  applyChangeTextAnswer,
  applyDraftPatch,
  applyUpdateRunTimer,
} from '../hooks/progress/activeRunMutations'
import {
  abandonActiveRun,
  createEmptyProgress,
  mergeProgress,
  preserveNewerLocalRunsAgainstTombstones,
} from '../lib/merge'
import { mergeProgress as mergeCoreProgress } from '../lib/merge/mergeCore'
import { getAbandonedActiveAt } from '../lib/progressSanitize'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import { validateActiveRun } from '../lib/sanitize/validateActive'
import { validateSettledRun } from '../lib/sanitize/validateRuns'
import type { ActiveRun, SettledRun, SyncableProgress } from '../types'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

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

describe('run mode switching and stale subjective grades', () => {
  const pack = makeSampleSubjectPack()
  const questionId = 3
  const runId = 'mode-run'

  function makeGradedStudyRun(): ActiveRun {
    return {
      id: runId,
      subjectCode: pack.subject.code,
      title: '主观案例',
      subtitle: '共 1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [questionId],
      currentIndex: 0,
      drafts: {
        [questionId]: {
          selected: [],
          excluded: [],
          note: '保留笔记',
          textAnswer: '完整作答',
          textAnswerUpdatedAt: 100,
          gradingStatus: 'self',
          rubricScores: { r1: 1, r2: 1 },
          manualScoreOverride: 4,
          selfGradedAt: 120,
          aiComment: '要点齐全',
          revealed: true,
          flagged: true,
          updatedAt: 120,
        },
      },
      createdAt: 10,
      updatedAt: 120,
    }
  }

  it('strips revealed and grading drafts on mode switch and never settles stale study grades', () => {
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [runId]: makeGradedStudyRun() },
    }

    const switchedToExam = applyChangeRunMode(progress, runId, 'exam', 200)
    const examDraft = switchedToExam.activeRuns[runId].drafts[questionId]
    expect(examDraft).toMatchObject({
      textAnswer: '完整作答',
      note: '保留笔记',
      flagged: true,
    })
    expect(examDraft).not.toHaveProperty('gradingStatus')
    expect(examDraft).not.toHaveProperty('rubricScores')
    expect(examDraft).not.toHaveProperty('manualScoreOverride')
    expect(examDraft).not.toHaveProperty('selfGradedAt')
    expect(examDraft).not.toHaveProperty('aiComment')
    expect(examDraft).not.toHaveProperty('revealed')

    const editedExam = applyChangeTextAnswer(switchedToExam, runId, questionId, '考试写错', 300)
    const switchedBack = applyChangeRunMode(editedExam, runId, 'study', 400)
    const { settled } = buildSettledRunFromActive(switchedBack.activeRuns[runId], pack, {}, { now: 500 })
    expect(settled?.items[0]).toMatchObject({
      textAnswer: '考试写错',
      gradingStatus: 'pending',
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: 4,
    })
    expect(settled?.totalScore).toBe(0)
    expect(settled?.pendingCount).toBe(1)
  })

  it('clears stale grading when editing text in exam mode and clears objective reveal on mode switch', () => {
    const run: ActiveRun = {
      id: 'edit-run',
      subjectCode: pack.subject.code,
      title: '混合练习',
      subtitle: '共 2 题',
      scopeKind: 'kp',
      mode: 'exam',
      questionIds: [1, questionId],
      currentIndex: 0,
      drafts: {
        1: { selected: ['A'], excluded: [], revealed: true, note: '', updatedAt: 100 },
        [questionId]: {
          selected: [],
          excluded: [],
          textAnswer: '旧作答',
          textAnswerUpdatedAt: 100,
          gradingStatus: 'ai_assisted',
          rubricScores: { r1: 1, r2: 0.5 },
          selfGradedAt: 120,
          aiComment: '旧评语',
          revealed: true,
          note: '',
          updatedAt: 120,
        },
      },
      createdAt: 10,
      updatedAt: 120,
    }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [run.id]: run },
    }

    const edited = applyChangeTextAnswer(progress, run.id, questionId, '新作答', 200)
    const draft = edited.activeRuns[run.id].drafts[questionId]
    expect(draft.textAnswer).toBe('新作答')
    expect(draft).not.toHaveProperty('gradingStatus')
    expect(draft).not.toHaveProperty('rubricScores')
    expect(draft).not.toHaveProperty('selfGradedAt')
    expect(draft).not.toHaveProperty('aiComment')
    expect(draft).not.toHaveProperty('revealed')

    // Fallback draft patch path also clears stale grading when text changes.
    const patched = applyDraftPatch(progress, {}, run.id, questionId, { textAnswer: '补丁新作答' }, 250)
    const patchedDraft = patched.activeRuns[run.id].drafts[questionId]
    expect(patchedDraft.textAnswer).toBe('补丁新作答')
    expect(patchedDraft).not.toHaveProperty('gradingStatus')
    expect(patchedDraft).not.toHaveProperty('aiComment')
    expect(patchedDraft).not.toHaveProperty('revealed')

    const switched = applyChangeRunMode(progress, run.id, 'study', 300)
    expect(switched.activeRuns[run.id].drafts[1]).not.toHaveProperty('revealed')
    expect(switched.activeRuns[run.id].drafts[1].selected).toEqual(['A'])
  })

  it('keeps study reveal edit guard and keeps exam mode grades from settling even if legacy draft fields remain', () => {
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [runId]: makeGradedStudyRun() },
    }
    const blocked = applyChangeTextAnswer(progress, runId, questionId, '揭示后改答案', 200)
    expect(blocked).toBe(progress)

    const legacyExam = makeGradedStudyRun()
    legacyExam.mode = 'exam'
    const { settled } = buildSettledRunFromActive(legacyExam, pack, {}, { now: 500 })
    expect(settled?.items[0]).toMatchObject({
      gradingStatus: 'pending',
      outcome: 'skipped',
      earnedScore: 0,
    })
  })

  it('discards stale reveal and grading state from a peer after a mode switch', () => {
    const study = makeGradedStudyRun()
    const studyProgress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [runId]: study },
    }
    const examined = applyChangeRunMode(studyProgress, runId, 'exam', 200)
    expect(examined.activeRuns[runId].mode).toBe('exam')
    expect(examined.activeRuns[runId].modeChangedAt).toBe(200)
    expect(validateActiveRun(runId, examined.activeRuns[runId])?.modeChangedAt).toBe(200)

    const mergedAB = mergeProgress(examined, studyProgress)
    const mergedBA = mergeProgress(studyProgress, examined)
    expect(mergedAB).toEqual(mergedBA)
    const mergedDraft = mergedAB.activeRuns[runId].drafts[questionId]
    expect(mergedAB.activeRuns[runId].mode).toBe('exam')
    expect(mergedAB.activeRuns[runId].modeChangedAt).toBe(200)
    expect(mergedDraft).toMatchObject({ textAnswer: '完整作答', note: '保留笔记', flagged: true })
    expect(mergedDraft).not.toHaveProperty('revealed')
    expect(mergedDraft).not.toHaveProperty('revealedAt')
    expect(mergedDraft).not.toHaveProperty('gradingStatus')
    expect(mergedDraft).not.toHaveProperty('rubricScores')
    expect(mergedDraft).not.toHaveProperty('manualScoreOverride')
    expect(mergedDraft).not.toHaveProperty('selfGradedAt')
    expect(mergedDraft).not.toHaveProperty('aiComment')

    const switchedBack = applyChangeRunMode(examined, runId, 'study', 300)
    const mergedBack = mergeProgress(switchedBack, studyProgress)
    expect(mergedBack.activeRuns[runId].mode).toBe('study')
    expect(mergedBack.activeRuns[runId].modeChangedAt).toBe(300)
    expect(mergedBack.activeRuns[runId].drafts[questionId]).not.toHaveProperty('gradingStatus')
    expect(mergedBack.activeRuns[runId].drafts[questionId]).not.toHaveProperty('revealed')
    expect(mergeProgress(mergeProgress(examined, studyProgress), switchedBack)).toEqual(
      mergeProgress(examined, mergeProgress(studyProgress, switchedBack)),
    )

    // A fresh reveal after the switch survives merging with the stale peer.
    const freshReveal = applyDraftPatch(
      examined,
      { [pack.subject.code]: pack },
      runId,
      questionId,
      { revealed: true },
      220,
    )
    const mergedFresh = mergeProgress(freshReveal, studyProgress)
    expect(mergedFresh.activeRuns[runId].drafts[questionId]).toMatchObject({ revealed: true, revealedAt: 220 })
  })

  it('keeps timer-only ticks from advancing versions and sets abandonment after the abandoned draft version', () => {
    const run: ActiveRun = {
      ...makeGradedStudyRun(),
      drafts: {
        [questionId]: {
          ...makeGradedStudyRun().drafts[questionId],
          updatedAt: 500,
        },
      },
      updatedAt: 500,
    }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 500,
      activeRuns: { [runId]: run },
    }

    const ticked = applyUpdateRunTimer(progress, runId, { elapsedMs: 60_000 }, 900)
    expect(ticked.activeRuns[runId].elapsedMs).toBe(60_000)
    expect(ticked.activeRuns[runId].updatedAt).toBe(500)

    // Slow-clock abandonment still lands after the draft's own version.
    const abandoned = abandonActiveRun(ticked, runId, 100)
    const abandonedAt = getAbandonedActiveAt(abandoned.appliedCloudClears, runId)
    expect(abandonedAt).toBeGreaterThan(500)
    const preserved = preserveNewerLocalRunsAgainstTombstones(
      { ...createEmptyProgress(), activeRuns: { [runId]: run } },
      abandoned,
    )
    expect(Object.keys(preserved.activeRuns)).toEqual([runId])
    expect(mergeCoreProgress({ ...createEmptyProgress(), activeRuns: { [runId]: run } }, abandoned).activeRuns).toEqual(
      {},
    )
  })

  it('fills missing rubric points when settling a study-mode graded draft', () => {
    const pack = makeSampleSubjectPack()
    const auditRun: ActiveRun = {
      ...makeGradedStudyRun(),
      drafts: {
        [questionId]: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '仅答第一要点',
          textAnswerUpdatedAt: 100,
          gradingStatus: 'self',
          rubricScores: { r1: 1 },
          selfGradedAt: 120,
          revealed: true,
          revealedAt: 120,
          updatedAt: 120,
        },
      },
    }
    const { settled } = buildSettledRunFromActive(auditRun, pack, {}, { now: 500 })
    expect(settled?.items[0].rubricScores).toEqual({ r1: 1, r2: 0 })
    expect(settled?.items[0].earnedScore).toBe(2)
    expect(validateSettledRun(auditRun.id, JSON.parse(JSON.stringify(settled)))).not.toBeNull()
  })

  it('does not mint fresh draft ids from legacy timestamp-less abandonment markers', () => {
    const peer: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: {
        [runId]: makeGradedStudyRun(),
      },
    }
    const legacyRemote: SyncableProgress = {
      ...createEmptyProgress(),
      appliedCloudClears: { [`abandon-active:${runId}`]: true },
    }
    const preserved = preserveNewerLocalRunsAgainstTombstones(peer, legacyRemote)
    expect(preserved).toBe(peer)
    expect(Object.keys(mergeCoreProgress(peer, legacyRemote).activeRuns)).toEqual([])
  })
})
