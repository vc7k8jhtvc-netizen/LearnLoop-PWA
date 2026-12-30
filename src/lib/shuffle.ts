import type { Question, QuestionOption } from '../types'

export const DISPLAY_OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const

export interface DisplayedOption {
  option: QuestionOption
  displayLetter: string
  originalId: string
}

/** Computes deterministic 32-bit FNV-1a hash for a string seed. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Creates a deterministic Mulberry32 PRNG producing floats in [0, 1). */
function createSeededRng(seed: string): () => number {
  let a = hashSeed(seed)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Returns a new deterministically Fisher-Yates shuffled copy of `items`. */
export function shuffleWithSeed<T>(items: readonly T[], seed: string): T[] {
  const copy = [...items]
  if (copy.length <= 1) return copy
  const rand = createSeededRng(seed)
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy
}

/**
 * Shuffles question IDs while keeping questions sharing the same `caseId`
 * grouped together and preserving their internal sequential order.
 * Questions without `caseId` act as singleton groups (identical to `shuffleWithSeed`).
 */
export function shuffleQuestionsPreservingCases(
  questionIds: readonly number[],
  qById: ReadonlyMap<number, Pick<Question, 'id' | 'caseId'>>,
  seed: string,
): number[] {
  if (questionIds.length <= 1) return [...questionIds]
  const hasAnyCase = questionIds.some((id) => Boolean(qById.get(id)?.caseId))
  if (!hasAnyCase) return shuffleWithSeed(questionIds, seed)

  const groups: number[][] = []
  const groupIndexByCase = new Map<string, number>()
  for (const id of questionIds) {
    const caseId = qById.get(id)?.caseId
    if (caseId) {
      const existingIdx = groupIndexByCase.get(caseId)
      if (existingIdx !== undefined) {
        groups[existingIdx].push(id)
      } else {
        groupIndexByCase.set(caseId, groups.length)
        groups.push([id])
      }
    } else {
      groups.push([id])
    }
  }
  return shuffleWithSeed(groups, seed).flat()
}

/**
 * 部分题目的选项文本自带原始选项字母（例如“选项 A 接线图”），
 * 乱序后字母与文字会错位，因此这类题目必须保持原始顺序。
 */
function hasLetterBoundOptionText(options: readonly QuestionOption[]): boolean {
  return options.some((option) => {
    const id = option.id.trim()
    if (!id) return false
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const text = option.text.trim()
    if (new RegExp(`(?:^|[\\s（(：:，,。；;])选项\\s*${escaped}(?![A-Za-z0-9])`, 'i').test(text)) return true
    return new RegExp(`^${escaped}\\s*[.．、)）]`, 'i').test(text)
  })
}

/**
 * Builds the displayed option list for a question. When `shuffleSeed` is provided,
 * deterministically shuffles options and reassigns sequential display letters (A, B, C, ...),
 * preserving `originalId` for scoring and sync persistence.
 */
export function buildDisplayedOptions(options: readonly QuestionOption[], shuffleSeed?: string): DisplayedOption[] {
  if (!shuffleSeed || options.length <= 1 || hasLetterBoundOptionText(options)) {
    return options.map((option) => ({
      option,
      displayLetter: option.id,
      originalId: option.id,
    }))
  }

  const ordered = shuffleWithSeed(options, shuffleSeed)
  return ordered.map((option, idx) => ({
    option,
    displayLetter: DISPLAY_OPTION_LETTERS[idx] ?? String(idx + 1),
    originalId: option.id,
  }))
}

/** Maps canonical original option IDs to sorted display letters for the rendered question. */
export function formatDisplayedAnswerIds(
  originalIds: readonly string[],
  displayed: readonly DisplayedOption[],
): string {
  const byOriginal = new Map<string, string>(displayed.map((d) => [d.originalId.trim().toUpperCase(), d.displayLetter]))
  return Array.from(
    new Set(
      originalIds
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => {
          const norm = id.trim().toUpperCase()
          return byOriginal.get(norm) ?? norm
        }),
    ),
  )
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join('')
}

/** Formats canonical correct answer sets using displayed letters. */
export function formatDisplayedCorrectAnswer(
  correctOptionIds: readonly string[],
  acceptedAnswerSets: readonly (readonly string[])[] | undefined,
  displayed: readonly DisplayedOption[],
): string {
  const labels: string[] = []
  const seen = new Set<string>()
  const addSet = (raw: readonly string[]) => {
    const text = formatDisplayedAnswerIds(raw, displayed)
    if (!text || seen.has(text)) return
    seen.add(text)
    labels.push(text)
  }
  addSet(correctOptionIds)
  if (acceptedAnswerSets) {
    for (const set of acceptedAnswerSets) addSet(set)
  }
  return labels.join(' 或 ')
}
