import { describe, expect, it } from 'vitest'
import { formatCorrectAnswer, scoreAnswer, splitStemDirections } from '../lib/scoring'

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
  })
})
