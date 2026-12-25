import type { CaseMaterial, Question, QuestionNoteRecord } from '../../types'
import { buildSnippetAround, tokenizeSearchQuery } from './common'

export type SearchFieldScope = 'all' | 'stem_options' | 'explanation' | 'notes'
export type SearchTypeFilter = 'all' | 'single_choice' | 'multiple_choice' | 'indefinite_choice' | 'short_answer'
export type SearchMatchedField = 'stem' | 'options' | 'background' | 'explanation' | 'note'

export const HOT_FIRE_SEARCH_KEYWORDS = [
  '防火间距',
  '耐火等级',
  '疏散距离',
  '防火分区',
  '自动喷水',
  '防烟排烟',
  '消防电梯',
  '高位消防水箱',
] as const

export const HOT_OTHER_SAFETY_SEARCH_KEYWORDS = [
  '有限空间',
  '粉尘防爆',
  '特种设备',
  '危险化学品',
  '机械伤害',
  '触电',
  '高处作业',
  '动火作业',
] as const

export function getHotSearchKeywords(subjectCode: string): readonly string[] {
  return subjectCode === 'other_safety' ? HOT_OTHER_SAFETY_SEARCH_KEYWORDS : HOT_FIRE_SEARCH_KEYWORDS
}

export function getSearchKeywordExample(subjectCode: string): string {
  return subjectCode === 'other_safety' ? '有限空间 作业' : '防火间距 厂房'
}

export interface QuestionSearchMatch {
  question: Question
  caseMaterial?: CaseMaterial
  noteText: string
  matchedFields: SearchMatchedField[]
  snippet: string
  snippetField?: Exclude<SearchMatchedField, 'stem'>
  score: number
}

export function getQuestionSearchSnippet(
  hit: Pick<QuestionSearchMatch, 'question' | 'caseMaterial' | 'noteText' | 'snippetField'>,
  tokens: readonly string[],
): string {
  const { question, caseMaterial, noteText, snippetField } = hit
  if (snippetField === 'background' && caseMaterial) {
    return buildSnippetAround(`${caseMaterial.title}：${caseMaterial.content}`, tokens)
  }
  if (snippetField === 'options') {
    const matches = question.options.filter((option) => {
      const lower = option.text.toLowerCase()
      return tokens.some((token) => lower.includes(token))
    })
    const options = matches.length > 0 ? matches : question.options
    return buildSnippetAround(
      options.map((option) => `${option.id}. ${option.text}`).join(matches.length ? '  ' : ' '),
      tokens,
    )
  }
  if (snippetField === 'note') return buildSnippetAround(noteText, tokens)
  if (snippetField === 'explanation')
    return buildSnippetAround([question.referenceAnswer, question.explanation].filter(Boolean).join('\n'), tokens)
  return ''
}

interface IndexedQuestionText {
  stemLower: string
  optionsLower: string
  explanationLower: string
}

const searchIndexCache = new WeakMap<readonly Question[], Map<number, IndexedQuestionText>>()

function getQuestionIndex(questions: readonly Question[]): Map<number, IndexedQuestionText> {
  const cached = searchIndexCache.get(questions)
  if (cached) return cached
  const map = new Map<number, IndexedQuestionText>()
  for (const q of questions) {
    const optionLowers = q.options.map((o) => o.text.toLowerCase())
    map.set(q.id, {
      stemLower: q.stem.toLowerCase(),
      optionsLower: optionLowers.join('\n'),
      explanationLower: `${q.referenceAnswer ?? ''}\n${q.explanation}`.toLowerCase(),
    })
  }
  searchIndexCache.set(questions, map)
  return map
}

/**
 * Searches non-isolated questions offline across stem, options, explanation, and personal notes.
 * Requires all space-separated tokens to match within the chosen field scope.
 */
export function searchQuestions(opts: {
  questions: readonly Question[]
  caseMaterials?: readonly CaseMaterial[]
  questionNotes: Record<string, QuestionNoteRecord>
  query: string
  scope: SearchFieldScope
  typeFilter?: SearchTypeFilter
  yearFilter?: string
  deferSnippets?: boolean
}): QuestionSearchMatch[] {
  const tokens = tokenizeSearchQuery(opts.query)
  if (tokens.length === 0) return []

  const normalizedPhrase = tokens.join(' ')
  const includeStemOptions = opts.scope === 'all' || opts.scope === 'stem_options'
  const includeExplanation = opts.scope === 'all' || opts.scope === 'explanation'
  const includeNotes = opts.scope === 'all' || opts.scope === 'notes'
  const typeFilter = opts.typeFilter ?? 'all'
  const yearFilter = opts.yearFilter ?? 'all'
  const indexMap = getQuestionIndex(opts.questions)
  const caseById = new Map<string, { mat: CaseMaterial; lower: string }>()
  if (opts.caseMaterials) {
    for (const cm of opts.caseMaterials) {
      caseById.set(cm.id, {
        mat: cm,
        lower: `${cm.title}\n${cm.content}`.toLowerCase(),
      })
    }
  }

  const results: QuestionSearchMatch[] = []

  for (const q of opts.questions) {
    if (q.isolated) continue
    if (typeFilter !== 'all' && q.type !== typeFilter) continue
    if (yearFilter !== 'all' && q.year !== yearFilter) continue

    const indexed = indexMap.get(q.id)
    const noteText = opts.questionNotes[String(q.canonicalId)]?.text?.trim() ?? ''
    const stemLower = includeStemOptions ? (indexed?.stemLower ?? q.stem.toLowerCase()) : ''
    const optionsLower = includeStemOptions
      ? (indexed?.optionsLower ?? q.options.map((o) => o.text.toLowerCase()).join('\n'))
      : ''
    const caseEntry = q.caseId ? caseById.get(q.caseId) : undefined
    const bgLower = includeStemOptions && caseEntry ? caseEntry.lower : ''
    const explanationLower = includeExplanation
      ? (indexed?.explanationLower ?? `${q.referenceAnswer ?? ''}\n${q.explanation}`.toLowerCase())
      : ''
    const noteLower = includeNotes ? noteText.toLowerCase() : ''

    if (
      !tokens.every(
        (tok) =>
          (includeStemOptions && (stemLower.includes(tok) || optionsLower.includes(tok) || bgLower.includes(tok))) ||
          (includeExplanation && explanationLower.includes(tok)) ||
          (includeNotes && noteLower.includes(tok)),
      )
    ) {
      continue
    }

    const matchedFields: SearchMatchedField[] = []
    let score = 0

    const stemHit = includeStemOptions && tokens.some((tok) => stemLower.includes(tok))
    const optionsHit = includeStemOptions && tokens.some((tok) => optionsLower.includes(tok))
    const bgHit = includeStemOptions && Boolean(bgLower) && tokens.some((tok) => bgLower.includes(tok))
    const stemAll = includeStemOptions && tokens.every((tok) => stemLower.includes(tok))
    const optionsAll = includeStemOptions && tokens.every((tok) => optionsLower.includes(tok))
    const noteHit = includeNotes && tokens.some((tok) => noteLower.includes(tok))
    const explanationHit = includeExplanation && tokens.some((tok) => explanationLower.includes(tok))

    if (stemHit) {
      matchedFields.push('stem')
      score += 8 + (stemAll ? 4 : 0)
    }
    if (optionsHit) {
      matchedFields.push('options')
      score += 5 + (optionsAll ? 3 : 0)
    }
    if (bgHit) {
      matchedFields.push('background')
      score += 3
    }
    if (noteHit) {
      matchedFields.push('note')
      score += 4
    }
    if (explanationHit) {
      matchedFields.push('explanation')
      score += 2
    }
    if (
      includeStemOptions &&
      (stemLower.includes(normalizedPhrase) ||
        optionsLower.includes(normalizedPhrase) ||
        bgLower.includes(normalizedPhrase))
    ) {
      score += 3
    }

    const snippetField = optionsHit
      ? 'options'
      : noteHit
        ? 'note'
        : bgHit && !stemHit
          ? 'background'
          : explanationHit
            ? 'explanation'
            : bgHit
              ? 'background'
              : undefined
    const caseMaterial = caseEntry?.mat
    results.push({
      question: q,
      ...(caseMaterial ? { caseMaterial } : {}),
      noteText,
      matchedFields,
      snippet: opts.deferSnippets
        ? ''
        : getQuestionSearchSnippet({ question: q, caseMaterial, noteText, snippetField }, tokens),
      snippetField,
      score,
    })
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const yDiff = (Number(b.question.year) || 0) - (Number(a.question.year) || 0)
    if (yDiff !== 0) return yDiff
    return a.question.questionNo - b.question.questionNo
  })

  return results
}
