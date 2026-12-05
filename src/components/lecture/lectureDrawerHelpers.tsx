import { getLectureBlockSearchText, splitHighlightSegments, type LectureSearchScope } from '../../lib/search'
import type { LectureBlock, LectureSection } from '../../types'

export function renderLectureHighlighted(text: string, tokens: readonly string[]) {
  if (tokens.length === 0 || !text) return text
  return splitHighlightSegments(text, tokens).map((seg, idx) =>
    seg.hit ? (
      <mark key={idx} className="searchHitMark">
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  )
}

export function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

export function resolveExampleExpanded(opts: {
  key: string
  overrides: Readonly<Record<string, boolean>>
  expandAll: boolean
  isLinkedMatch: boolean
  isSearchMatch: boolean
}): boolean {
  if (Object.prototype.hasOwnProperty.call(opts.overrides, opts.key)) {
    return Boolean(opts.overrides[opts.key])
  }
  return Boolean(opts.expandAll || opts.isLinkedMatch || opts.isSearchMatch)
}

export function resolveExampleAnswerVisible(opts: {
  key: string
  overrides: Readonly<Record<string, boolean>>
  isLinkedMatch: boolean
  answerSearchHit: boolean
}): boolean {
  if (Object.prototype.hasOwnProperty.call(opts.overrides, opts.key)) {
    return Boolean(opts.overrides[opts.key])
  }
  return Boolean(opts.isLinkedMatch || opts.answerSearchHit)
}

export interface FilteredLectureBlock {
  blk: LectureBlock
  origIndex: number
  isSearchMatch: boolean
}

export interface FilteredLectureSection {
  sectionTitleHit: boolean
  visibleBlocks: FilteredLectureBlock[]
  hitCount: number
}

function blockAllowedForScope(kind: LectureBlock['kind'], scope: LectureSearchScope): boolean {
  if (scope === 'all') return true
  if (scope === 'tables') return kind === 'table'
  if (scope === 'examples') return kind === 'example'
  return kind === 'heading' || kind === 'text' || kind === 'note'
}

export function filterSectionBlocksForSearch(
  sec: LectureSection,
  searchTokens: readonly string[],
  lectureContextLower = '',
  scope: LectureSearchScope = 'all',
): FilteredLectureSection {
  if (searchTokens.length === 0) {
    return {
      sectionTitleHit: false,
      visibleBlocks: sec.blocks.map((blk, origIndex) => ({
        blk,
        origIndex,
        isSearchMatch: false,
      })),
      hitCount: 0,
    }
  }

  const lowerTitle = sec.title.toLowerCase()
  const hasContext = lectureContextLower.length > 0
  const sectionTitleHit = hasContext
    ? searchTokens.some((t) => lowerTitle.includes(t)) &&
      searchTokens.every((t) => lowerTitle.includes(t) || lectureContextLower.includes(t))
    : searchTokens.every((t) => lowerTitle.includes(t))

  const blockMatches = sec.blocks.map((blk) => {
    if (!blockAllowedForScope(blk.kind, scope)) return false
    const lower = getLectureBlockSearchText(blk).toLowerCase()
    if (!hasContext) {
      return searchTokens.every((t) => lower.includes(t))
    }
    return (
      searchTokens.some((t) => lower.includes(t)) &&
      searchTokens.every((t) => lower.includes(t) || lowerTitle.includes(t) || lectureContextLower.includes(t))
    )
  })
  const matchedBlockCount = blockMatches.filter(Boolean).length
  const hitCount = (sectionTitleHit ? 1 : 0) + matchedBlockCount

  if (sectionTitleHit && matchedBlockCount === 0) {
    return {
      sectionTitleHit: true,
      visibleBlocks: sec.blocks
        .map((blk, origIndex) => ({ blk, origIndex, isSearchMatch: false }))
        .filter(({ blk }) => blockAllowedForScope(blk.kind, scope)),
      hitCount,
    }
  }

  const visibleBlocks: FilteredLectureBlock[] = []
  for (let i = 0; i < sec.blocks.length; i += 1) {
    const blk = sec.blocks[i]
    const isMatch = blockMatches[i]
    if (blk.kind === 'heading') {
      let hasMatchingChild = false
      for (let j = i + 1; j < sec.blocks.length; j += 1) {
        if (sec.blocks[j].kind === 'heading') break
        if (blockMatches[j]) {
          hasMatchingChild = true
          break
        }
      }
      if (isMatch || hasMatchingChild) {
        visibleBlocks.push({ blk, origIndex: i, isSearchMatch: isMatch })
      }
    } else if (isMatch) {
      visibleBlocks.push({ blk, origIndex: i, isSearchMatch: true })
    }
  }

  return { sectionTitleHit, visibleBlocks, hitCount }
}
