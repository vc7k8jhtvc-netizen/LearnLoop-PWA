import { useDebouncedDraft } from './useDebouncedDraft'

const DEFAULT_NOTE_DEBOUNCE_MS = 350

export interface UseDebouncedNoteOptions {
  runId: string
  questionId: number | undefined
  canonicalId: number | undefined
  isSettled: boolean
  committedNote: string
  onCommitActiveNote: (runId: string, questionId: number, note: string) => void
  onCommitSettledReviewNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  debounceMs?: number
}

/**
 * Manages responsive local note editing with debounced persistence and guaranteed
 * capture-phase flush on question switch, blur, unmount, visibilitychange, and pagehide.
 */
export function useDebouncedNote({
  runId,
  questionId,
  canonicalId,
  isSettled,
  committedNote,
  onCommitActiveNote,
  onCommitSettledReviewNote,
  debounceMs = DEFAULT_NOTE_DEBOUNCE_MS,
}: UseDebouncedNoteOptions): {
  noteDraft: string
  noteDirty: boolean
  handleNoteInput: (nextValue: string, immediate?: boolean) => void
  flushNote: () => void
} {
  const { draft, dirty, handleInput, flush } = useDebouncedDraft({
    runId,
    questionId,
    isSettled,
    committedValue: committedNote,
    canEdit: questionId !== undefined && canonicalId !== undefined,
    extra: canonicalId,
    debounceMs,
    onCommit: (pending) => {
      if (pending.isSettled) {
        onCommitSettledReviewNote(pending.runId, pending.questionId, pending.extra ?? 0, pending.value)
      } else {
        onCommitActiveNote(pending.runId, pending.questionId, pending.value)
      }
    },
  })
  return { noteDraft: draft, noteDirty: dirty, handleNoteInput: handleInput, flushNote: flush }
}
