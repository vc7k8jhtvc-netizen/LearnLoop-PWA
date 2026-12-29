import type { LectureBlock, LectureEntry, LectureTableData } from '../../types'
import { splitMarkdownTableRow } from '../markdown'
import { buildSnippetAround, tokenizeSearchQuery } from './common'

export type LectureSearchScope = 'all' | 'tables' | 'content' | 'examples'
export type LectureSearchBlockKind = 'title' | 'section' | 'table' | 'text' | 'example' | 'note'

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
      const cells = splitMarkdownTableRow(trimmed).filter((c) => c && c !== '—' && c !== '-')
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
      const phraseHit = entry.metaLower.includes(normalizedPhrase)
      const directTitleHit = tokens.every((tok) => entry.titleLower.includes(tok))
      const chapterLower = entry.lecture.chapter.toLowerCase()
      const directChapterHit = tokens.every((tok) => chapterLower.includes(tok))
      const outlineText = entry.lecture.outline.join(' · ')
      const outlineLower = outlineText.toLowerCase()
      const directOutlineHit = tokens.every((tok) => outlineLower.includes(tok))
      const hitKind = directTitleHit ? 'title' : directChapterHit ? 'section' : 'text'
      const score = (directTitleHit ? 14 : directChapterHit ? 9 : directOutlineHit ? 8 : 7) + (phraseHit ? 3 : 0)
      matchedKindSet.add(hitKind)
      hitCount += 1
      const snippetSource = directTitleHit
        ? [entry.lecture.title, outlineText].filter(Boolean).join(' · ')
        : directChapterHit
          ? [entry.lecture.chapter, outlineText].filter(Boolean).join(' · ')
          : [entry.lecture.title, entry.lecture.chapter, outlineText].filter(Boolean).join(' · ')
      best = pickBetterLectureHit(best, {
        score,
        page: entry.lecture.pageStart,
        sectionId: entry.lecture.sections[0]?.id,
        sectionTitle: entry.lecture.sections[0]?.title,
        snippetSource,
        snippetKind: hitKind,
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
