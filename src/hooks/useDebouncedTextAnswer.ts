import { useDebouncedDraft } from './useDebouncedDraft'

const DEFAULT_TEXT_ANSWER_DEBOUNCE_MS = 350

export interface UseDebouncedTextAnswerOptions {
  runId: string
  questionId: number | undefined
  isSettled: boolean
  committedText: string
  onCommitTextAnswer: (runId: string, questionId: number, textAnswer: string) => void
  debounceMs?: number
}

/**
 * Manages responsive subjective free-text editing with debounced persistence and guaranteed
 * capture-phase flush on question switch, check/submit, unmount, visibilitychange, and pagehide.
 */
export function useDebouncedTextAnswer({
  runId,
  questionId,
  isSettled,
  committedText,
  onCommitTextAnswer,
  debounceMs = DEFAULT_TEXT_ANSWER_DEBOUNCE_MS,
}: UseDebouncedTextAnswerOptions): {
  textDraft: string
  textDirty: boolean
  handleTextInput: (nextValue: string, immediate?: boolean) => void
  flushTextAnswer: () => void
} {
  const { draft, dirty, handleInput, flush } = useDebouncedDraft({
    runId,
    questionId,
    isSettled,
    committedValue: committedText,
    canEdit: !isSettled && questionId !== undefined,
    debounceMs,
    onCommit: (pending) => {
      onCommitTextAnswer(pending.runId, pending.questionId, pending.value)
    },
  })
  return { textDraft: draft, textDirty: dirty, handleTextInput: handleInput, flushTextAnswer: flush }
}
