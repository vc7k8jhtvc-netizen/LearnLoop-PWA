import type { CaseMaterial, LectureBlock, LectureEntry, LectureTableData, Question, QuestionNoteRecord } from '../types'

export type SearchFieldScope = 'all' | 'stem_options' | 'explanation' | 'notes'
export type SearchTypeFilter = 'all' | 'single_choice' | 'multiple_choice' | 'indefinite_choice' | 'short_answer'
export type SearchMatchedField = 'stem' | 'options' | 'background' | 'explanation' | 'note'
export type LectureSearchScope = 'all' | 'tables' | 'content' | 'examples'
export type LectureSearchBlockKind = 'title' | 'section' | 'table' | 'text' | 'example' | 'note'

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

export interface HighlightSegment {
  text: string
  hit: boolean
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
      explanationLower: `${q.referenceAnswer ?? ''}
${q.explanation}`.toLowerCase(),
    })
  }
  searchIndexCache.set(questions, map)
  return map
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
        lower: `${cm.title}
${cm.content}`.toLowerCase(),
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
      ? (indexed?.explanationLower ??
        `${q.referenceAnswer ?? ''}
${q.explanation}`.toLowerCase())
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

const MAX_HIGHLIGHT_TOKENS = 16

/**
 * Splits `text` into plain and highlighted segments without RegExp or HTML injection.
 * Uses longest-first matching so multi-character terms take precedence over prefixes.
 */
export function splitHighlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  if (!text) return []
  const ordered = Array.from(new Set(tokens.map((t) => t.trim().toLowerCase()).filter(Boolean)))
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_HIGHLIGHT_TOKENS)

  if (ordered.length === 0) return [{ text, hit: false }]

  const lower = text.toLowerCase()
  const nextPos = ordered.map((tok) => lower.indexOf(tok, 0))
  const spans: Array<{ start: number; end: number }> = []

  let pos = 0
  while (pos < lower.length) {
    let bestStart = -1
    let bestEnd = -1
    for (let i = 0; i < ordered.length; i++) {
      let idx = nextPos[i]
      if (idx === -1) continue
      if (idx < pos) {
        idx = lower.indexOf(ordered[i], pos)
        nextPos[i] = idx
        if (idx === -1) continue
      }
      const end = idx + ordered[i].length
      if (bestStart === -1 || idx < bestStart || (idx === bestStart && end > bestEnd)) {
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

export interface LectureSearchMatch {
  lecture: LectureEntry
  sectionId?: string
  sectionTitle?: string
  page: number
  matchedKinds: LectureSearchBlockKind[]
  snippet: string
  snippetSource?: string
  snippetKind: LectureSearchBlockKind
  score: number
  hitCount: number
}

interface IndexedLectureBlock {
  block: LectureBlock
  lower: string
  snippetSource: string
}

interface IndexedLectureSection {
  id: string
  title: string
  titleLower: string
  pageStart: number
  blocks: IndexedLectureBlock[]
}

interface IndexedLectureEntry {
  lecture: LectureEntry
  titleLower: string
  metaLower: string
  sections: IndexedLectureSection[]
}

const lectureIndexCache = new WeakMap<readonly LectureEntry[], IndexedLectureEntry[]>()

export function formatStructuredTableForSnippet(table: LectureTableData): string {
  const parts: string[] = []
  const caption = table.caption?.trim()
  if (caption) parts.push(caption)
  for (const row of table.rows) {
    const cells = row.cells.map((c) => c.text.replace(/\s+/g, ' ').trim()).filter((c) => c && c !== '—' && c !== '-')
    if (cells.length > 0) {
      parts.push(cells.join(' · '))
    }
  }
  return parts.join('；')
}

export function getLectureBlockSearchText(block: LectureBlock): string {
  if (block.kind !== 'table') return block.text
  if (block.table && block.table.rows.length > 0) {
    return formatStructuredTableForSnippet(block.table) || formatTableBlockForSnippet(block.text)
  }
  return formatTableBlockForSnippet(block.text)
}

function formatTableBlockForSnippet(text: string): string {
  const cleanedLines: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    // Drop Markdown table separator lines such as `| --- | :---: |`
    if (/^\|?[\s:\-|]+\|?$/.test(trimmed) && trimmed.includes('-')) continue
    if (trimmed.includes('|')) {
      const cells = trimmed
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c && c !== '—' && c !== '-')
      if (cells.length > 0) {
        cleanedLines.push(cells.join(' · '))
      }
    } else {
      cleanedLines.push(trimmed)
    }
  }
  return cleanedLines.join('；') || text
}

function getLectureIndex(lectures: readonly LectureEntry[]): IndexedLectureEntry[] {
  const cached = lectureIndexCache.get(lectures)
  if (cached) return cached

  const indexed: IndexedLectureEntry[] = lectures.map((lecture) => {
    const titleLower = lecture.title.toLowerCase()
    const metaLower = `${lecture.title}\n${lecture.chapter}\n${lecture.outline.join('\n')}`.toLowerCase()
    const sections: IndexedLectureSection[] = lecture.sections.map((sec) => ({
      id: sec.id,
      title: sec.title,
      titleLower: sec.title.toLowerCase(),
      pageStart: sec.pageStart,
      blocks: sec.blocks.map((block) => {
        const searchText = getLectureBlockSearchText(block)
        return {
          block,
          lower: searchText.toLowerCase(),
          snippetSource: searchText,
        }
      }),
    }))
    return { lecture, titleLower, metaLower, sections }
  })

  lectureIndexCache.set(lectures, indexed)
  return indexed
}

function blockKindToSearchKind(kind: LectureBlock['kind']): LectureSearchBlockKind {
  if (kind === 'table') return 'table'
  if (kind === 'example') return 'example'
  if (kind === 'note') return 'note'
  return 'text'
}

function blockMatchesScope(kind: LectureBlock['kind'], scope: LectureSearchScope): boolean {
  if (scope === 'all') return true
  if (scope === 'tables') return kind === 'table'
  if (scope === 'examples') return kind === 'example'
  return kind === 'heading' || kind === 'text' || kind === 'note'
}

const LECTURE_KIND_ORDER: readonly LectureSearchBlockKind[] = ['table', 'text', 'example', 'section', 'title', 'note']

interface LectureHitCandidate {
  score: number
  page: number
  sectionId?: string
  sectionTitle?: string
  snippetSource: string
  snippetKind: LectureSearchBlockKind
}

export function getLectureSearchSnippet(hit: LectureSearchMatch, tokens: readonly string[]): string {
  if (hit.snippetSource === undefined) return hit.snippet
  const limit = hit.snippetKind === 'title' || hit.snippetKind === 'section' ? 120 : 124
  return buildSnippetAround(hit.snippetSource, tokens, limit)
}

function pickBetterLectureHit(
  current: LectureHitCandidate | null,
  candidate: LectureHitCandidate,
): LectureHitCandidate {
  if (
    !current ||
    candidate.score > current.score ||
    (candidate.score === current.score && candidate.page < current.page)
  ) {
    return candidate
  }
  return current
}

/**
 * Searches offline 2026 lecture packs across titles, section headings, Markdown tables,
 * body text, and classroom examples. Returns at most one aggregated entry per lecture
 * pointing to its best-matching section and page anchor.
 */
export function searchLectures(opts: {
  lectures: readonly LectureEntry[]
  query: string
  scope?: LectureSearchScope
  deferSnippets?: boolean
}): LectureSearchMatch[] {
  const tokens = tokenizeSearchQuery(opts.query)
  if (tokens.length === 0) return []

  const scope: LectureSearchScope = opts.scope ?? 'all'
  const normalizedPhrase = tokens.join(' ')
  const indexed = getLectureIndex(opts.lectures)
  const results: LectureSearchMatch[] = []

  for (const entry of indexed) {
    const matchedKindSet = new Set<LectureSearchBlockKind>()
    let hitCount = 0
    let best: LectureHitCandidate | null = null

    if (scope === 'all' && tokens.every((tok) => entry.metaLower.includes(tok))) {
      const phraseHit = entry.titleLower.includes(normalizedPhrase)
      const directTitleHit = tokens.every((tok) => entry.titleLower.includes(tok))
      const score = (directTitleHit ? 11 : 8) + (phraseHit ? 3 : 0)
      matchedKindSet.add('title')
      hitCount += 1
      const outlineText = entry.lecture.outline.join(' · ')
      best = pickBetterLectureHit(best, {
        score,
        page: entry.lecture.pageStart,
        sectionId: entry.lecture.sections[0]?.id,
        sectionTitle: entry.lecture.sections[0]?.title,
        snippetSource: outlineText || entry.lecture.chapter || entry.lecture.title,
        snippetKind: 'title',
      })
    }

    for (const sec of entry.sections) {
      const secAllInContext = tokens.every((tok) => entry.metaLower.includes(tok) || sec.titleLower.includes(tok))
      const secDirectAny = tokens.some((tok) => sec.titleLower.includes(tok))

      if ((scope === 'all' || scope === 'content') && secAllInContext && secDirectAny) {
        const directAll = tokens.every((tok) => sec.titleLower.includes(tok))
        const phraseHit = sec.titleLower.includes(normalizedPhrase)
        const score = (directAll ? 12 : 8) + (phraseHit ? 3 : 0)
        matchedKindSet.add('section')
        hitCount += 1
        const previewBlock = sec.blocks.find((b) => b.block.kind !== 'heading')
        best = pickBetterLectureHit(best, {
          score,
          page: sec.pageStart,
          sectionId: sec.id,
          sectionTitle: sec.title,
          snippetSource: previewBlock?.snippetSource || sec.title,
          snippetKind: 'section',
        })
      }

      for (const blk of sec.blocks) {
        if (!blockMatchesScope(blk.block.kind, scope)) continue

        const allInContext = tokens.every(
          (tok) => entry.metaLower.includes(tok) || sec.titleLower.includes(tok) || blk.lower.includes(tok),
        )
        if (!allInContext) continue

        const blockDirectAny = tokens.some((tok) => blk.lower.includes(tok))
        // For tables, allow a section heading hit to surface tables under that heading;
        // for other block kinds, require the block itself to contain at least one token.
        if (!blockDirectAny && !(scope === 'tables' && secDirectAny)) {
          continue
        }

        const blockDirectAll = tokens.every((tok) => blk.lower.includes(tok))
        const phraseHit = blk.lower.includes(normalizedPhrase)
        const searchKind = blockKindToSearchKind(blk.block.kind)

        let score: number
        if (searchKind === 'table') {
          score = blockDirectAll ? 15 : blockDirectAny ? 10 : 7
        } else if (searchKind === 'text') {
          score = blockDirectAll ? 13 : 9
        } else if (searchKind === 'example') {
          score = blockDirectAll ? 10 : 7
        } else {
          score = blockDirectAll ? 7 : 5
        }
        if (phraseHit) score += 4

        matchedKindSet.add(searchKind)
        hitCount += 1
        best = pickBetterLectureHit(best, {
          score,
          page: blk.block.page,
          sectionId: sec.id,
          sectionTitle: sec.title,
          snippetSource: blk.snippetSource,
          snippetKind: searchKind,
        })
      }
    }

    if (best !== null) {
      const hit: LectureSearchMatch = {
        lecture: entry.lecture,
        sectionId: best.sectionId,
        sectionTitle: best.sectionTitle,
        page: best.page,
        matchedKinds: LECTURE_KIND_ORDER.filter((k) => matchedKindSet.has(k)),
        snippet: '',
        snippetSource: best.snippetSource,
        snippetKind: best.snippetKind,
        score: best.score,
        hitCount,
      }
      if (!opts.deferSnippets) {
        hit.snippet = getLectureSearchSnippet(hit, tokens)
        delete hit.snippetSource
      }
      results.push(hit)
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount
    return a.lecture.lessonNo - b.lecture.lessonNo || a.lecture.kpId - b.lecture.kpId
  })

  return results
}
