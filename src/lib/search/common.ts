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

interface FoldedSearchText {
  folded: string
  /** UTF-16 index in the original text for each folded code unit's start. */
  starts: number[]
  /** UTF-16 index (exclusive) in the original text for each folded code unit. */
  ends: number[]
}

/**
 * Lowercases per code point while recording a folded→original index map.
 * Rare Unicode case mappings (e.g. `İ` → `i\u0307`) can change string length;
 * this keeps snippet windows and highlight spans aligned with the original text.
 */
function foldSearchText(text: string): FoldedSearchText {
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i)!
    const char = String.fromCodePoint(codePoint)
    const width = char.length
    const lowered = char.toLowerCase()
    for (let k = 0; k < lowered.length; k += 1) {
      folded += lowered[k]
      starts.push(i)
      ends.push(i + width)
    }
    i += width
  }
  return { folded, starts, ends }
}

function foldToken(token: string): string {
  return foldSearchText(token).folded
}

export function buildSnippetAround(text: string, tokens: readonly string[], maxLen = 96): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxLen) return clean
  const folded = foldSearchText(clean)
  let firstIdx = -1
  for (const rawToken of tokens) {
    const token = foldToken(rawToken)
    if (!token) continue
    const foldedIdx = folded.folded.indexOf(token)
    if (foldedIdx === -1) continue
    const idx = folded.starts[foldedIdx]
    if (firstIdx === -1 || idx < firstIdx) {
      firstIdx = idx
    }
  }
  if (firstIdx === -1) return `${clean.slice(0, maxLen)}…`
  const lead = Math.floor(maxLen * 0.35)
  const start = Math.max(0, firstIdx - lead)
  const end = Math.min(clean.length, start + maxLen)
  const adjStart = Math.max(0, end - maxLen)
  return `${adjStart > 0 ? '…' : ''}${clean.slice(adjStart, end)}${end < clean.length ? '…' : ''}`
}

const MAX_HIGHLIGHT_TOKENS = 16

/**
 * Splits `text` into plain and highlighted segments without RegExp or HTML injection.
 * Uses longest-first matching so multi-character terms take precedence over prefixes.
 */
export function splitHighlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  if (!text) return []
  const ordered = Array.from(new Set(tokens.map((t) => foldToken(t.trim())).filter(Boolean)))
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_HIGHLIGHT_TOKENS)

  if (ordered.length === 0) return [{ text, hit: false }]

  const folded = foldSearchText(text)
  const lower = folded.folded
  const nextPos = ordered.map((tok) => lower.indexOf(tok, 0))
  const foldedSpans: Array<{ start: number; end: number }> = []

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
    const start = folded.starts[bestStart]
    const end = folded.ends[bestEnd - 1]
    if (end > start) foldedSpans.push({ start, end })
    pos = bestEnd
  }

  if (foldedSpans.length === 0) return [{ text, hit: false }]

  const segments: HighlightSegment[] = []
  let cursor = 0
  for (const span of foldedSpans) {
    const start = Math.max(span.start, cursor)
    if (start >= span.end) continue
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), hit: false })
    }
    segments.push({ text: text.slice(start, span.end), hit: true })
    cursor = span.end
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hit: false })
  }
  return segments
}
