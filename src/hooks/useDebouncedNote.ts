import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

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
  const [noteDraft, setNoteDraft] = useState(committedNote)
  const [noteDirty, setNoteDirty] = useState(false)
  const noteContextKey = `${runId}:${isSettled ? 'settled' : 'active'}:${questionId ?? 'none'}`
  const prevNoteContextRef = useRef(noteContextKey)
  const committedNoteRef = useRef(committedNote)
  committedNoteRef.current = committedNote
  const noteTimerRef = useRef<number | null>(null)
  const pendingNoteRef = useRef<{
    runId: string
    questionId: number
    canonicalId: number
    isSettled: boolean
    value: string
  } | null>(null)
  const lastFlushedRef = useRef<{
    contextKey: string
    value: string
    prevCommitted: string
  } | null>(null)
  const onCommitActiveRef = useRef(onCommitActiveNote)
  onCommitActiveRef.current = onCommitActiveNote
  const onCommitSettledRef = useRef(onCommitSettledReviewNote)
  onCommitSettledRef.current = onCommitSettledReviewNote

  const flushNote = useCallback(() => {
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current)
      noteTimerRef.current = null
    }
    const pending = pendingNoteRef.current
    if (!pending) return
    pendingNoteRef.current = null
    lastFlushedRef.current = {
      contextKey: `${pending.runId}:${pending.isSettled ? 'settled' : 'active'}:${pending.questionId}`,
      value: pending.value,
      prevCommitted: committedNoteRef.current,
    }
    setNoteDirty(false)
    if (pending.isSettled) {
      onCommitSettledRef.current(pending.runId, pending.questionId, pending.canonicalId, pending.value)
    } else {
      onCommitActiveRef.current(pending.runId, pending.questionId, pending.value)
    }
  }, [])

  useEffect(() => {
    if (prevNoteContextRef.current !== noteContextKey) {
      flushNote()
      lastFlushedRef.current = null
      prevNoteContextRef.current = noteContextKey
      setNoteDraft(committedNote)
      setNoteDirty(false)
      return
    }
    if (pendingNoteRef.current) return
    const flushed = lastFlushedRef.current
    if (flushed && flushed.contextKey === noteContextKey) {
      if (committedNote === flushed.value) {
        lastFlushedRef.current = null
        setNoteDraft(committedNote)
        return
      }
      if (committedNote === flushed.prevCommitted) {
        // Parent has not reflected our flushed value yet; avoid snapping back to stale text
        return
      }
      lastFlushedRef.current = null
    }
    setNoteDraft(committedNote)
  }, [noteContextKey, committedNote, flushNote])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushNote()
    }
    const handlePageHide = () => flushNote()
    // Capture phase ensures pending note text commits before App-level background sync triggers
    document.addEventListener('visibilitychange', handleVisibilityChange, true)
    window.addEventListener('pagehide', handlePageHide, true)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange, true)
      window.removeEventListener('pagehide', handlePageHide, true)
      flushNote()
    }
  }, [flushNote])

  const handleNoteInput = useCallback(
    (nextValue: string, immediate = false) => {
      if (questionId === undefined || canonicalId === undefined) return
      const pending = pendingNoteRef.current
      if (prevNoteContextRef.current !== noteContextKey) {
        if (pending) flushNote()
        prevNoteContextRef.current = noteContextKey
      }
      setNoteDraft(nextValue)
      const flushed = lastFlushedRef.current
      const flushedForContext = Boolean(flushed && flushed.contextKey === noteContextKey)
      const baseline = flushedForContext ? flushed!.value : committedNoteRef.current
      if (nextValue === baseline) {
        if (noteTimerRef.current !== null) {
          window.clearTimeout(noteTimerRef.current)
          noteTimerRef.current = null
        }
        pendingNoteRef.current = null
        setNoteDirty(false)
        return
      }
      lastFlushedRef.current = null
      pendingNoteRef.current = {
        runId,
        questionId,
        canonicalId,
        isSettled,
        value: nextValue,
      }
      if (immediate) {
        flushNote()
        return
      }
      setNoteDirty(true)
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current)
      }
      noteTimerRef.current = window.setTimeout(() => {
        flushNote()
      }, debounceMs)
    },
    [runId, questionId, canonicalId, isSettled, noteContextKey, debounceMs, flushNote],
  )

  const isContextChanged = prevNoteContextRef.current !== noteContextKey
  const effectiveNoteDraft = isContextChanged ? committedNote : noteDraft
  const effectiveNoteDirty = isContextChanged ? false : noteDirty

  return {
    noteDraft: effectiveNoteDraft,
    noteDirty: effectiveNoteDirty,
    handleNoteInput,
    flushNote,
  }
}
