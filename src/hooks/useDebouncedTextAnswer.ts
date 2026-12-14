import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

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
  const [textDraft, setTextDraft] = useState(committedText)
  const [textDirty, setTextDirty] = useState(false)
  const contextKey = `${runId}:${isSettled ? 'settled' : 'active'}:${questionId ?? 'none'}`
  const prevContextRef = useRef(contextKey)
  const committedTextRef = useRef(committedText)
  committedTextRef.current = committedText
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef<{
    runId: string
    questionId: number
    value: string
  } | null>(null)
  const lastFlushedRef = useRef<{
    contextKey: string
    value: string
    prevCommitted: string
  } | null>(null)
  const onCommitRef = useRef(onCommitTextAnswer)
  onCommitRef.current = onCommitTextAnswer

  const flushTextAnswer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = pendingRef.current
    if (!pending) return
    pendingRef.current = null
    lastFlushedRef.current = {
      contextKey: `${pending.runId}:active:${pending.questionId}`,
      value: pending.value,
      prevCommitted: committedTextRef.current,
    }
    setTextDirty(false)
    onCommitRef.current(pending.runId, pending.questionId, pending.value)
  }, [])

  useEffect(() => {
    if (prevContextRef.current !== contextKey) {
      flushTextAnswer()
      lastFlushedRef.current = null
      prevContextRef.current = contextKey
      setTextDraft(committedText)
      setTextDirty(false)
      return
    }
    if (pendingRef.current) return
    const flushed = lastFlushedRef.current
    if (flushed && flushed.contextKey === contextKey) {
      if (committedText === flushed.value) {
        lastFlushedRef.current = null
        setTextDraft(committedText)
        return
      }
      if (committedText === flushed.prevCommitted) {
        return
      }
      lastFlushedRef.current = null
    }
    setTextDraft(committedText)
  }, [contextKey, committedText, flushTextAnswer])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushTextAnswer()
    }
    const handlePageHide = () => flushTextAnswer()
    document.addEventListener('visibilitychange', handleVisibilityChange, true)
    window.addEventListener('pagehide', handlePageHide, true)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange, true)
      window.removeEventListener('pagehide', handlePageHide, true)
      flushTextAnswer()
    }
  }, [flushTextAnswer])

  const handleTextInput = useCallback(
    (nextValue: string, immediate = false) => {
      if (isSettled || questionId === undefined) return
      const pending = pendingRef.current
      if (prevContextRef.current !== contextKey) {
        if (pending) flushTextAnswer()
        prevContextRef.current = contextKey
      }
      setTextDraft(nextValue)
      const flushed = lastFlushedRef.current
      const flushedForContext = Boolean(flushed && flushed.contextKey === contextKey)
      const baseline = flushedForContext ? flushed!.value : committedTextRef.current
      if (nextValue === baseline) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
          timerRef.current = null
        }
        pendingRef.current = null
        setTextDirty(false)
        return
      }
      lastFlushedRef.current = null
      pendingRef.current = {
        runId,
        questionId,
        value: nextValue,
      }
      if (immediate) {
        flushTextAnswer()
        return
      }
      setTextDirty(true)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        flushTextAnswer()
      }, debounceMs)
    },
    [runId, questionId, isSettled, contextKey, debounceMs, flushTextAnswer],
  )

  const isContextChanged = prevContextRef.current !== contextKey
  const effectiveTextDraft = isContextChanged ? committedText : textDraft
  const effectiveTextDirty = isContextChanged ? false : textDirty

  return {
    textDraft: effectiveTextDraft,
    textDirty: effectiveTextDirty,
    handleTextInput,
    flushTextAnswer,
  }
}
