import { describe, expect, it } from 'vitest'
import { computeAnswerDigest, type AiGradeBinding } from '../lib/aiGradeBinding'
import { buildAiGradingSchemaSnippet } from '../lib/aiGradeImport'
import type { Question } from '../types'

function makeSubjectiveQuestion(id: number, rubricIds: readonly string[]): Question {
  return {
    id,
    canonicalId: id,
    sourceKey: `2025-${id}`,
    year: '2025',
    questionNo: id,
    sourceLabel: `2025年·第${id}题`,
    type: 'short_answer',
    stem: `主观题 ${id} 题干`,
    options: [],
    correctOptionIds: [],
    referenceAnswer: '参考答案',
    maxScore: rubricIds.length * 2,
    rubric: rubricIds.map((rubricId) => ({ id: rubricId, text: `要点${rubricId}`, score: 2 })),
    explanation: '解析',
    kpIds: [],
  }
}

function makeObjectiveQuestion(id: number): Question {
  return {
    ...makeSubjectiveQuestion(id, ['r1']),
    type: 'single_choice',
    options: [
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ],
    correctOptionIds: ['A'],
  }
}

describe('buildAiGradingSchemaSnippet', () => {
  const questions: Question[] = [
    makeSubjectiveQuestion(910025, ['r1', 'r2']),
    makeObjectiveQuestion(910026),
    makeSubjectiveQuestion(910027, ['r3']),
    makeSubjectiveQuestion(910028, ['r4', 'r5']),
  ]
  const answerTextByQid = new Map<number, string>([
    [910025, '第一题作答'],
    [910027, '第二题作答'],
    [910028, '第三题作答'],
  ])
  const binding: AiGradeBinding = {
    runId: 'run-all-subjective',
    answerDigests: new Map(
      Array.from(answerTextByQid, ([questionId, text]) => [questionId, computeAnswerDigest(text)]),
    ),
  }

  it('includes every subjective question with runId, answerDigest, rubricScores keys, and placeholder comment', () => {
    const snippet = buildAiGradingSchemaSnippet(questions, binding)
    const parsed = JSON.parse(snippet) as {
      runId?: string
      grades: Array<{
        questionId: number
        answerDigest?: string
        rubricScores: Record<string, number>
        comment?: string
      }>
    }

    expect(parsed.runId).toBe('run-all-subjective')
    expect(parsed.grades.map((item) => item.questionId)).toEqual([910025, 910027, 910028])
    for (const grade of parsed.grades) {
      expect(grade.answerDigest).toBe(binding.answerDigests.get(grade.questionId))
      expect(grade.answerDigest).toBeTruthy()
      expect(grade.comment).toBe('简述命中点与遗漏点（纯文本，<=200字）')
    }
    expect(parsed.grades[0]?.rubricScores).toEqual({ r1: 0, r2: 0 })
    expect(parsed.grades[1]?.rubricScores).toEqual({ r3: 0 })
    expect(parsed.grades[2]?.rubricScores).toEqual({ r4: 0, r5: 0 })
    expect(snippet).not.toContain('910026')
  })

  it('omits runId and answerDigest when no binding is provided', () => {
    const snippet = buildAiGradingSchemaSnippet(questions)
    const parsed = JSON.parse(snippet) as {
      runId?: string
      grades: Array<{ questionId: number; answerDigest?: string }>
    }

    expect(parsed.runId).toBeUndefined()
    expect(parsed.grades.map((item) => item.questionId)).toEqual([910025, 910027, 910028])
    expect(parsed.grades.every((item) => item.answerDigest === undefined)).toBe(true)
    expect(snippet).not.toContain('runId')
    expect(snippet).not.toContain('answerDigest')
  })
})
