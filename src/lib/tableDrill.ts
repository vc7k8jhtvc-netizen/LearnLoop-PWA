import type { LectureBlock, SubjectLecturePack, SubjectPack } from '../types'
import { getKnowledgePointCategory } from './lectureLink'
import { countMaskableLectureTableBlock } from './tableMask'

export interface MaskableTableEntry {
  id: string
  subjectCode: string
  kpId: number
  kpCode: string
  kpTitle: string
  chapter: string
  category: string
  sectionId: string
  sectionTitle: string
  page: number
  caption: string
  maskableCount: number
  block: LectureBlock
  searchText: string
}

const MAX_FALLBACK_CAPTION_LEN = 48

function deriveTableCaption(block: LectureBlock, sectionTitle: string, tableSeqInSection: number): string {
  const structuredCaption = block.table?.caption?.trim()
  if (structuredCaption) return structuredCaption

  const firstHeaderRow = block.table?.rows.find((r) => r.isHeader || r.cells.every((c) => c.isHeader))
  if (firstHeaderRow && firstHeaderRow.cells.length > 0) {
    const joined = firstHeaderRow.cells
      .map((c) => c.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' / ')
    if (joined) {
      return joined.length > MAX_FALLBACK_CAPTION_LEN ? `${joined.slice(0, MAX_FALLBACK_CAPTION_LEN - 1)}…` : joined
    }
  }

  return tableSeqInSection > 1 ? `${sectionTitle}（表 ${tableSeqInSection}）` : `${sectionTitle}（规范表）`
}

function buildTableSearchText(
  kpTitle: string,
  chapter: string,
  sectionTitle: string,
  caption: string,
  block: LectureBlock,
): string {
  const parts: string[] = [kpTitle, chapter, sectionTitle, caption]
  if (block.table && block.table.rows.length > 0) {
    for (const row of block.table.rows) {
      for (const cell of row.cells) {
        if (cell.text) parts.push(cell.text)
      }
    }
  } else if (block.text) {
    parts.push(block.text)
  }
  return parts.join(' ').toLowerCase()
}

/**
 * Extracts all lecture tables containing at least one maskable numeric parameter
 * so candidates can drill fire-code values across the entire subject.
 */
export function extractMaskableTables(pack: SubjectPack, lecturePack: SubjectLecturePack): MaskableTableEntry[] {
  const kpById = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
  const entries: MaskableTableEntry[] = []

  for (const lecture of lecturePack.lectures) {
    const kp = kpById.get(lecture.kpId)
    const category = kp ? getKnowledgePointCategory(kp) : '其他'
    const chapter = lecture.chapter || kp?.chapter || ''

    for (const section of lecture.sections) {
      let tableSeq = 0
      section.blocks.forEach((block, blockIdx) => {
        if (block.kind !== 'table') return
        tableSeq += 1
        const maskableCount = countMaskableLectureTableBlock(block)
        if (maskableCount <= 0) return
        const caption = deriveTableCaption(block, section.title, tableSeq)
        entries.push({
          id: `${pack.subject.code}:${lecture.code}:${section.id}:${blockIdx}`,
          subjectCode: pack.subject.code,
          kpId: lecture.kpId,
          kpCode: lecture.code,
          kpTitle: lecture.title,
          chapter,
          category,
          sectionId: section.id,
          sectionTitle: section.title,
          page: block.page,
          caption,
          maskableCount,
          block,
          searchText: buildTableSearchText(lecture.title, chapter, section.title, caption, block),
        })
      })
    }
  }

  return entries
}

/**
 * Collects distinct textbook part/category labels preserving curriculum order.
 */
export function collectTableCategories(entries: readonly MaskableTableEntry[]): string[] {
  const seen = new Set<string>(['全部'])
  for (const entry of entries) {
    seen.add(entry.category)
  }
  return Array.from(seen)
}

/**
 * Filters maskable tables by category, optional favorites-only toggle, and whitespace-separated keywords.
 */
export function filterMaskableTables(
  entries: readonly MaskableTableEntry[],
  opts: {
    category: string
    starredOnly: boolean
    starredSet: ReadonlySet<string>
    query: string
  },
): MaskableTableEntry[] {
  const tokens = opts.query.trim().toLowerCase().split(/\s+/).filter(Boolean)

  return entries.filter((entry) => {
    if (opts.category !== '全部' && entry.category !== opts.category) return false
    if (opts.starredOnly && !opts.starredSet.has(entry.id)) return false
    if (tokens.length > 0 && !tokens.every((tok) => entry.searchText.includes(tok))) return false
    return true
  })
}

/**
 * Picks a random table ID from the candidate list, avoiding an immediate repeat when >1 item exists.
 */
export function pickRandomTableId(
  entries: readonly MaskableTableEntry[],
  currentId: string | null,
  rng: () => number = Math.random,
): string | null {
  if (entries.length === 0) return null
  if (entries.length === 1) return entries[0].id
  const pool = currentId ? entries.filter((e) => e.id !== currentId) : entries
  const source = pool.length > 0 ? pool : entries
  const raw = rng()
  const clamped = Number.isFinite(raw) ? Math.min(0.9999999999, Math.max(0, raw)) : 0
  return source[Math.floor(clamped * source.length)].id
}
