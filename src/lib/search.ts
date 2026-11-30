import type { Question, QuestionNoteRecord } from '../types'

export type SearchFieldScope = 'all' | 'stem_options' | 'explanation' | 'notes'
export type SearchTypeFilter = 'all' | 'single_choice' | 'multiple_choice'
export type SearchMatchedField = 'stem' | 'options' | 'explanation' | 'note'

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

export interface QuestionSearchMatch {
  question: Question
  noteText: string
  matchedFields: SearchMatchedField[]
  snippet: string
  snippetField?: Exclude<SearchMatchedField, 'stem'>
  score: number
}

export interface HighlightSegment {
  text: string
  hit: boolean
}

/** Splits query into deduplicated lowercase tokens for multi-term AND matching. */
export function tokenizeSearchQuery(query: string): string[] {
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const part of query.trim().toLowerCase().split(/\s+/)) {
    if (!part || seen.has(part)) continue
    seen.add(part)
    tokens.push(part)
  }
  return tokens
}

function buildSnippetAround(text: string, tokens: readonly string[], maxLen = 96): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const lower = clean.toLowerCase()
  let firstIdx = -1
  for (const tok of tokens) {
    const idx = lower.indexOf(tok)
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx
    }
  }
  if (clean.length <= maxLen) return clean
  if (firstIdx === -1) return `${clean.slice(0, maxLen)}…`
  const lead = Math.floor(maxLen * 0.35)
  const start = Math.max(0, firstIdx - lead)
  const end = Math.min(clean.length, start + maxLen)
  const adjStart = Math.max(0, end - maxLen)
  return `${adjStart > 0 ? '…' : ''}${clean.slice(adjStart, end)}${end < clean.length ? '…' : ''}`
}

/**
 * Searches non-isolated questions offline across stem, options, explanation, and personal notes.
 * Requires all space-separated tokens to match within the chosen field scope.
 */
export function searchQuestions(opts: {
  questions: readonly Question[]
  questionNotes: Record<string, QuestionNoteRecord>
  query: string
  scope: SearchFieldScope
  typeFilter?: SearchTypeFilter
  yearFilter?: string
}): QuestionSearchMatch[] {
  const tokens = tokenizeSearchQuery(opts.query)
  if (tokens.length === 0) return []

  const normalizedPhrase = tokens.join(' ')
  const includeStemOptions = opts.scope === 'all' || opts.scope === 'stem_options'
  const includeExplanation = opts.scope === 'all' || opts.scope === 'explanation'
  const includeNotes = opts.scope === 'all' || opts.scope === 'notes'
  const typeFilter = opts.typeFilter ?? 'all'
  const yearFilter = opts.yearFilter ?? 'all'

  const results: QuestionSearchMatch[] = []

  for (const q of opts.questions) {
    if (q.isolated) continue
    if (typeFilter !== 'all' && q.type !== typeFilter) continue
    if (yearFilter !== 'all' && q.year !== yearFilter) continue

    const noteText = opts.questionNotes[String(q.canonicalId)]?.text?.trim() ?? ''
    const stemLower = includeStemOptions ? q.stem.toLowerCase() : ''
    const optionsJoined = includeStemOptions
      ? q.options.map((o) => `${o.id}. ${o.text}`).join(' ')
      : ''
    const optionsLower = optionsJoined.toLowerCase()
    const explanationLower = includeExplanation ? q.explanation.toLowerCase() : ''
    const noteLower = includeNotes ? noteText.toLowerCase() : ''

    const combined = `${stemLower}\n${optionsLower}\n${explanationLower}\n${noteLower}`
    if (!tokens.every((tok) => combined.includes(tok))) continue

    const matchedFields: SearchMatchedField[] = []
    let score = 0

    const stemHit = includeStemOptions && tokens.some((tok) => stemLower.includes(tok))
    const optionsHit = includeStemOptions && tokens.some((tok) => optionsLower.includes(tok))
    const noteHit = includeNotes && tokens.some((tok) => noteLower.includes(tok))
    const explanationHit =
      includeExplanation && tokens.some((tok) => explanationLower.includes(tok))

    if (stemHit) {
      matchedFields.push('stem')
      score += 8
    }
    if (optionsHit) {
      matchedFields.push('options')
      score += 5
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
      (stemLower.includes(normalizedPhrase) || optionsLower.includes(normalizedPhrase))
    ) {
      score += 3
    }

    let snippet = ''
    let snippetField: Exclude<SearchMatchedField, 'stem'> | undefined
    if (optionsHit) {
      const matchingOpts = q.options
        .filter((o) => {
          const optLower = `${o.id}. ${o.text}`.toLowerCase()
          return tokens.some((tok) => optLower.includes(tok))
        })
        .map((o) => `${o.id}. ${o.text}`)
        .join('  ')
      snippet = buildSnippetAround(matchingOpts || optionsJoined, tokens)
      snippetField = 'options'
    } else if (noteHit) {
      snippet = buildSnippetAround(noteText, tokens)
      snippetField = 'note'
    } else if (explanationHit) {
      snippet = buildSnippetAround(q.explanation, tokens)
      snippetField = 'explanation'
    }

    results.push({
      question: q,
      noteText,
      matchedFields,
      snippet,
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

/**
 * Splits `text` into plain and highlighted segments without RegExp or HTML injection.
 * Uses longest-first matching so multi-character terms take precedence over prefixes.
 */
export function splitHighlightSegments(
  text: string,
  tokens: readonly string[],
): HighlightSegment[] {
  if (!text) return []
  const ordered = Array.from(
    new Set(tokens.map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ).sort((a, b) => b.length - a.length)

  if (ordered.length === 0) return [{ text, hit: false }]

  const lower = text.toLowerCase()
  const spans: Array<{ start: number; end: number }> = []

  let pos = 0
  while (pos < lower.length) {
    let bestStart = -1
    let bestEnd = -1
    for (const tok of ordered) {
      const idx = lower.indexOf(tok, pos)
      if (idx === -1) continue
      const end = idx + tok.length
      if (
        bestStart === -1 ||
        idx < bestStart ||
        (idx === bestStart && end > bestEnd)
      ) {
        bestStart = idx
        bestEnd = end
      }
    }
    if (bestStart === -1) break
    spans.push({ start: bestStart, end: bestEnd })
    pos = bestEnd
  }

  if (spans.length === 0) return [{ text, hit: false }]

  const segments: HighlightSegment[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) {
      segments.push({ text: text.slice(cursor, span.start), hit: false })
    }
    segments.push({ text: text.slice(span.start, span.end), hit: true })
    cursor = span.end
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hit: false })
  }
  return segments
}
