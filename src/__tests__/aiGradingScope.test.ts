import { describe, expect, it } from 'vitest'
import { selectPracticeAiGradingQuestions } from '../components/practice/practiceAiScope'
import { buildPracticeSubjectiveGradingPrompt } from '../components/practice/practicePromptBuilders'
import type { Question, SettledItem, SettledRun, SubjectPack } from '../types'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

function makeMixedFixture(): { pack: SubjectPack; questions: Question[]; settledRun: SettledRun } {
  const pack = makeSampleSubjectPack()
  const first = pack.questions.find((question) => question.id === 3)!
  const second: Question = {
    ...first,
    id: 5,
    canonicalId: 5,
    sourceKey: '2025-5',
    questionNo: 5,
    sourceLabel: '2025年·第5题',
    stem: '第二道待区分简答题',
  }
  pack.questions = [...pack.questions, second]
  const pendingItem: SettledItem = {
    questionId: first.id,
    canonicalId: first.id,
    questionType: 'short_answer',
    selected: [],
    correctOptionIds: [],
    textAnswer: '待评作答',
    gradingStatus: 'pending',
    outcome: 'skipped',
    earnedScore: 0,
    maxScore: 4,
    note: '',
    noteUpdatedAt: 1,
  }
  const reviewedItem: SettledItem = {
    questionId: second.id,
    canonicalId: second.id,
    questionType: 'short_answer',
    selected: [],
    correctOptionIds: [],
    textAnswer: '已评作答',
    gradingStatus: 'self',
    rubricScores: { r1: 1, r2: 1 },
    selfGradedAt: 100,
    outcome: 'correct',
    earnedScore: 4,
    maxScore: 4,
    note: '',
    noteUpdatedAt: 2,
  }
  const settledRun: SettledRun = {
    id: 'run-mixed',
    subjectCode: pack.subject.code,
    title: '混合评分轮次',
    subtitle: '共 2 题',
    scopeKind: 'mock',
    mode: 'exam',
    questionIds: [first.id, second.id],
    items: [pendingItem, reviewedItem],
    totalScore: 4,
    maxScore: 8,
    correctCount: 1,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 1,
    pendingCount: 1,
    startedAt: 1,
    settledAt: 2,
    updatedAt: 3,
  }
  return { pack, questions: [first, second], settledRun }
}

describe('AI grading target scope', () => {
  it('selects only pending subjective questions for mixed settled runs and all questions after grading', () => {
    const { questions, settledRun } = makeMixedFixture()
    expect(
      selectPracticeAiGradingQuestions({ isSettled: true, questions, settledRun }).map((question) => question.id),
    ).toEqual([3])
    expect(
      selectPracticeAiGradingQuestions({ isSettled: false, questions, settledRun }).map((question) => question.id),
    ).toEqual([3, 5])

    const allReviewed: SettledRun = {
      ...settledRun,
      items: settledRun.items.map((item) => ({ ...item, gradingStatus: 'self' as const })),
      pendingCount: undefined,
    }
    expect(
      selectPracticeAiGradingQuestions({ isSettled: true, questions, settledRun: allReviewed }).map(
        (question) => question.id,
      ),
    ).toEqual([3, 5])
  })

  it('keeps the grading prompt limited to the same pending target set', () => {
    const { pack, questions, settledRun } = makeMixedFixture()
    const qById = new Map(pack.questions.map((question) => [question.id, question]))
    const kpById = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
    const built = buildPracticeSubjectiveGradingPrompt({
      provider: 'openai',
      subjectName: pack.subject.name,
      runTitle: settledRun.title,
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: settledRun.id,
      review: {
        currentQuestion: questions[0],
        currentIndex: 0,
        isSettled: true,
        currentSettledItem: settledRun.items[0],
        settledRun,
        questions,
        shuffleOptions: false,
        displayedOptions: [],
        currentSelected: [],
        currentScore: null,
        currentFlagged: false,
        noteDraft: '',
        stats: new Map(),
        qById,
      },
    })
    expect(built.expectedQuestionIds).toEqual([3])
    expect(built.prompt).toContain('2025年·第3题')
    expect(built.prompt).not.toContain('2025年·第5题')
    expect(built.prompt).not.toContain('第二道待区分简答题')
    expect(built.prompt).toContain('待自评主观题')
  })
})
