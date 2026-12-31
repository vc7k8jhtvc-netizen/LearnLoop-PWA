export interface AiGradeBinding {
  runId: string
  answerDigests: ReadonlyMap<number, string>
}

/** Normalizes line endings/trailing whitespace so formatting-only edits don't invalidate receipts. */
function normalizeAnswerForDigest(raw: string | undefined): string {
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

/** Matches normalized blank answers so unsubmitted questions cannot be graded by digest. */
export const EMPTY_ANSWER_DIGEST = computeAnswerDigest('')

/**
 * Strict defense-in-depth check used during parsing and backfill: receipts must
 * carry the exact target runId and answerDigest for a non-empty current answer.
 */
export function matchesAiGradeBinding(
  item: { runId?: string; answerDigest?: string },
  targetRunId: string,
  currentAnswer: string | undefined,
): boolean {
  const expectedRunId = typeof targetRunId === 'string' ? targetRunId.trim() : ''
  if (!expectedRunId) return false
  if (typeof item.runId !== 'string' || item.runId.trim() !== expectedRunId) return false
  if (normalizeAnswerForDigest(currentAnswer).length === 0) return false
  if (typeof item.answerDigest !== 'string' || item.answerDigest.trim().length === 0) return false
  return item.answerDigest.trim() === computeAnswerDigest(currentAnswer)
}
