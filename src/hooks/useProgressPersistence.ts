import { useCallback, useEffect, useRef, type MutableRef } from 'preact/hooks'
import type { SyncableProgress } from '../types'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress } from '../lib/merge'
import {
  acknowledgeProgressRevision,
  flushProgressMirrorSync,
  hasPendingProgressWrite,
  loadProgress,
  saveProgress,
  subscribeProgressChanges,
  type SaveProgressResult,
} from '../lib/storage'

interface CommitOptions {
  urgentSync?: boolean
  reason?: 'submit' | 'exit_practice'
}

interface PersistenceCallbacks {
  isCurrent: () => boolean
  getProgress: () => SyncableProgress
  adoptProgress: (progress: SyncableProgress) => void
  onReconciled: (progress: SyncableProgress) => void
  onError: (error: unknown) => void
  save?: (progress: SyncableProgress) => Promise<SaveProgressResult>
  acknowledge?: (revision: number) => void
}

export async function persistProgressSnapshot(
  snapshot: SyncableProgress,
  {
    isCurrent,
    getProgress,
    adoptProgress,
    onReconciled,
    onError,
    save = saveProgress,
    acknowledge = acknowledgeProgressRevision,
  }: PersistenceCallbacks,
): Promise<void> {
  try {
    while (isCurrent()) {
      const result = await save(snapshot)
      if (!isCurrent() || !result.mergedExternal || !result.data) return

      const merged = mergeProgress(getProgress(), result.data)
      adoptProgress(merged)
      if (canonicalProgressFingerprint(merged) === canonicalProgressFingerprint(result.data)) {
        acknowledge(result.revision)
        return
      }

      // Another edit arrived during the write. Keep it alongside the recovered records.
      snapshot = merged
      onReconciled(merged)
    }
  } catch (error) {
    if (isCurrent()) onError(error)
  }
}

interface Options {
  progressRef: MutableRef<SyncableProgress>
  hydratedRef: MutableRef<boolean>
  setProgress: (progress: SyncableProgress) => void
  onMerged: (progress: SyncableProgress) => void
  onReset: () => void
  onLocalMutation: (progress: SyncableProgress, options?: CommitOptions) => void
  onSaveError: (error: unknown) => void
}

export function useProgressPersistence({
  progressRef,
  hydratedRef,
  setProgress,
  onMerged,
  onReset,
  onLocalMutation,
  onSaveError,
}: Options) {
  const sequenceRef = useRef(0)
  const resetEpochRef = useRef(0)

  const adoptProgress = useCallback(
    (next: SyncableProgress) => {
      progressRef.current = next
      setProgress(next)
    },
    [progressRef, setProgress],
  )

  const adoptMergedProgress = useCallback(
    (next: SyncableProgress) => {
      adoptProgress(next)
      onMerged(next)
    },
    [adoptProgress, onMerged],
  )

  const persist = useCallback(
    (snapshot: SyncableProgress) => {
      const resetEpoch = resetEpochRef.current
      return persistProgressSnapshot(snapshot, {
        isCurrent: () => resetEpochRef.current === resetEpoch,
        getProgress: () => progressRef.current,
        adoptProgress: adoptMergedProgress,
        onReconciled: onLocalMutation,
        onError: onSaveError,
      })
    },
    [adoptMergedProgress, onLocalMutation, onSaveError, progressRef],
  )

  useEffect(() => {
    const unsubscribe = subscribeProgressChanges((kind) => {
      const sequence = ++sequenceRef.current
      if (kind === 'reset') {
        resetEpochRef.current += 1
        adoptProgress(createEmptyProgress())
        onReset()
        return
      }

      void loadProgress()
        .then((external) => {
          if (sequenceRef.current !== sequence) return
          const merged = mergeProgress(progressRef.current, external)
          adoptMergedProgress(merged)
          if (canonicalProgressFingerprint(merged) !== canonicalProgressFingerprint(external)) {
            void persist(merged)
            onLocalMutation(merged)
          }
        })
        .catch(onSaveError)
    })
    return () => {
      sequenceRef.current += 1
      unsubscribe()
    }
  }, [adoptMergedProgress, adoptProgress, onLocalMutation, onReset, onSaveError, persist, progressRef])

  useEffect(() => {
    const flushOnHide = () => {
      if (hydratedRef.current && hasPendingProgressWrite()) flushProgressMirrorSync(progressRef.current)
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushOnHide()
    }
    window.addEventListener('pagehide', flushOnHide)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('pagehide', flushOnHide)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [hydratedRef, progressRef])

  const commitProgress = useCallback(
    (updater: (previous: SyncableProgress) => SyncableProgress, options?: CommitOptions) => {
      const next = updater(progressRef.current)
      if (next === progressRef.current) return
      adoptProgress(next)
      void persist(next)
      onLocalMutation(next, options)
    },
    [adoptProgress, onLocalMutation, persist, progressRef],
  )

  return { commitProgress, sequenceRef }
}
