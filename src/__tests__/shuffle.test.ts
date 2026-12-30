import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildDisplayedOptions,
  formatDisplayedAnswerIds,
  formatDisplayedCorrectAnswer,
  shuffleWithSeed,
} from '../lib/shuffle'
import type { QuestionOption } from '../types'

const SAMPLE_OPTIONS: QuestionOption[] = [
  { id: 'A', text: '甲类厂房' },
  { id: 'B', text: '乙类厂房' },
  { id: 'C', text: '丙类厂房' },
  { id: 'D', text: '丁类厂房' },
]

describe('shuffle utilities', () => {
  it('deterministically shuffles arrays by seed without mutating input', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    const copyBefore = [...input]

    const runA1 = shuffleWithSeed(input, 'run_alpha')
    const runA2 = shuffleWithSeed(input, 'run_alpha')
    const runB = shuffleWithSeed(input, 'run_beta')

    expect(input).toEqual(copyBefore)
    expect(runA1).toEqual(runA2)
    expect(runA1.slice().sort((a, b) => a - b)).toEqual(input)
    expect(runB.slice().sort((a, b) => a - b)).toEqual(input)
    expect(runA1).not.toEqual(runB)
  })

  it('builds displayed options with sequential letters and maps original answer IDs back accurately', () => {
    const unshuffled = buildDisplayedOptions(SAMPLE_OPTIONS)
    expect(unshuffled.map((d) => d.displayLetter)).toEqual(['A', 'B', 'C', 'D'])
    expect(unshuffled.map((d) => d.originalId)).toEqual(['A', 'B', 'C', 'D'])

    const shuffled = buildDisplayedOptions(SAMPLE_OPTIONS, 'run_demo:903662')
    expect(shuffled.map((d) => d.displayLetter)).toEqual(['A', 'B', 'C', 'D'])
    expect(shuffled.map((d) => d.originalId).sort()).toEqual(['A', 'B', 'C', 'D'])

    // Verify mapped display answer matches the option whose originalId is in the answer key
    const letterForC = shuffled.find((d) => d.originalId === 'C')!.displayLetter
    const letterForA = shuffled.find((d) => d.originalId === 'A')!.displayLetter
    const expectedPair = [letterForA, letterForC].sort().join('')

    expect(formatDisplayedAnswerIds(['C', 'A'], shuffled)).toBe(expectedPair)
    expect(formatDisplayedCorrectAnswer(['A', 'C'], [['A', 'C'], ['B']], shuffled)).toBe(
      `${expectedPair} 或 ${shuffled.find((d) => d.originalId === 'B')!.displayLetter}`,
    )

    // Primary answer is always included even when not listed among accepted alternates.
    const letterForB = shuffled.find((d) => d.originalId === 'B')!.displayLetter
    expect(formatDisplayedCorrectAnswer(['A'], [['B']], shuffled)).toBe(`${letterForA} 或 ${letterForB}`)
    expect(formatDisplayedCorrectAnswer(['B'], [['A'], ['B']], shuffled)).toBe(`${letterForB} 或 ${letterForA}`)
  })

  it('skips option shuffling when option text itself binds original letters, keeping 911271 aligned (P3-9)', () => {
    const file = path.resolve(__dirname, '../../public/data/other_safety.json')
    const pack = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      questions: Array<{ id: number; options: QuestionOption[] }>
    }
    const question = pack.questions.find((item) => item.id === 911271)
    expect(question?.options.map((option) => option.text)).toEqual([
      '选项 A 接线图',
      '选项 B 接线图',
      '选项 C 接线图',
      '选项 D 接线图',
    ])
    const options = question!.options

    // 校验种子正常情况下会打乱这四个选项。
    expect(shuffleWithSeed(options, 'run-1:911271').map((option) => option.id)).not.toEqual(['A', 'B', 'C', 'D'])

    for (const seed of ['run-1:911271', 'seed-a', 'seed-b']) {
      const displayed = buildDisplayedOptions(options, seed)
      expect(displayed.map((d) => d.displayLetter)).toEqual(['A', 'B', 'C', 'D'])
      expect(displayed.map((d) => d.originalId)).toEqual(['A', 'B', 'C', 'D'])
      for (const item of displayed) {
        expect(item.option.text).toContain(`选项 ${item.displayLetter}`)
      }
      expect(formatDisplayedCorrectAnswer(['D'], undefined, displayed)).toBe('D')
    }

    // 选项文本以原始字母开头（如“A. ...”）时同样保持原始顺序。
    const prefixed = buildDisplayedOptions(
      [
        { id: 'A', text: 'A. 甲' },
        { id: 'B', text: 'B. 乙' },
      ],
      'run-1:911271',
    )
    expect(prefixed.map((d) => d.displayLetter)).toEqual(['A', 'B'])
    expect(prefixed.map((d) => d.originalId)).toEqual(['A', 'B'])
  })
})
