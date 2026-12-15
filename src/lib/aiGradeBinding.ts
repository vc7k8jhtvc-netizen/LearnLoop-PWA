export interface AiGradeBinding {
  runId: string
  answerDigests: ReadonlyMap<number, string>
}

/** Normalizes line endings/trailing whitespace so formatting-only edits don't invalidate receipts. */
export function normalizeAnswerForDigest(raw: string | undefined): string {
  return (raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim()
}

/**
 * Lightweight deterministic digest binding an AI grading receipt to the exact
 * subjective answer text it was generated for.
 */
export function computeAnswerDigest(raw: string | undefined): string {
  const normalized = normalizeAnswerForDigest(raw)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i
    h2 = Math.imul(h2, 0x85ebca6b)
    h2 ^= h2 >>> 13
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

/** Defense-in-depth check used during backfill; legacy receipts without binding fields remain allowed. */
export function matchesAiGradeBinding(
  item: { runId?: string; answerDigest?: string },
  targetRunId: string,
  currentAnswer: string | undefined,
): boolean {
  if (item.runId !== undefined && item.runId !== targetRunId) return false
  if (item.answerDigest !== undefined && item.answerDigest !== computeAnswerDigest(currentAnswer)) return false
  return true
}
