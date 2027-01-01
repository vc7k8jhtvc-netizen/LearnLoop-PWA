import { describe, expect, it } from 'vitest'
import { AI_DEEPSEEK_GRADING_USER_TEMPLATE } from '../lib/aiPrompts'
import {
  captureAiGradeVersionSnapshot,
  computeAiGradeVersion,
  computeAnswerDigest,
  matchesAiGradeBinding,
  type AiGradeBinding,
} from '../lib/aiGradeBinding'
import { buildAiGradingSchemaSnippet, findMissingAiGradeQuestionIds, parseAiGradePayload } from '../lib/aiGradeImport'
import { buildReviewPrompt, PROMPT_PRESETS, type ReviewEntry } from '../lib/prompt'
import type { Question } from '../types'

function makeSubjectiveQuestion(id: number): Question {
  return {
    id,
    canonicalId: id,
    sourceKey: `fire_case:2026:${id}`,
    year: '2026',
    questionNo: id % 100,
    sourceLabel: `2026年真题 · 案例四 第${id % 100}问`,
    type: 'short_answer',
    maxScore: 4,
    stem: '指出防火分区问题并说明理由。',
    options: [],
    correctOptionIds: [],
    referenceAnswer: '1. 防火分区超限。',
    rubric: [
      { id: 'r1', text: '防火分区超限', score: 2 },
      { id: 'r2', text: '疏散距离超限', score: 2 },
    ],
    explanation: '依据 GB 55037-2022。',
    kpIds: [901],
  }
}

describe('AI grading receipt binding', () => {
  const q1 = makeSubjectiveQuestion(910025)
  const q2 = makeSubjectiveQuestion(910026)
  const questions = [q1, q2]
  const answer1 = '1. 防火分区面积超限。\n2. 消防车登高操作场地被占用。'
  const answer2 = '排烟口风速不大于 10m/s。'
  const binding: AiGradeBinding = {
    runId: 'run-current-2',
    answerDigests: new Map([
      [910025, computeAnswerDigest(answer1)],
      [910026, computeAnswerDigest(answer2)],
    ]),
  }

  it('computes stable digests across whitespace-only differences and changes on content edits', () => {
    expect(computeAnswerDigest('  答案一 \r\n第二行  ')).toBe(computeAnswerDigest('答案一\n第二行'))
    expect(computeAnswerDigest('答案一\n第二行')).not.toBe(computeAnswerDigest('答案一\n第二行已修改'))
    expect(matchesAiGradeBinding({ runId: 'run-1', answerDigest: computeAnswerDigest('甲') }, 'run-1', '甲')).toBe(true)
    expect(matchesAiGradeBinding({ runId: 'run-old', answerDigest: computeAnswerDigest('甲') }, 'run-1', '甲')).toBe(
      false,
    )
    expect(matchesAiGradeBinding({ runId: 'run-1', answerDigest: computeAnswerDigest('乙') }, 'run-1', '甲')).toBe(
      false,
    )
    // Missing binding fields or an unanswered target must never be treated as a match.
    expect(matchesAiGradeBinding({}, 'run-1', '甲')).toBe(false)
    expect(matchesAiGradeBinding({ runId: 'run-1' }, 'run-1', '甲')).toBe(false)
    expect(matchesAiGradeBinding({ answerDigest: computeAnswerDigest('甲') }, 'run-1', '甲')).toBe(false)
    expect(matchesAiGradeBinding({ runId: 'run-1', answerDigest: computeAnswerDigest('') }, 'run-1', '')).toBe(false)
    expect(matchesAiGradeBinding({ runId: '', answerDigest: computeAnswerDigest('甲') }, '', '甲')).toBe(false)
  })

  it('identifies every expected question omitted from an automatic grade response', () => {
    const items = [{ questionId: 910025 }]
    expect(findMissingAiGradeQuestionIds([910025, 910026], items)).toEqual([910026])
    expect(findMissingAiGradeQuestionIds([910025, 910026], [...items, { questionId: 910026 }])).toEqual([])
  })

  it('captures stable per-question grading versions and detects concurrent grading changes', () => {
    const pendingVersion = computeAiGradeVersion({ gradingStatus: 'pending' })
    expect(pendingVersion).toBe(computeAiGradeVersion(undefined))
    expect(computeAiGradeVersion({ gradingStatus: 'self', selfGradedAt: 100 })).not.toBe(
      computeAiGradeVersion({ gradingStatus: 'self', selfGradedAt: 200 }),
    )
    expect(
      computeAiGradeVersion({
        gradingStatus: 'ai_assisted',
        selfGradedAt: 200,
        rubricScores: { r1: 1, r2: 0.5 },
      }),
    ).not.toBe(
      computeAiGradeVersion({
        gradingStatus: 'ai_assisted',
        selfGradedAt: 200,
        rubricScores: { r1: 1, r2: 0 },
      }),
    )

    const source = new Map([[910025, { gradingStatus: 'pending', selfGradedAt: 0 }]])
    const snapshot = captureAiGradeVersionSnapshot('run-current-2', [910025], source)
    source.set(910025, { gradingStatus: 'self', selfGradedAt: 999 })
    expect(Array.from(snapshot.versionsByQuestionId.keys())).toEqual([910025])
    expect(snapshot.versionsByQuestionId.get(910025)).toBe(pendingVersion)
    expect(snapshot.versionsByQuestionId.has(910026)).toBe(false)
  })

  it('accepts a receipt bound to the current run and answer digest', () => {
    const payload = {
      runId: binding.runId,
      grades: [
        {
          questionId: 910025,
          answerDigest: binding.answerDigests.get(910025),
          rubricScores: { r1: 1, r2: 0.5 },
          comment: '要点命中完整',
        },
      ],
    }
    const parsed = parseAiGradePayload(JSON.stringify(payload), questions, binding)
    expect(parsed.errors).toEqual([])
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0]).toMatchObject({
      questionId: 910025,
      runId: 'run-current-2',
      answerDigest: binding.answerDigests.get(910025),
      computedScore: 3,
    })
  })

  it('rejects missing runId, old-run receipts, and stale/missing answerDigest values', () => {
    const legacy = JSON.stringify({
      grades: [{ questionId: 910025, rubricScores: { r1: 1 }, comment: '旧版回执' }],
    })
    const legacyRes = parseAiGradePayload(legacy, questions, binding)
    expect(legacyRes.items).toEqual([])
    expect(legacyRes.errors.some((e) => e.includes('runId'))).toBe(true)

    const oldRun = JSON.stringify({
      runId: 'run-previous-1',
      grades: [
        {
          questionId: 910025,
          answerDigest: binding.answerDigests.get(910025),
          rubricScores: { r1: 1 },
        },
      ],
    })
    const oldRunRes = parseAiGradePayload(oldRun, questions, binding)
    expect(oldRunRes.items).toEqual([])
    expect(oldRunRes.errors.some((e) => e.includes('旧轮次') || e.includes('不一致'))).toBe(true)

    const staleAnswer = JSON.stringify({
      runId: binding.runId,
      grades: [
        {
          questionId: 910025,
          answerDigest: computeAnswerDigest('上一版作答'),
          rubricScores: { r1: 1 },
        },
      ],
    })
    const staleRes = parseAiGradePayload(staleAnswer, questions, binding)
    expect(staleRes.items).toEqual([])
    expect(staleRes.errors.some((e) => e.includes('answerDigest') && e.includes('不一致'))).toBe(true)

    const missingDigest = JSON.stringify({
      runId: binding.runId,
      grades: [{ questionId: 910026, rubricScores: { r1: 1 } }],
    })
    const missingRes = parseAiGradePayload(missingDigest, questions, binding)
    expect(missingRes.items).toEqual([])
    expect(missingRes.errors.some((e) => e.includes('answerDigest'))).toBe(true)
  })

  it('prefers a binding-matched receipt when later old or template candidates are also present', () => {
    const validPayload = {
      runId: binding.runId,
      grades: [
        {
          questionId: 910025,
          answerDigest: binding.answerDigests.get(910025),
          rubricScores: { r1: 1, r2: 0.5 },
          comment: '有效回执',
        },
      ],
    }
    const oldPayload = {
      runId: 'run-previous-1',
      grades: [
        {
          questionId: 910025,
          answerDigest: binding.answerDigests.get(910025),
          rubricScores: { r1: 0 },
          comment: '旧轮次回执',
        },
      ],
    }
    const promptTemplatePayload = {
      runId: '本轮 runId',
      grades: [
        {
          questionId: 910025,
          answerDigest: '题目块中的 answerDigest',
          rubricScores: { r1: 1, r2: 0.5 },
          comment: '命中点与遗漏点',
        },
      ],
    }
    const schemaTemplate = buildAiGradingSchemaSnippet(questions, binding)
    const noisy = [
      'AI 判分如下：',
      '```json',
      JSON.stringify(validPayload),
      '```',
      '',
      '旧回执：',
      '```json',
      JSON.stringify(oldPayload),
      '```',
      '',
      '```json',
      JSON.stringify(promptTemplatePayload),
      '```',
      '',
      schemaTemplate,
      '',
      AI_DEEPSEEK_GRADING_USER_TEMPLATE,
    ].join('\n')
    const parsed = parseAiGradePayload(noisy, questions, binding)
    expect(parsed.errors).toEqual([])
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0]).toMatchObject({
      questionId: 910025,
      runId: binding.runId,
      answerDigest: binding.answerDigests.get(910025),
      computedScore: 3,
      comment: '有效回执',
    })
  })

  it('keeps scanning candidates after a binding failure and reports the mismatch when none matches', () => {
    const oldPayload = {
      runId: 'run-previous-1',
      grades: [
        {
          questionId: 910025,
          answerDigest: binding.answerDigests.get(910025),
          rubricScores: { r1: 1 },
          comment: '旧轮次回执',
        },
      ],
    }
    const staleDigestPayload = {
      runId: binding.runId,
      grades: [
        {
          questionId: 910025,
          answerDigest: computeAnswerDigest('修改前作答'),
          rubricScores: { r1: 1 },
          comment: '旧作答回执',
        },
      ],
    }
    const input = [
      '先贴了旧轮次：',
      '```json',
      JSON.stringify(oldPayload),
      '```',
      '还有旧作答：',
      '```json',
      JSON.stringify(staleDigestPayload),
      '```',
    ].join('\n')
    const parsed = parseAiGradePayload(input, questions, binding)
    expect(parsed.items).toEqual([])
    expect(parsed.errors.some((err) => err.includes('runId') || err.includes('answerDigest'))).toBe(true)
  })

  it('builds schema snippets with concrete binding fields and embeds them in grading prompts', () => {
    const snippet = buildAiGradingSchemaSnippet(questions, binding)
    expect(snippet).toContain('"runId": "run-current-2"')
    expect(snippet).toContain(`"answerDigest": "${binding.answerDigests.get(910025)}"`)
    expect(snippet).toContain('"questionId": 910025')

    const preset = PROMPT_PRESETS.find((p) => p.id === 'case_grading')
    expect(preset?.text).toContain('runId')
    expect(preset?.text).toContain('answerDigest')

    const entry: ReviewEntry = {
      index: 0,
      question: q1,
      selected: [],
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: 4,
      textAnswer: answer1,
      gradingStatus: 'pending',
      note: '',
    }
    const md = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '2026年主观案例',
      entries: [entry],
      kpById: new Map(),
      template: preset?.text,
      scopeLabel: '待自评主观题',
      gradingRunId: binding.runId,
    })
    expect(md).toContain('判分回执 runId：`run-current-2`')
    expect(md).toContain(`runId：\`run-current-2\`；answerDigest：\`${binding.answerDigests.get(910025)}\``)
  })
})
