import { describe, expect, it } from 'vitest'
import { hasMistakeAnnotationContent } from '../lib/mistakeAnnotations'
import {
  classifyAnswer,
  formatAnswerMatchLabel,
  formatCorrectAnswer,
  normalizeOptionIds,
  scoreAnswer,
  splitStemDirections,
} from '../lib/scoring'
import { buildDisplayedOptions, formatDisplayedCorrectAnswer } from '../lib/shuffle'
import type { MistakeReason } from '../types'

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

  it('formats alternative answer sets clearly', () => {
    expect(formatCorrectAnswer(['A'], [['A'], ['D']])).toBe('A 或 D')
    expect(formatCorrectAnswer(['E', 'A', 'C'])).toBe('ACE')
  })

  it('highlights negative stem directions', () => {
    const segs = splitStemDirections('关于消防设施的说法，错误的是（）。')
    expect(segs.some((s) => s.highlight && s.text === '错误')).toBe(true)
    const excludeSegs = splitStemDirections('分析产生上述现象的原因，可以排除的是（ ）。')
    expect(excludeSegs.some((s) => s.highlight && s.text === '可以排除')).toBe(true)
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

  it('filters empty subarrays in formatDisplayedCorrectAnswer and validates mistake reason tags (P3)', () => {
    const displayed = buildDisplayedOptions([
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ])
    expect(formatDisplayedCorrectAnswer(['B'], [[]], displayed)).toBe('B')
    expect(formatDisplayedCorrectAnswer(['B'], [['A'], []], displayed)).toBe('A')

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
})
