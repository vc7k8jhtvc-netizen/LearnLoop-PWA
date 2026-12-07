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

export function buildSnippetAround(text: string, tokens: readonly string[], maxLen = 96): string {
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
