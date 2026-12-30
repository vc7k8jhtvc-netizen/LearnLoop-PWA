import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hasMistakeAnnotationContent } from '../lib/mistakeAnnotations'
import {
  classifyAnswer,
  formatAnswerMatchLabel,
  formatCorrectAnswer,
  normalizeOptionIds,
  resolveEffectiveSubjectiveOutcome,
  scoreAnswer,
  selectAnswerSetForReview,
  splitStemDirections,
  stripDuplicateReferenceAnswer,
} from '../lib/scoring'
import { buildDisplayedOptions, formatDisplayedCorrectAnswer } from '../lib/shuffle'
import type { MistakeReason, Question } from '../types'

describe('scoreAnswer', () => {
  it('scores single choice correctly including acceptedAnswerSets', () => {
    expect(scoreAnswer('single_choice', ['A'], ['A'])).toMatchObject({
      outcome: 'correct',
      earnedScore: 1,
      maxScore: 1,
    })
    expect(scoreAnswer('single_choice', ['B'], ['A'])).toMatchObject({
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 1,
    })
    expect(scoreAnswer('single_choice', [], ['A'])).toMatchObject({
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: 1,
    })
    expect(scoreAnswer('single_choice', ['D'], ['A'], [['A'], ['D']])).toMatchObject({
      outcome: 'correct',
      earnedScore: 1,
      maxScore: 1,
    })
    expect(scoreAnswer('single_choice', ['A', 'D'], ['A'], [['A'], ['D']])).toMatchObject({
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 1,
    })
  })

  it('scores multiple choice with official 0.5-per-correct partial credit and zero on wrong', () => {
    expect(scoreAnswer('multiple_choice', ['A', 'C', 'E'], ['A', 'C', 'E'])).toMatchObject({
      outcome: 'correct',
      earnedScore: 2,
      maxScore: 2,
    })
    expect(scoreAnswer('multiple_choice', ['A', 'C'], ['A', 'C', 'E'])).toMatchObject({
      outcome: 'omission',
      earnedScore: 1,
      maxScore: 2,
    })
    expect(scoreAnswer('multiple_choice', ['E'], ['A', 'C', 'E'])).toMatchObject({
      outcome: 'omission',
      earnedScore: 0.5,
      maxScore: 2,
    })
    expect(scoreAnswer('multiple_choice', ['A', 'B'], ['A', 'C', 'E'])).toMatchObject({
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 2,
    })
  })

  it('formats primary and alternative answer sets as a deduplicated union', () => {
    expect(formatCorrectAnswer(['A'], [['A'], ['D']])).toBe('A 或 D')
    expect(formatCorrectAnswer(['E', 'A', 'C'])).toBe('ACE')
    expect(formatCorrectAnswer(['D'], [['A']])).toBe('D 或 A')
    expect(formatCorrectAnswer(['A'], [['B'], ['A']])).toBe('A 或 B')
    expect(formatCorrectAnswer([], [['A'], ['B'], ['A']])).toBe('A 或 B')
    expect(formatCorrectAnswer(['A', 'C'], [['C', 'A'], ['B']])).toBe('AC 或 B')
  })

  it('highlights negative stem directions only in the final interrogative clause', () => {
    const segs = splitStemDirections('关于消防设施的说法，错误的是（）。')
    expect(segs.filter((s) => s.highlight).map((s) => s.text)).toEqual(['错误'])

    const excludeSegs = splitStemDirections('分析产生上述现象的原因，可以排除的是（ ）。')
    expect(excludeSegs.filter((s) => s.highlight).map((s) => s.text)).toEqual(['可以排除'])

    const hazardSegs = splitStemDirections('某古建筑供配电系统的设置，存在电气火灾隐患的是（）。')
    expect(hazardSegs.filter((s) => s.highlight).map((s) => s.text)).toEqual(['存在电气火灾隐患'])

    const dualMentionSegs = splitStemDirections(
      '消防救援机构组织专家对某综合楼是否存在重大火灾隐患进行技术论证，下列说法中，不符合现行国家标准《重大火灾隐患判定方法》（GB 35181）的是（ ）。',
    )
    expect(dualMentionSegs.filter((s) => s.highlight).map((s) => s.text)).toEqual(['不符合'])

    const bgOnlySegs = splitStemDirections(
      '某消防技术服务机构在不具备从业资格的情况下开展了消防技术服务活动。根据《中华人民共和国消防法》，消防救援机构应责令改正，并（ ）。',
    )
    expect(bgOnlySegs.some((s) => s.highlight)).toBe(false)

    const commaBgSegs = splitStemDirections(
      '对乙公司不具备从业条件从事消防技术服务活动的违法行为进行查处，下列说法符合规定的有（ ）。',
    )
    expect(commaBgSegs.some((s) => s.highlight)).toBe(false)
  })

  it('falls back to correctOptionIds when acceptedAnswerSets normalizes to empty', () => {
    const res = scoreAnswer('single_choice', ['B'], ['B'], [[]])
    expect(res.outcome).toBe('correct')
    expect(res.earnedScore).toBe(1)
    expect(scoreAnswer('single_choice', ['B'], ['B'], [['A', 'B']]).outcome).toBe('correct')
    expect(scoreAnswer('multiple_choice', ['A'], ['A', 'B'], [['A', 'a']])).toMatchObject({
      outcome: 'omission',
      earnedScore: 0.5,
    })
  })

  it('skips non-string values in normalizeOptionIds (P2-4)', () => {
    const dirty = ['a', null, undefined, 123, ' B ', ''] as unknown as string[]
    expect(normalizeOptionIds(dirty)).toEqual(['A', 'B'])
  })

  it('unions all valid answer sets for option highlighting without changing scoring', () => {
    expect(selectAnswerSetForReview('single_choice', ['D'], ['A'], [['A'], ['D']])).toEqual(['A', 'D'])
    expect(
      selectAnswerSetForReview(
        'multiple_choice',
        ['A'],
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      ),
    ).toEqual(['A', 'B', 'C'])
    expect(selectAnswerSetForReview('short_answer', [], [], undefined)).toEqual([])
    expect(selectAnswerSetForReview('single_choice', ['B'], ['B'], undefined)).toEqual(['B'])
    // Scoring still distinguishes exact hit, omission, and wrong selections across alternates.
    expect(scoreAnswer('single_choice', ['D'], ['A'], [['A'], ['D']])).toMatchObject({
      outcome: 'correct',
      earnedScore: 1,
    })
    expect(
      scoreAnswer(
        'multiple_choice',
        ['A'],
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      ),
    ).toMatchObject({
      outcome: 'omission',
      earnedScore: 0.5,
    })
  })

  it('filters empty subarrays in formatDisplayedCorrectAnswer and validates mistake reason tags (P3)', () => {
    const displayed = buildDisplayedOptions([
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ])
    expect(formatDisplayedCorrectAnswer(['B'], [[]], displayed)).toBe('B')
    expect(formatDisplayedCorrectAnswer(['B'], [['A'], []], displayed)).toBe('B 或 A')
    expect(formatDisplayedCorrectAnswer(['B'], [['B'], ['A'], ['B']], displayed)).toBe('B 或 A')

    expect(
      hasMistakeAnnotationContent({
        reasons: ['unknown_legacy_tag' as MistakeReason],
        note: '   ',
        updatedAt: 1,
      }),
    ).toBe(false)
    expect(
      hasMistakeAnnotationContent({
        reasons: ['concept_unclear'],
        note: '',
        updatedAt: 1,
      }),
    ).toBe(true)
  })
})

describe('classifyAnswer', () => {
  it('distinguishes omission-only, wrong-selection-only, mixed, and skipped answers', () => {
    expect(classifyAnswer('multiple_choice', [], ['A', 'C', 'E'])).toBe('skipped')
    expect(classifyAnswer('multiple_choice', ['A', 'C'], ['A', 'C', 'E'])).toBe('omission_only')
    expect(classifyAnswer('multiple_choice', ['A', 'B', 'C', 'E'], ['A', 'C', 'E'])).toBe('wrong_selection_only')
    expect(classifyAnswer('multiple_choice', ['A', 'B'], ['A', 'C', 'E'])).toBe('mixed')
    expect(classifyAnswer('single_choice', ['B'], ['A'])).toBe('wrong_selection_only')
    expect(classifyAnswer('single_choice', ['D'], ['A'], [['A'], ['D']])).toBe('correct')
    // Multiple-choice acceptedAnswerSets support
    expect(
      classifyAnswer(
        'multiple_choice',
        ['B', 'C'],
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'C', 'D'],
        ],
      ),
    ).toBe('omission_only')
    expect(
      classifyAnswer(
        'multiple_choice',
        ['A', 'B', 'C', 'D'],
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'C', 'D'],
        ],
      ),
    ).toBe('wrong_selection_only')
    expect(
      classifyAnswer(
        'multiple_choice',
        ['A', 'E'],
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'C', 'D'],
        ],
      ),
    ).toBe('mixed')
  })

  it('formats precise result labels without changing the coarse outcome', () => {
    expect(formatAnswerMatchLabel('correct', 'multiple_choice')).toBe('全对')
    expect(formatAnswerMatchLabel('omission_only', 'multiple_choice')).toBe('漏选')
    expect(formatAnswerMatchLabel('wrong_selection_only', 'multiple_choice')).toBe('错选')
    expect(formatAnswerMatchLabel('mixed', 'multiple_choice')).toBe('错选 + 漏选')
    expect(formatAnswerMatchLabel('skipped', 'single_choice')).toBe('未作答')
  })

  it('guards multiple_choice when customMaxScore <= 0.5 and resolves effective subjective mastery at >=60%', () => {
    expect(scoreAnswer('multiple_choice', ['A'], ['A', 'B'], undefined, 0.5)).toMatchObject({
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 0.5,
    })

    expect(resolveEffectiveSubjectiveOutcome({ outcome: 'omission', earnedScore: 12, maxScore: 20 })).toBe('correct')
    expect(resolveEffectiveSubjectiveOutcome({ outcome: 'omission', earnedScore: 10, maxScore: 20 })).toBe('omission')
    expect(resolveEffectiveSubjectiveOutcome({ outcome: 'omission', earnedScore: 8, maxScore: 20 })).toBe('wrong')
    expect(resolveEffectiveSubjectiveOutcome({ outcome: 'skipped', earnedScore: 0, maxScore: 20 })).toBe('skipped')
  })

  it('strips duplicated referenceAnswer prefixes from explanations while preserving distinct explanations', () => {
    expect(stripDuplicateReferenceAnswer('应设两个安全出口。', '应设两个安全出口。')).toBe('')
    expect(
      stripDuplicateReferenceAnswer(
        '应设两个安全出口。',
        '参考答案：应设两个安全出口。\n解析：依据建筑设计防火规范第 5.5.8 条。',
      ),
    ).toBe('依据建筑设计防火规范第 5.5.8 条。')
    expect(
      stripDuplicateReferenceAnswer('应设两个安全出口。', '【参考答案】应设两个安全出口。\n解析：规范要求。'),
    ).toBe('规范要求。')
    expect(stripDuplicateReferenceAnswer('应设两个安全出口。', '依据建规 5.5.8 条设置防烟楼梯间。')).toBe(
      '依据建规 5.5.8 条设置防烟楼梯间。',
    )
  })

  it('strips 参考答案要点 prefixes with full/half-width parentheses, ellipsis variants, and trailing punctuation (P3-6)', () => {
    expect(
      stripDuplicateReferenceAnswer(
        '要点A\n要点B',
        '参考答案要点（参考估分 4 分，按要点 0 / 0.5 / 1 三态自评）：\n要点A\n要点B',
      ),
    ).toBe('')
    expect(stripDuplicateReferenceAnswer('要点A', '参考答案要点(参考估分 4 分…)：要点A')).toBe('')
    expect(
      stripDuplicateReferenceAnswer(
        '要点A',
        '参考答案要点（原卷分值 6 分，按要点 0/0.5/1 三态自评）：要点A\n解析：补充依据',
      ),
    ).toBe('补充依据')
    expect(
      stripDuplicateReferenceAnswer('应设两个安全出口；', '参考答案要点（参考估分 4 分……）：应设两个安全出口'),
    ).toBe('')
  })

  it('removes duplicated reference answers from all 104 real other_safety subjective explanations (P3-6)', () => {
    const file = path.resolve(__dirname, '../../public/data/other_safety.json')
    const pack = JSON.parse(fs.readFileSync(file, 'utf-8')) as { questions: Question[] }
    const subjective = pack.questions.filter((q) => q.type === 'short_answer')
    expect(subjective).toHaveLength(104)
    let fullyDeduped = 0
    for (const q of subjective) {
      const reference = (q.referenceAnswer ?? '').trim()
      const cleaned = stripDuplicateReferenceAnswer(q.referenceAnswer, q.explanation)
      expect(cleaned, `question ${q.id}`).not.toContain(reference)
      expect(cleaned, `question ${q.id}`).not.toMatch(/^参考答案要点[（(]/)
      if (cleaned === '') fullyDeduped += 1
    }
    expect(fullyDeduped).toBeGreaterThanOrEqual(100)
  })
})
