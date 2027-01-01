import { describe, expect, it } from 'vitest'
import {
  QUESTION_NOTICE_LEVELS,
  getQuestionNoticeSemanticViolation,
  hasConsistentRubricKeywords,
  isBlockingQuestionNoticeLevel,
  isValidRubricText,
} from '../lib/dataQualityRules.mjs'
import { getQuestionNoticeTone } from '../lib/questionNotice'

const BLOCKING_LEVELS = ['source_pending', 'verification_pending', 'answer_disputed', 'substantive_issue'] as const

describe('question notice and rubric quality semantics', () => {
  it('allows issue markers without isolation and maps them to distinct UI tones', () => {
    for (const level of QUESTION_NOTICE_LEVELS) {
      expect(isBlockingQuestionNoticeLevel(level)).toBe((BLOCKING_LEVELS as readonly string[]).includes(level))
    }
    for (const level of BLOCKING_LEVELS) {
      expect(
        getQuestionNoticeSemanticViolation({ level, text: '待补充结论。', isolated: false }),
        `${level} visible marker`,
      ).toBeNull()
    }

    expect(getQuestionNoticeTone('resolved_update')).toBe('correct')
    expect(getQuestionNoticeTone('historical_only')).toBe('warn')
    expect(getQuestionNoticeTone('verification_pending')).toBe('warn')
    expect(getQuestionNoticeTone('answer_disputed')).toBe('wrong')
    expect(getQuestionNoticeTone('substantive_issue')).toBe('wrong')
  })

  it('blocks unresolved answer-risk wording unless it is isolated or explicitly resolved', () => {
    const unresolved = {
      level: 'historical_only',
      text: '原答案有误，双解风险仍待人工复核。',
      isolated: false,
    } as const
    expect(getQuestionNoticeSemanticViolation(unresolved)).toContain('未解决答案语义')

    expect(
      getQuestionNoticeSemanticViolation({
        level: 'resolved_update',
        text: '原答案有误，现已按现行规范修订结论，答案仍为 A。',
        isolated: false,
      }),
    ).toBeNull()

    expect(
      getQuestionNoticeSemanticViolation({
        level: 'resolved_update',
        text: '现行标准下存在双解，请继续按现行规范复核。',
        isolated: false,
      }),
    ).toContain('未解决答案语义')

    expect(
      getQuestionNoticeSemanticViolation({
        level: 'resolved_update',
        text: '现行标准下存在双解，已登记两种可接受答案。',
        hasAcceptedAnswerSets: true,
        isolated: false,
      }),
    ).toBeNull()

    expect(
      getQuestionNoticeSemanticViolation({
        level: 'mystery',
        text: '未知状态。',
        isolated: false,
      }),
    ).toContain('不受支持')
  })

  it('requires substantive rubric text and consistent optional keywords', () => {
    expect(isValidRubricText('不符合要求')).toBe(false)
    expect(isValidRubricText('要点过短')).toBe(false)
    expect(isValidRubricText('说明防火分区面积超限及整改要求')).toBe(true)

    expect(hasConsistentRubricKeywords('说明防火分区面积超限及整改要求', ['防火分区', '整改要求'])).toBe(true)
    expect(hasConsistentRubricKeywords('说明防火分区面积超限及整改要求', ['防火分区', '防火分区'])).toBe(false)
    expect(hasConsistentRubricKeywords('说明防火分区面积超限及整改要求', ['不存在'])).toBe(false)
    expect(hasConsistentRubricKeywords('说明防火分区面积超限及整改要求', [])).toBe(false)
  })
})
