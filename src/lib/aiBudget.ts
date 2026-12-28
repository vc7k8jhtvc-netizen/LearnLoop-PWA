/** Shared client-side bounds for every direct AI request. */
export const AI_MAX_INPUT_CHARS = 48_000
export const AI_MAX_REQUEST_BODY_CHARS = 64_000
/** Image-bearing requests use DeepSeek's multimodal body limit instead of the text-only cap. */
export const AI_MAX_IMAGE_REQUEST_BODY_CHARS = 16 * 1024 * 1024

/** Prompt targets leave room for the system message and follow-up history. */
export const AI_TUTOR_PROMPT_BUDGET_CHARS = 24_000
export const AI_GRADING_PROMPT_BUDGET_CHARS = 46_000

/** Follow-up chat keeps only a bounded recent window of text and tool state. */
export const AI_MAX_FOLLOW_UP_QUESTION_CHARS = 2_000
export const AI_MAX_SYSTEM_PROMPT_CHARS = 1_500
export const AI_MAX_INITIAL_ANSWER_CHARS = 11_000
export const AI_MAX_FOLLOW_UP_HISTORY_MESSAGES = 12
export const AI_MAX_FOLLOW_UP_HISTORY_CHARS = 9_000
export const AI_MAX_TOOL_STATE_CHARS = 6_000

/** UTF-16-length-bounded truncation that never splits a surrogate pair. */
export function clipAiText(text: string, maxChars: number): string {
  if (maxChars <= 0 || !text) return ''
  if (text.length <= maxChars) return text
  if (maxChars === 1) return '…'
  let end = maxChars - 1
  const lastCode = text.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1
  return `${text.slice(0, end)}…`
}

export function serializedCharLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return Number.POSITIVE_INFINITY
  }
}
