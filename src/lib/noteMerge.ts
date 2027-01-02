export const REVIEW_NOTE_TAG = '[复盘补记]'
export const ACTIVE_RUN_NOTE_TAG = '[本轮笔记]'

const TAG_LINE_RE = /^\[(?:本轮笔记|复盘补记)\](?:[ \t]|$)/

/**
 * Checks for an exact tagged section (tag + content) delimited by string or line
 * boundaries, so a bare substring inside unrelated text never suppresses a merge.
 */
function containsTaggedSegment(text: string, tag: string, content: string): boolean {
  return findTaggedSegmentRange(text, tag, content) !== null
}

function findTaggedSegmentRange(
  text: string,
  tag: string,
  content: string,
): { lines: string[]; start: number; end: number } | null {
  if (!content) return null
  const lines = text.split(/\r?\n/)
  const target = content.trim()
  for (let start = 0; start < lines.length; start += 1) {
    const line = lines[start]
    if (!line.startsWith(tag)) continue
    const after = line.charAt(tag.length)
    if (after !== '' && after !== ' ' && after !== '\t') continue
    let end = start + 1
    while (end < lines.length && !TAG_LINE_RE.test(lines[end])) end += 1
    const firstLine = line.slice(tag.length).trimStart()
    const segmentContent = [firstLine, ...lines.slice(start + 1, end)].join('\n').trim()
    if (segmentContent === target) return { lines, start, end }
  }
  return null
}

/** Replaces or removes a tagged segment at any position while keeping other segments intact. */
function rewriteTaggedSegment(text: string, tag: string, prevContent: string, nextContent: string): string | null {
  const found = findTaggedSegmentRange(text, tag, prevContent)
  if (!found) return null
  const { lines, start, end } = found
  const replacement = nextContent.trim()
  const replacementLines = replacement ? [`${tag} ${replacement}`] : []
  const nextLines = [...lines.slice(0, start), ...replacementLines, ...lines.slice(end)]
  return nextLines.join('\n').trim()
}

/**
 * Merges a settled review note into the canonical question note without discarding
 * earlier notes or other tabs' updates. A `[复盘补记]` block is added or replaced
 * in place, leaving any historical and `[本轮笔记]` sections untouched.
 */
export function mergeReviewNoteIntoCanonicalNote(opts: {
  existingCanonicalText?: string
  originalNote: string
  prevReviewNote?: string
  nextReviewNote: string
}): string {
  const nextReview = opts.nextReviewNote.trim()
  const prevReview = (opts.prevReviewNote ?? '').trim()
  const originalNote = opts.originalNote.trim()
  const existing = (opts.existingCanonicalText ?? '').trim()

  if (!existing || (prevReview && existing === prevReview)) {
    if (originalNote && nextReview) return `${originalNote}\n${REVIEW_NOTE_TAG} ${nextReview}`
    return nextReview || originalNote
  }

  if (prevReview) {
    const rewritten = rewriteTaggedSegment(existing, REVIEW_NOTE_TAG, prevReview, nextReview)
    if (rewritten !== null) return rewritten || originalNote
  }

  if (existing === originalNote) {
    return nextReview ? `${existing}\n${REVIEW_NOTE_TAG} ${nextReview}` : existing
  }

  if (!nextReview) return existing
  if (containsTaggedSegment(existing, REVIEW_NOTE_TAG, nextReview)) return existing
  return `${existing}\n${REVIEW_NOTE_TAG} ${nextReview}`
}

/**
 * Merges the active run's note into the canonical question note as an independent
 * `[本轮笔记]` section. Editing or clearing only replaces/removes that section so
 * historical notes and other tabs' updates stay intact. When there is no history
 * yet, the note is kept as plain text for backwards compatibility.
 */
export function mergeActiveRunNoteIntoCanonicalNote(opts: {
  existingCanonicalText?: string
  prevRunNote?: string
  nextRunNote: string
}): string {
  const existing = (opts.existingCanonicalText ?? '').trim()
  const prevRun = (opts.prevRunNote ?? '').trim()
  const nextRun = opts.nextRunNote.trim()

  // No history, or the canonical note currently only holds this run's note.
  if (!existing || existing === prevRun) {
    return nextRun
  }

  if (prevRun) {
    const rewritten = rewriteTaggedSegment(existing, ACTIVE_RUN_NOTE_TAG, prevRun, nextRun)
    if (rewritten !== null) return rewritten
  }

  if (!nextRun) return existing
  if (containsTaggedSegment(existing, ACTIVE_RUN_NOTE_TAG, nextRun)) return existing
  return `${existing}\n${ACTIVE_RUN_NOTE_TAG} ${nextRun}`
}

const SEGMENT_TAG_PATTERN = /\n\[(?:本轮笔记|复盘补记)\] /

/**
 * Extracts only the current run's note from a stored draft note. New writes keep
 * `draft.note` current-only; this defensively trims legacy snapshots that stored
 * the full canonical note (including history) in the draft.
 */
export function extractCurrentRunNote(storedNote: string, canonicalText?: string): string {
  if (!storedNote) return ''
  const canonical = (canonicalText ?? '').trim()
  const tagToken = `${ACTIVE_RUN_NOTE_TAG} `
  const candidate =
    storedNote.includes(tagToken) || (canonical && storedNote.trim() === canonical && canonical.includes(tagToken))
      ? storedNote
      : null
  if (!candidate) return storedNote
  const lastIdx = candidate.lastIndexOf(tagToken)
  if (lastIdx < 0) return storedNote
  const rest = candidate.slice(lastIdx + tagToken.length)
  const cut = rest.search(SEGMENT_TAG_PATTERN)
  const current = (cut >= 0 ? rest.slice(0, cut) : rest).trim()
  return current || ''
}

function removeTaggedSegment(text: string, tag: string, content: string): string {
  if (!content) return text
  const suffix = `\n${tag} ${content}`
  if (text.endsWith(suffix)) return text.slice(0, text.length - suffix.length).trim()
  const lastIdx = text.lastIndexOf(suffix)
  if (lastIdx >= 0) {
    const tail = text.slice(lastIdx + suffix.length)
    if (!tail.trim()) return text.slice(0, lastIdx).trim()
    if (tail.startsWith('\n')) return `${text.slice(0, lastIdx)}${tail}`.trim()
  }
  if (text === `${tag} ${content}`) return ''
  if (text.startsWith(`${tag} ${content}\n`)) return text.slice(tag.length + content.length + 2).trim()
  return text
}

/**
 * Returns the historical portion of a canonical note after removing the current
 * run's note/original submission and review note. Used by the "历史笔记" hint so
 * the current round is never presented as history or duplicated on quote.
 */
export function extractHistoricalNote(
  canonicalText: string | undefined,
  opts?: {
    currentRunNote?: string
    currentOriginalNote?: string
    currentReviewNote?: string
  },
): string {
  let text = (canonicalText ?? '').trim()
  if (!text) return ''
  const review = (opts?.currentReviewNote ?? '').trim()
  if (review) text = removeTaggedSegment(text, REVIEW_NOTE_TAG, review)
  const runNotes = new Set(
    [(opts?.currentRunNote ?? '').trim(), (opts?.currentOriginalNote ?? '').trim()].filter(Boolean),
  )
  for (const note of runNotes) {
    text = removeTaggedSegment(text, ACTIVE_RUN_NOTE_TAG, note)
  }
  const original = (opts?.currentOriginalNote ?? '').trim()
  if (original && text === original) text = ''
  const run = (opts?.currentRunNote ?? '').trim()
  if (run && text === run) text = ''
  return text.trim()
}
