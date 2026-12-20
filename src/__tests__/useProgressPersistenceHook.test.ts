import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import type { ProgressChangeKind, SaveProgressResult } from '../lib/storage'
import type { SyncableProgress } from '../types'

const storageMocks = vi.hoisted(() => ({
  saveProgress: vi.fn<(progress: SyncableProgress) => Promise<SaveProgressResult>>(),
  acknowledgeProgressRevision: vi.fn<(revision: number) => void>(),
  flushProgressMirrorSync: vi.fn<(progress: SyncableProgress) => boolean>(),
  getProgressResetGeneration: vi.fn<() => string | undefined>(),
  hasPendingProgressWrite: vi.fn<() => boolean>(),
  loadProgressWithRevision: vi.fn<() => Promise<{ progress: SyncableProgress; idbRevision: number | null }>>(),
  subscribeProgressChanges: vi.fn<(cb: (kind: ProgressChangeKind) => void) => () => void>(),
}))

vi.mock('../lib/storage', () => ({
  acknowledgeProgressRevision: storageMocks.acknowledgeProgressRevision,
  flushProgressMirrorSync: storageMocks.flushProgressMirrorSync,
  getProgressResetGeneration: storageMocks.getProgressResetGeneration,
  hasPendingProgressWrite: storageMocks.hasPendingProgressWrite,
  loadProgressWithRevision: storageMocks.loadProgressWithRevision,
  saveProgress: storageMocks.saveProgress,
  subscribeProgressChanges: storageMocks.subscribeProgressChanges,
}))

import { useProgressPersistence } from '../hooks/useProgressPersistence'
import { type MiniDomHandle, MiniEvent, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'

function withNote(progress: SyncableProgress, id: number, text = `note-${id}`, updatedAt = id * 100): SyncableProgress {
  return {
    ...progress,
    updatedAt: Math.max(progress.updatedAt, updatedAt),
    questionNotes: {
      ...progress.questionNotes,
      [String(id)]: { canonicalId: id, text, updatedAt },
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useProgressPersistence hook', () => {
  let dom: MiniDomHandle
  let externalChangeHandler: ((kind: ProgressChangeKind) => void) | null
  let unsubscribeSpy: ReturnType<typeof vi.fn<() => void>>
  let resetGen: string | undefined

  beforeEach(() => {
    dom = installMiniDom()
    externalChangeHandler = null
    unsubscribeSpy = vi.fn()
    resetGen = 'gen-1'

    storageMocks.saveProgress.mockReset()
    storageMocks.acknowledgeProgressRevision.mockReset()
    storageMocks.flushProgressMirrorSync.mockReset()
    storageMocks.getProgressResetGeneration.mockReset().mockImplementation(() => resetGen)
    storageMocks.hasPendingProgressWrite.mockReset().mockReturnValue(false)
    storageMocks.loadProgressWithRevision.mockReset()
    storageMocks.subscribeProgressChanges.mockReset().mockImplementation((cb) => {
      externalChangeHandler = cb
      return unsubscribeSpy
    })
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
  })

  function mountPersistence(initial = createEmptyProgress()) {
    const progressRef = { current: initial }
    const hydratedRef = { current: true }
    const setProgress = vi.fn((next: SyncableProgress) => {
      progressRef.current = next
    })
    const onMerged = vi.fn()
    const onReset = vi.fn()
    const onLocalMutation = vi.fn()
    const onSaveError = vi.fn()

    const hook = renderHook(
      (props) => useProgressPersistence(props),
      {
        progressRef,
        hydratedRef,
        setProgress,
        onMerged,
        onReset,
        onLocalMutation,
        onSaveError,
      },
      dom,
    )

    return {
      ...hook,
      progressRef,
      hydratedRef,
      setProgress,
      onMerged,
      onReset,
      onLocalMutation,
      onSaveError,
    }
  }

  it('commits local mutations, skips no-op updates, and recovers from failed saves via hide/visible retry', async () => {
    const firstSave = deferred<SaveProgressResult>()
    storageMocks.saveProgress.mockReturnValueOnce(firstSave.promise)

    const ctx = mountPersistence()
    expect(ctx.result.current.saveState).toBe('saved')

    // No-op updater returns same reference and performs zero I/O
    ctx.result.current.commitProgress((prev) => prev)
    expect(storageMocks.saveProgress).not.toHaveBeenCalled()
    expect(ctx.onLocalMutation).not.toHaveBeenCalled()

    // Failed save moves saveState to error and retains pendingSnapshotRef
    ctx.result.current.commitProgress((prev) => withNote(prev, 1), { urgentSync: true, reason: 'submit' })
    expect(ctx.result.current.saveState).toBe('saving')
    expect(ctx.onLocalMutation).toHaveBeenCalledTimes(1)
    expect(ctx.onLocalMutation).toHaveBeenLastCalledWith(ctx.progressRef.current, {
      urgentSync: true,
      reason: 'submit',
    })

    firstSave.resolve({ revision: 1, idbSaved: false, localSaved: false })
    await flushMicrotasks()
    expect(ctx.result.current.saveState).toBe('error')

    // Hiding tab flushes mirror synchronously and recovers saveState to saved
    storageMocks.flushProgressMirrorSync.mockReturnValueOnce(true)
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(storageMocks.flushProgressMirrorSync).toHaveBeenCalledWith(ctx.progressRef.current)
    expect(ctx.result.current.saveState).toBe('saved')

    // Returning visible retries pending snapshot persist when no write is already pending
    const retrySave = deferred<SaveProgressResult>()
    storageMocks.saveProgress.mockReturnValueOnce(retrySave.promise)
    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(ctx.result.current.saveState).toBe('saving')

    retrySave.resolve({ revision: 2, idbSaved: true, localSaved: true })
    await flushMicrotasks()
    expect(ctx.result.current.saveState).toBe('saved')

    // pagehide flushes only when hydrated and pending write exists
    storageMocks.hasPendingProgressWrite.mockReturnValue(true)
    storageMocks.flushProgressMirrorSync.mockReturnValue(true)
    ctx.hydratedRef.current = false
    dom.document.windowTarget.dispatchEvent(new MiniEvent('pagehide'))
    expect(storageMocks.flushProgressMirrorSync).toHaveBeenCalledTimes(1)

    ctx.hydratedRef.current = true
    dom.document.windowTarget.dispatchEvent(new MiniEvent('pagehide'))
    expect(storageMocks.flushProgressMirrorSync).toHaveBeenCalledTimes(2)

    ctx.unmount()
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1)
  })

  it('handles external reset, stale in-flight save invalidation, and cross-tab updates', async () => {
    const inFlightSave = deferred<SaveProgressResult>()
    storageMocks.saveProgress.mockReturnValueOnce(inFlightSave.promise)

    const ctx = mountPersistence(withNote(createEmptyProgress(), 1))
    ctx.result.current.commitProgress((prev) => withNote(prev, 2))
    expect(ctx.result.current.saveState).toBe('saving')

    // External reset bumps resetEpochRef so late save completion is ignored
    externalChangeHandler?.('reset')
    expect(ctx.progressRef.current).toEqual(createEmptyProgress())
    expect(ctx.onReset).toHaveBeenCalledTimes(1)
    expect(ctx.result.current.saveState).toBe('saved')

    inFlightSave.resolve({ revision: 1, idbSaved: false, localSaved: false })
    await flushMicrotasks()
    expect(ctx.result.current.saveState).toBe('saved')

    // External update when local holds un-persisted edits merges and persists merged snapshot
    ctx.progressRef.current = withNote(createEmptyProgress(), 3)
    const remoteUpdate = withNote(createEmptyProgress(), 4)
    const load1 = deferred<{ progress: SyncableProgress; idbRevision: number | null }>()
    const load2 = deferred<{ progress: SyncableProgress; idbRevision: number | null }>()
    storageMocks.loadProgressWithRevision.mockReturnValueOnce(load1.promise).mockReturnValueOnce(load2.promise)
    storageMocks.saveProgress.mockResolvedValueOnce({ revision: 10, idbSaved: true, localSaved: true })

    // Trigger two updates rapidly; the first must be discarded as stale
    externalChangeHandler?.('update')
    externalChangeHandler?.('update')

    load1.resolve({ progress: withNote(createEmptyProgress(), 99), idbRevision: 8 })
    await flushMicrotasks()
    expect(storageMocks.acknowledgeProgressRevision).not.toHaveBeenCalled()

    load2.resolve({ progress: remoteUpdate, idbRevision: 9 })
    await flushMicrotasks()
    expect(storageMocks.acknowledgeProgressRevision).toHaveBeenCalledWith(9)
    expect(ctx.onMerged).toHaveBeenCalledTimes(1)
    expect(Object.keys(ctx.progressRef.current.questionNotes)).toEqual(['3', '4'])
    expect(storageMocks.saveProgress).toHaveBeenLastCalledWith(ctx.progressRef.current)
    expect(ctx.onLocalMutation).toHaveBeenLastCalledWith(ctx.progressRef.current)

    // External update across reset generation change triggers onReset and adopts external directly
    const loadGenChange = deferred<{ progress: SyncableProgress; idbRevision: number | null }>()
    storageMocks.loadProgressWithRevision.mockReturnValueOnce(loadGenChange.promise)
    externalChangeHandler?.('update')
    resetGen = 'gen-2'
    const postResetExternal = withNote(createEmptyProgress(), 5)
    loadGenChange.resolve({ progress: postResetExternal, idbRevision: null })
    await flushMicrotasks()
    expect(ctx.onReset).toHaveBeenCalledTimes(2)
    expect(ctx.progressRef.current).toEqual(postResetExternal)

    // Rejected external load routes error to onSaveError
    const loadErr = new Error('IDB read failed')
    storageMocks.loadProgressWithRevision.mockRejectedValueOnce(loadErr)
    externalChangeHandler?.('update')
    await flushMicrotasks()
    expect(ctx.onSaveError).toHaveBeenCalledWith(loadErr)

    ctx.unmount()
  })

  it('retains pending snapshot when only localStorage succeeds and retries IDB on foreground return (L5)', async () => {
    const firstSave = deferred<SaveProgressResult>()
    storageMocks.saveProgress.mockReturnValueOnce(firstSave.promise)

    const ctx = mountPersistence()
    ctx.result.current.commitProgress((prev) => withNote(prev, 7))
    firstSave.resolve({ revision: 1, idbSaved: false, localSaved: true })
    await flushMicrotasks()

    expect(ctx.result.current.saveState).toBe('saved')

    const retrySave = deferred<SaveProgressResult>()
    storageMocks.saveProgress.mockReturnValueOnce(retrySave.promise)
    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(storageMocks.saveProgress).toHaveBeenCalledTimes(2)

    retrySave.resolve({ revision: 2, idbSaved: true, localSaved: true })
    await flushMicrotasks()
    expect(ctx.result.current.saveState).toBe('saved')

    ctx.unmount()
  })
})
