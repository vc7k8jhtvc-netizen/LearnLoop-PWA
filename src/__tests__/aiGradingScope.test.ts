import { describe, expect, it } from 'vitest'
import { selectPracticeAiGradingQuestions } from '../components/practice/practiceAiScope'
import { buildPracticeSubjectiveGradingPrompt } from '../components/practice/practicePromptBuilders'
import { computeAnswerDigest } from '../lib/aiGradeBinding'
import type { KnowledgePoint, Question, SettledItem, SettledRun, SubjectPack } from '../types'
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

function makeUnansweredQuestion(base: Question): Question {
  return {
    ...base,
    id: 7,
    canonicalId: 7,
    sourceKey: '2025-7',
    questionNo: 7,
    sourceLabel: '2025年·第7题',
    stem: '第三道未作答简答题',
  }
}

function makeBlankPendingItem(question: Question): SettledItem {
  return {
    questionId: question.id,
    canonicalId: question.canonicalId,
    questionType: 'short_answer',
    selected: [],
    correctOptionIds: [],
    textAnswer: '   ',
    gradingStatus: 'pending',
    outcome: 'skipped',
    earnedScore: 0,
    maxScore: 4,
    note: '',
    noteUpdatedAt: 3,
  }
}

function makePromptContext(
  pack: SubjectPack,
  questions: Question[],
): { qById: Map<number, Question>; kpById: Map<number, KnowledgePoint> } {
  const allQuestions = [...pack.questions, ...questions.filter((q) => !pack.questions.some((pq) => pq.id === q.id))]
  return {
    qById: new Map(allQuestions.map((q) => [q.id, q])),
    kpById: new Map(pack.knowledgePoints.map((kp) => [kp.id, kp])),
  }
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

  it('excludes unanswered subjective questions when answerTextByQid is provided', () => {
    const { questions } = makeMixedFixture()
    const third = makeUnansweredQuestion(questions[1])
    const allQuestions = [...questions, third]
    const answerTextByQid = new Map<number, string>([
      [questions[0].id, '待评作答'],
      [questions[1].id, '已评作答'],
      [third.id, '   '],
    ])

    expect(
      selectPracticeAiGradingQuestions({ isSettled: false, questions: allQuestions, answerTextByQid }).map(
        (question) => question.id,
      ),
    ).toEqual([3, 5])
    // 未传 map 时保持仅按题型筛选的既有行为
    expect(
      selectPracticeAiGradingQuestions({ isSettled: false, questions: allQuestions }).map((question) => question.id),
    ).toEqual([3, 5, 7])
  })

  it('excludes unanswered pending questions from settled runs when answerTextByQid is provided', () => {
    const { questions, settledRun } = makeMixedFixture()
    const third = makeUnansweredQuestion(questions[1])
    const allQuestions = [...questions, third]
    const settledWithBlankPending: SettledRun = {
      ...settledRun,
      questionIds: [...settledRun.questionIds, third.id],
      items: [...settledRun.items, makeBlankPendingItem(third)],
    }
    const answerTextByQid = new Map(
      settledWithBlankPending.items.map((item) => [item.questionId, item.textAnswer ?? '']),
    )

    expect(
      selectPracticeAiGradingQuestions({
        isSettled: true,
        questions: allQuestions,
        settledRun: settledWithBlankPending,
        answerTextByQid,
      }).map((question) => question.id),
    ).toEqual([3])

    // 所有已作答题均已评分时，未作答的待评题不会被当作兜底重评目标
    const onlyBlankPending: SettledRun = {
      ...settledWithBlankPending,
      items: settledWithBlankPending.items.map((item) =>
        item.questionId === questions[0].id ? { ...item, gradingStatus: 'self' as const } : item,
      ),
    }
    const onlyBlankPendingAnswers = new Map(
      onlyBlankPending.items.map((item) => [item.questionId, item.textAnswer ?? '']),
    )
    expect(
      selectPracticeAiGradingQuestions({
        isSettled: true,
        questions: allQuestions,
        settledRun: onlyBlankPending,
        answerTextByQid: onlyBlankPendingAnswers,
      }).map((question) => question.id),
    ).toEqual([3, 5])
  })

  it('builds active-round grading prompts only from answered subjective questions', () => {
    const { pack, questions } = makeMixedFixture()
    const third = makeUnansweredQuestion(questions[1])
    const allQuestions = [...questions, third]
    const { qById, kpById } = makePromptContext(pack, allQuestions)
    const activeDrafts = {
      [questions[0].id]: {
        selected: [],
        excluded: [],
        note: '第一题思路',
        updatedAt: 1,
        textAnswer: '已作答内容',
      },
    }

    const built = buildPracticeSubjectiveGradingPrompt({
      subjectName: pack.subject.name,
      runTitle: '进行中轮次',
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: 'run-active',
      review: {
        currentQuestion: questions[0],
        currentIndex: 0,
        isSettled: false,
        currentDraft: activeDrafts[questions[0].id],
        activeDrafts,
        questions: allQuestions,
        shuffleOptions: false,
        displayedOptions: [],
        currentSelected: [],
        currentScore: null,
        currentFlagged: false,
        noteDraft: '第一题思路',
        stats: new Map(),
        qById,
      },
    })
    expect(built.expectedQuestionIds).toEqual([3])
    expect(built.prompt).toContain('2025年·第3题')
    expect(built.prompt).toContain('已作答内容')
    expect(built.prompt).not.toContain('2025年·第5题')
    expect(built.prompt).not.toContain('2025年·第7题')
    expect(built.prompt).not.toContain('第二道待区分简答题')
    expect(built.prompt).not.toContain('第三道未作答简答题')

    const builtFromCurrentDraft = buildPracticeSubjectiveGradingPrompt({
      subjectName: pack.subject.name,
      runTitle: '进行中轮次',
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: 'run-active',
      review: {
        currentQuestion: questions[0],
        currentIndex: 0,
        isSettled: false,
        currentDraft: {
          selected: [],
          excluded: [],
          note: '',
          updatedAt: 2,
          textAnswer: '当前题实时回退作答',
        },
        activeDrafts: {},
        questions: [questions[0], questions[1]],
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
    expect(builtFromCurrentDraft.expectedQuestionIds).toEqual([3])
    expect(builtFromCurrentDraft.prompt).toContain('当前题实时回退作答')
    expect(builtFromCurrentDraft.prompt).not.toContain('2025年·第5题')
  })

  it('uses live active drafts and mistake annotations in in-progress grading prompts with matching digests', () => {
    const { pack, questions } = makeMixedFixture()
    const { qById, kpById } = makePromptContext(pack, questions)
    const staleDraft = {
      selected: [],
      excluded: [],
      note: '旧笔记',
      updatedAt: 1,
      textAnswer: '旧作答内容',
      mistakeAnnotation: { reasons: ['concept_unclear' as const], note: '旧错因', updatedAt: 1 },
    }
    const liveDraft = {
      ...staleDraft,
      note: '实时笔记',
      updatedAt: 2,
      textAnswer: '实时草稿作答',
      mistakeAnnotation: { reasons: ['concept_confused' as const], note: '实时错因标注', updatedAt: 2 },
    }
    const secondDraft = {
      selected: [],
      excluded: [],
      note: '',
      updatedAt: 1,
      textAnswer: '第二题作答',
      mistakeAnnotation: { reasons: ['memory_error' as const], note: '记忆错因', updatedAt: 1 },
    }
    const built = buildPracticeSubjectiveGradingPrompt({
      subjectName: pack.subject.name,
      runTitle: '进行中轮次',
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: 'run-active-live',
      review: {
        currentQuestion: questions[0],
        currentIndex: 0,
        isSettled: false,
        currentDraft: liveDraft,
        activeDrafts: { [questions[0].id]: staleDraft, [questions[1].id]: secondDraft },
        questions,
        shuffleOptions: false,
        displayedOptions: [],
        currentSelected: [],
        currentScore: null,
        currentFlagged: false,
        noteDraft: '实时笔记',
        stats: new Map(),
        qById,
      },
    })
    expect(built.expectedQuestionIds).toEqual([3, 5])
    expect(built.prompt).toContain('实时草稿作答')
    expect(built.prompt).toContain('实时错因标注')
    expect(built.prompt).toContain('实时笔记')
    expect(built.prompt).not.toContain('旧作答内容')
    expect(built.prompt).not.toContain('旧错因')
    expect(built.prompt).toContain('第二题作答')
    expect(built.prompt).toContain('记忆错因')
    expect(built.prompt).toContain(`answerDigest：\`${computeAnswerDigest('实时草稿作答')}\``)
    expect(built.prompt).toContain(`answerDigest：\`${computeAnswerDigest('第二题作答')}\``)
  })

  it('keeps settled grading prompts free of unanswered pending questions', () => {
    const { pack, questions, settledRun } = makeMixedFixture()
    const third = makeUnansweredQuestion(questions[1])
    const allQuestions = [...questions, third]
    const settledWithBlankPending: SettledRun = {
      ...settledRun,
      questionIds: [...settledRun.questionIds, third.id],
      items: [...settledRun.items, makeBlankPendingItem(third)],
    }
    const { qById, kpById } = makePromptContext(pack, allQuestions)

    const built = buildPracticeSubjectiveGradingPrompt({
      subjectName: pack.subject.name,
      runTitle: settledWithBlankPending.title,
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: settledWithBlankPending.id,
      review: {
        currentQuestion: questions[0],
        currentIndex: 0,
        isSettled: true,
        currentSettledItem: settledWithBlankPending.items[0],
        settledRun: settledWithBlankPending,
        questions: allQuestions,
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
    expect(built.prompt).not.toContain('2025年·第7题')
    expect(built.prompt).not.toContain('第三道未作答简答题')
    expect(built.prompt).toContain('待自评主观题')
  })
})
