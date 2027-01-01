import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeHeroTelemetry } from '../components/home/LearningHeroCard'
import { computeQuestionGridCounts } from '../components/practice/QuestionGridPanel'

const STYLES_DIR = path.resolve(__dirname, '../styles')

function extractTopLevelSelectors(css: string): string[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let depth = 0
  let buf = ''
  const selectors: string[] = []
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (ch === '{') {
      if (depth === 0) {
        const sel = buf.trim()
        if (sel && !sel.startsWith('@')) selectors.push(sel.replace(/\s+/g, ' '))
        buf = ''
      }
      depth += 1
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
      if (depth === 0) buf = ''
    } else if (depth === 0) {
      buf += ch
    }
  }
  return selectors
}

describe('CSS integrity', () => {
  const cssFiles = fsSync
    .readdirSync(STYLES_DIR)
    .filter((file) => file.endsWith('.css'))
    .map((file) => ({ name: file, text: fsSync.readFileSync(path.join(STYLES_DIR, file), 'utf8') }))

  it('defines every CSS custom property referenced by stylesheets', () => {
    const runtimeVars = new Set(['--explanation-table-columns', '--subject-cols', '--vv-offset-top'])
    const defined = new Set<string>()
    const used = new Map<string, string[]>()

    for (const file of cssFiles) {
      const lines = file.text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        for (const match of lines[i].matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(match[1])
        for (const match of lines[i].matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
          const refs = used.get(match[1]) ?? []
          refs.push(`${file.name}:${i + 1}`)
          used.set(match[1], refs)
        }
      }
    }

    const missing = Object.fromEntries(
      [...used.entries()].filter(([name]) => !defined.has(name) && !runtimeVars.has(name)),
    )
    expect(missing).toEqual({})
  })

  it('has no duplicate top-level selectors within or across stylesheet modules', () => {
    const globalSeen = new Map<string, string[]>()
    for (const file of cssFiles) {
      const localSeen = new Map<string, number>()
      for (const selector of extractTopLevelSelectors(file.text)) {
        localSeen.set(selector, (localSeen.get(selector) ?? 0) + 1)
        const owners = globalSeen.get(selector) ?? []
        owners.push(file.name)
        globalSeen.set(selector, owners)
      }
      expect(
        [...localSeen.entries()].filter(([, count]) => count > 1),
        `Duplicate top-level selectors in ${file.name}`,
      ).toEqual([])
    }
    expect(
      [...globalSeen.entries()].filter(([, owners]) => owners.length > 1),
      'Duplicate top-level selectors across CSS modules',
    ).toEqual([])
  })
})

describe('UI derived-value behavior', () => {
  it('computes bounded hero telemetry ratios across normal, cleared, zero, and clamped states', () => {
    expect(
      computeHeroTelemetry({
        total: 600,
        answered: 128,
        correctLatest: 89,
        wrongLatest: 39,
        accuracy: 70,
        pct: 21,
      }),
    ).toEqual({
      totalPool: 600,
      remainingCount: 472,
      clampedPct: 21,
      clampedAccuracy: 70,
      correctBankPct: 14.8,
      wrongBankPct: 6.5,
      wrongRatioPct: 30,
      allWrongCleared: false,
    })

    expect(
      computeHeroTelemetry({ total: 0, answered: 0, correctLatest: 0, wrongLatest: 0, accuracy: 0, pct: 0 }, 247),
    ).toEqual({
      totalPool: 247,
      remainingCount: 247,
      clampedPct: 0,
      clampedAccuracy: 0,
      correctBankPct: 0,
      wrongBankPct: 0,
      wrongRatioPct: 0,
      allWrongCleared: false,
    })

    expect(
      computeHeroTelemetry({
        total: 100,
        answered: 120,
        correctLatest: 120,
        wrongLatest: 0,
        accuracy: 105,
        pct: 120,
      }),
    ).toEqual({
      totalPool: 100,
      remainingCount: 0,
      clampedPct: 100,
      clampedAccuracy: 100,
      correctBankPct: 100,
      wrongBankPct: 0,
      wrongRatioPct: 0,
      allWrongCleared: true,
    })
  })

  it('counts settled wrong, flagged, and noted questions from the question grid', () => {
    const counts = computeQuestionGridCounts({
      questions: [
        {
          id: 1,
          canonicalId: 1,
          year: '2026',
          sourceKey: '2026-1',
          sourceLabel: '2026年真题 第1题',
          questionNo: 1,
          type: 'single_choice',
          stem: 'Q1',
          options: [],
          correctOptionIds: ['A'],
          explanation: '',
          kpIds: [],
        },
        {
          id: 2,
          canonicalId: 2,
          year: '2026',
          sourceKey: '2026-2',
          sourceLabel: '2026年真题 第2题',
          questionNo: 2,
          type: 'single_choice',
          stem: 'Q2',
          options: [],
          correctOptionIds: ['B'],
          explanation: '',
          kpIds: [],
        },
      ],
      currentQuestionId: 1,
      noteDraft: 'remember this',
      settledByQid: new Map([
        [
          1,
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            flagged: true,
          },
        ],
        [
          2,
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['B'],
            correctOptionIds: ['B'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            flagged: false,
          },
        ],
      ]),
    })
    expect(counts).toEqual({ all: 2, wrong: 1, flagged: 1, notes: 1 })
  })
})
