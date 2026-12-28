import { useCallback, useEffect, useRef, useState, type MutableRef } from 'preact/hooks'
import type { SyncableProgress } from '../types'
import { canonicalProgressFingerprint } from '../lib/merge/fingerprint'
import { mergeProgressWithTombstoneProtection } from '../lib/merge/tombstoneProtection'
import { createEmptyProgress } from '../lib/progressSanitize'
import {
  acknowledgeProgressRevision,
  flushProgressMirrorSync,
  getProgressResetGeneration,
  hasPendingProgressWrite,
  loadProgressWithRevision,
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
  onResult?: (res: { saved: boolean; idbSaved: boolean }) => void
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
    onResult,
  }: PersistenceCallbacks,
): Promise<boolean> {
  try {
    while (isCurrent()) {
      const result = await save(snapshot)
      if (!isCurrent()) return false
      const saved = result.idbSaved || result.localSaved
      if (!result.mergedExternal || !result.data) {
        onResult?.({ saved, idbSaved: result.idbSaved })
        return saved
      }

      const merged = mergeProgressWithTombstoneProtection(getProgress(), result.data)
      adoptProgress(merged)
      if (canonicalProgressFingerprint(merged) === canonicalProgressFingerprint(result.data)) {
        if (result.idbSaved) acknowledge(result.revision)
        onResult?.({ saved, idbSaved: result.idbSaved })
        return saved
      }

      // Another edit arrived during the write. Keep it alongside the recovered records.
      snapshot = merged
      onReconciled(merged)
    }
  } catch (error) {
    if (isCurrent()) onError(error)
  }
  onResult?.({ saved: false, idbSaved: false })
  return false
}

export type ProgressSaveState = 'saved' | 'saving' | 'error'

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
  const saveSequenceRef = useRef(0)
  const pendingSnapshotRef = useRef<SyncableProgress | null>(null)
  const mirrorFlushedRef = useRef(false)
  const [saveState, setSaveState] = useState<ProgressSaveState>('saved')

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
    async (snapshot: SyncableProgress) => {
      const resetEpoch = resetEpochRef.current
      const sequence = ++saveSequenceRef.current
      pendingSnapshotRef.current = snapshot
      mirrorFlushedRef.current = false
      setSaveState('saving')
      let idbSaved = false
      const saved = await persistProgressSnapshot(snapshot, {
        isCurrent: () => resetEpochRef.current === resetEpoch,
        getProgress: () => progressRef.current,
        adoptProgress: adoptMergedProgress,
        onReconciled: onLocalMutation,
        onError: onSaveError,
        onResult: (res) => {
          idbSaved = res.idbSaved
        },
      })
      if (resetEpochRef.current !== resetEpoch || saveSequenceRef.current !== sequence) return
      if (saved && idbSaved) {
        pendingSnapshotRef.current = null
        mirrorFlushedRef.current = false
      } else if (saved) {
        // Saved to localStorage mirror only: keep pending so foreground return retries IDB
        pendingSnapshotRef.current = snapshot
        mirrorFlushedRef.current = true
      }
      setSaveState(pendingSnapshotRef.current && !mirrorFlushedRef.current ? 'error' : 'saved')
    },
    [adoptMergedProgress, onLocalMutation, onSaveError, progressRef],
  )

  useEffect(() => {
    const unsubscribe = subscribeProgressChanges((kind) => {
      const sequence = ++sequenceRef.current
      if (kind === 'reset') {
        resetEpochRef.current += 1
        pendingSnapshotRef.current = null
        setSaveState('saved')
        adoptProgress(createEmptyProgress())
        onReset()
        return
      }

      const generation = getProgressResetGeneration()
      void loadProgressWithRevision()
        .then(({ progress: external, idbRevision }) => {
          if (sequenceRef.current !== sequence) return
          if (idbRevision !== null) acknowledgeProgressRevision(idbRevision)
          if (getProgressResetGeneration() !== generation) {
            resetEpochRef.current += 1
            pendingSnapshotRef.current = null
            setSaveState('saved')
            adoptProgress(external)
            onReset()
            return
          }
          const merged = mergeProgressWithTombstoneProtection(progressRef.current, external)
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
      if (!hydratedRef.current || (!pendingSnapshotRef.current && !hasPendingProgressWrite())) return
      if (flushProgressMirrorSync(progressRef.current)) {
        mirrorFlushedRef.current = true
        setSaveState('saved')
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushOnHide()
      else if (pendingSnapshotRef.current && !hasPendingProgressWrite()) void persist(progressRef.current)
    }
    window.addEventListener('pagehide', flushOnHide)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('pagehide', flushOnHide)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [hydratedRef, persist, progressRef])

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

  return { commitProgress, sequenceRef, saveState }
}
