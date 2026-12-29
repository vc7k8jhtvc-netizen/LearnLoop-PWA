import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

export interface DebouncedDraftPending {
  runId: string
  questionId: number
  isSettled: boolean
  value: string
  extra?: number
}

export interface UseDebouncedDraftOptions {
  runId: string
  questionId: number | undefined
  isSettled: boolean
  committedValue: string
  /** Whether an input is allowed in the current context (e.g. settled text answers are read-only). */
  canEdit: boolean
  /** Extra metadata captured with the pending value (e.g. canonicalId for note commits). */
  extra?: number
  onCommit: (pending: DebouncedDraftPending) => void
  debounceMs: number
}

/**
 * Shared debounced text-draft engine: responsive local editing with guaranteed
 * capture-phase flush on question switch, blur, unmount, visibilitychange, and pagehide.
 */
export function useDebouncedDraft({
  runId,
  questionId,
  isSettled,
  committedValue,
  canEdit,
  extra,
  onCommit,
  debounceMs,
}: UseDebouncedDraftOptions): {
  draft: string
  dirty: boolean
  handleInput: (nextValue: string, immediate?: boolean) => void
  flush: () => void
} {
  const [draft, setDraft] = useState(committedValue)
  const [dirty, setDirty] = useState(false)
  const contextKey = `${runId}:${isSettled ? 'settled' : 'active'}:${questionId ?? 'none'}`
  const prevContextRef = useRef(contextKey)
  const committedRef = useRef(committedValue)
  committedRef.current = committedValue
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef<DebouncedDraftPending | null>(null)
  const lastFlushedRef = useRef<{ contextKey: string; value: string; prevCommitted: string } | null>(null)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = pendingRef.current
    if (!pending) return
    pendingRef.current = null
    lastFlushedRef.current = {
      contextKey: `${pending.runId}:${pending.isSettled ? 'settled' : 'active'}:${pending.questionId}`,
      value: pending.value,
      prevCommitted: committedRef.current,
    }
    setDirty(false)
    onCommitRef.current(pending)
  }, [])

  useEffect(() => {
    if (prevContextRef.current !== contextKey) {
      flush()
      lastFlushedRef.current = null
      prevContextRef.current = contextKey
      setDraft(committedValue)
      setDirty(false)
      return
    }
    if (pendingRef.current) return
    const flushed = lastFlushedRef.current
    if (flushed && flushed.contextKey === contextKey) {
      if (committedValue === flushed.value) {
        lastFlushedRef.current = null
        setDraft(committedValue)
        return
      }
      if (committedValue === flushed.prevCommitted) {
        // Parent has not reflected our flushed value yet; avoid snapping back to stale text
        return
      }
      lastFlushedRef.current = null
    }
    setDraft(committedValue)
  }, [contextKey, committedValue, flush])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    const handlePageHide = () => flush()
    // Capture phase ensures pending text commits before App-level background sync triggers
    document.addEventListener('visibilitychange', handleVisibilityChange, true)
    window.addEventListener('pagehide', handlePageHide, true)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange, true)
      window.removeEventListener('pagehide', handlePageHide, true)
      flush()
    }
  }, [flush])

  const handleInput = useCallback(
    (nextValue: string, immediate = false) => {
      if (!canEdit || questionId === undefined) return
      const pending = pendingRef.current
      if (prevContextRef.current !== contextKey) {
        if (pending) flush()
        prevContextRef.current = contextKey
      }
      setDraft(nextValue)
      const flushed = lastFlushedRef.current
      const flushedForContext = Boolean(flushed && flushed.contextKey === contextKey)
      const baseline = flushedForContext ? flushed!.value : committedRef.current
      if (nextValue === baseline) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
          timerRef.current = null
        }
        pendingRef.current = null
        setDirty(false)
        return
      }
      lastFlushedRef.current = null
      pendingRef.current = { runId, questionId, isSettled, value: nextValue, extra }
      if (immediate) {
        flush()
        return
      }
      setDirty(true)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        flush()
      }, debounceMs)
    },
    [runId, questionId, isSettled, extra, canEdit, contextKey, debounceMs, flush],
  )

  const isContextChanged = prevContextRef.current !== contextKey
  return {
    draft: isContextChanged ? committedValue : draft,
    dirty: isContextChanged ? false : dirty,
    handleInput,
    flush,
  }
}
