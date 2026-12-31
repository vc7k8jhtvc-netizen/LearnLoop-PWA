import { describe, expect, it, vi } from 'vitest'
import { CloudSyncController } from '../features/cloudSync/controller'
import { GitHubSyncError, RemotePlaintextError, isRetryableSyncError, type SyncResult } from '../lib/githubSync'
import {
  clearProgressRecords,
  clearProgressRecordsUpTo,
  createEmptyProgress,
  mergeProgress,
  type ClearProgressOptions,
} from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS, buildSyncTargetBinding } from '../lib/storage'
import type { PendingCloudClear, SyncableProgress } from '../types'
import {
  AUTO_SYNC_EDIT_DEBOUNCE_MS,
  AUTO_SYNC_EDIT_MAX_WAIT_MS,
  AUTO_SYNC_FOREGROUND_COOLDOWN_MS,
  AUTO_SYNC_IMMEDIATE_DELAY_MS,
  AUTO_SYNC_MAX_BACKOFF_MS,
  AUTO_SYNC_MIN_BACKOFF_MS,
  AUTO_SYNC_MIN_PUSH_INTERVAL_MS,
  AutoSyncScheduler,
  type AutoSyncTrigger,
} from '../lib/autoSync'

describe('AutoSyncScheduler', () => {
  const useFakeClock = () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T09:00:00Z'))
  }

  it('retries a clean startup pull and honors a long server limit across submit and reconnect', () => {
    useFakeClock()
    const onTrigger = vi.fn()
    const scheduler = new AutoSyncScheduler({ isEnabled: () => true, isOnline: () => true, onTrigger })
    try {
      scheduler.onSyncStarted()
      scheduler.onSyncFailed()
      vi.advanceTimersByTime(AUTO_SYNC_MIN_BACKOFF_MS)
      expect(onTrigger).toHaveBeenCalledTimes(1)

      scheduler.onSyncStarted()
      const retryAfterMs = 2 * AUTO_SYNC_MAX_BACKOFF_MS
      scheduler.onSyncFailed({ retryAfterMs })
      scheduler.onLocalProgressChanged({ urgent: true, reason: 'submit' })
      scheduler.onOnline()
      vi.advanceTimersByTime(retryAfterMs - 1)
      expect(onTrigger).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(onTrigger).toHaveBeenCalledTimes(2)
    } finally {
      scheduler.dispose()
      vi.useRealTimers()
    }
  })

  it('triggers startup sync only when enabled and online', () => {
    useFakeClock()
    let enabled = false
    let online = true
    const triggers: AutoSyncTrigger[] = []

    const disabledSched = new AutoSyncScheduler({
      isEnabled: () => enabled,
      isOnline: () => online,
      onTrigger: (t) => triggers.push(t),
    })
    disabledSched.onStartup()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS + 100)
    expect(triggers).toEqual([])
    disabledSched.dispose()

    enabled = true
    online = false
    const offlineSched = new AutoSyncScheduler({
      isEnabled: () => enabled,
      isOnline: () => online,
      onTrigger: (t) => triggers.push(t),
    })
    offlineSched.onStartup()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS + 100)
    expect(triggers).toEqual([])
    offlineSched.dispose()

    online = true
    const activeSched = new AutoSyncScheduler({
      isEnabled: () => enabled,
      isOnline: () => online,
      onTrigger: (t) => triggers.push(t),
    })
    activeSched.onStartup()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS - 1)
    expect(triggers).toEqual([])
    vi.advanceTimersByTime(1)
    expect(triggers).toEqual(['startup'])
    activeSched.dispose()
    vi.useRealTimers()
  })

  it('coalesces rapid non-urgent edits into a single 6s debounced trigger', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onLocalProgressChanged()
    vi.advanceTimersByTime(3_000)
    scheduler.onLocalProgressChanged()
    vi.advanceTimersByTime(3_000)
    scheduler.onLocalProgressChanged()
    expect(triggers).toEqual([])
    expect(scheduler.isDirty()).toBe(true)

    vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS - 1)
    expect(triggers).toEqual([])

    vi.advanceTimersByTime(1)
    expect(triggers).toEqual(['edit_debounced'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('enforces minPushIntervalMs after a real push, but not after a read-only startup pull', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    // Read-only startup pull (pushed: false) should NOT delay first edit past 6s
    scheduler.onStartup()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: false, stillDirty: false, hasPendingResync: false })
    expect(triggers).toEqual(['startup'])

    scheduler.onLocalProgressChanged()
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS)
    expect(triggers).toEqual(['startup', 'edit_debounced'])

    // Real push completed at t = 6150ms
    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: true, stillDirty: false, hasPendingResync: false })

    // Next edit 1s later must wait until minPushIntervalMs (20s after lastPushAt)
    vi.advanceTimersByTime(1_000)
    scheduler.onLocalProgressChanged()
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS)
    expect(triggers).toEqual(['startup', 'edit_debounced'])

    vi.advanceTimersByTime(AUTO_SYNC_MIN_PUSH_INTERVAL_MS - 1_000 - AUTO_SYNC_EDIT_DEBOUNCE_MS - 1)
    expect(triggers).toEqual(['startup', 'edit_debounced'])
    vi.advanceTimersByTime(1)
    expect(triggers).toEqual(['startup', 'edit_debounced', 'edit_debounced'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('flushes continuous non-stop editing at editMaxWaitMs (30s)', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    // Edit every 4s continuously so debounce keeps sliding beyond 30s
    scheduler.onLocalProgressChanged()
    for (let elapsed = 4_000; elapsed < AUTO_SYNC_EDIT_MAX_WAIT_MS; elapsed += 4_000) {
      vi.advanceTimersByTime(4_000)
      scheduler.onLocalProgressChanged()
    }
    expect(triggers).toEqual([])

    // Advance remaining 2s to hit 30s maxWait
    vi.advanceTimersByTime(2_000)
    expect(triggers).toEqual(['edit_max_wait'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('bypasses debounce and minPushIntervalMs for urgent submit and dirty exit_practice', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    // Simulate recent push right before exit/submit
    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: true, stillDirty: false, hasPendingResync: false })

    // Exiting while clean does nothing
    scheduler.onExitPractice()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS + 100)
    expect(triggers).toEqual([])

    // Make an edit, then exit practice -> flushes in 150ms despite 20s minPushIntervalMs
    scheduler.onLocalProgressChanged()
    scheduler.onExitPractice()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['exit_practice'])

    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: true, stillDirty: false, hasPendingResync: false })

    // Urgent submit immediately after another push -> flushes in 150ms
    scheduler.onLocalProgressChanged({ urgent: true, reason: 'submit' })
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['exit_practice', 'submit'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('flushes synchronously on visibility hidden only when dirty', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onVisibilityHidden()
    expect(triggers).toEqual([])

    scheduler.onLocalProgressChanged()
    scheduler.onVisibilityHidden()
    // Synchronous dispatch without advancing timers
    expect(triggers).toEqual(['background_flush'])

    // Timers were cleared by background_flush
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_MAX_WAIT_MS + 1_000)
    expect(triggers).toEqual(['background_flush'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('respects foreground cooldown when clean, but triggers immediately when dirty', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: false, stillDirty: false, hasPendingResync: false })

    // Inside 45s cooldown while clean -> skipped
    vi.advanceTimersByTime(AUTO_SYNC_FOREGROUND_COOLDOWN_MS - 1_000)
    scheduler.onVisibilityVisible()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual([])

    // After cooldown expires -> pulls on foreground resume
    vi.advanceTimersByTime(1_000)
    scheduler.onVisibilityVisible()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['foreground_resume'])

    scheduler.onSyncStarted()
    scheduler.onSyncSucceeded({ pushed: false, stillDirty: false, hasPendingResync: false })

    // Dirty edit inside cooldown -> foreground resume flushes immediately
    vi.advanceTimersByTime(2_000)
    scheduler.onLocalProgressChanged()
    scheduler.onVisibilityVisible()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['foreground_resume', 'foreground_resume'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('defers offline edits and flushes immediately on online reconnect', () => {
    useFakeClock()
    let online = false
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => online,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onLocalProgressChanged()
    expect(scheduler.isDirty()).toBe(true)
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_MAX_WAIT_MS + 10_000)
    expect(triggers).toEqual([])

    online = true
    scheduler.onOnline()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['online_reconnect'])
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('applies exponential backoff on retryable errors, skips retries on fatal errors, and resets on config change', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onLocalProgressChanged()
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS)
    expect(triggers).toEqual(['edit_debounced'])

    // Failure 1 -> 15s backoff
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: true })
    vi.advanceTimersByTime(AUTO_SYNC_MIN_BACKOFF_MS - 1)
    expect(triggers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(triggers).toHaveLength(2)

    // Failure 2 -> 30s backoff
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: true })
    vi.advanceTimersByTime(AUTO_SYNC_MIN_BACKOFF_MS * 2 - 1)
    expect(triggers).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(triggers).toHaveLength(3)

    // Failure 3..6 -> capped at 300s
    for (let i = 0; i < 4; i++) {
      scheduler.onSyncStarted()
      scheduler.onSyncFailed({ retryable: true })
    }
    vi.advanceTimersByTime(AUTO_SYNC_MAX_BACKOFF_MS - 1)
    expect(triggers).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(triggers).toHaveLength(4)

    // Config changed resets backoff and reschedules dirty edit cleanly
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: true })
    scheduler.onConfigChanged()
    vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS)
    expect(triggers).toHaveLength(5)

    // Non-retryable failure (e.g. 401/passphrase) schedules NO background retry
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: false })
    vi.advanceTimersByTime(AUTO_SYNC_MAX_BACKOFF_MS * 2)
    expect(triggers).toHaveLength(5)

    scheduler.dispose()
    vi.useRealTimers()
  })

  it('skips backoff on background_flush/hidden network interruptions so foreground resume syncs immediately (P1-04)', () => {
    useFakeClock()
    const triggers: AutoSyncTrigger[] = []
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: (t) => triggers.push(t),
    })

    scheduler.onLocalProgressChanged()
    scheduler.onVisibilityHidden()
    expect(triggers).toEqual(['background_flush'])

    // Background flush aborted by OS/browser when page hides -> skipBackoff keeps dirty without setting backoffUntil
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: true, skipBackoff: true })
    expect(scheduler.isDirty()).toBe(true)

    // Returning to foreground immediately schedules foreground_resume without waiting 15s backoff
    scheduler.onVisibilityVisible()
    vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
    expect(triggers).toEqual(['background_flush', 'foreground_resume'])

    // Subsequent normal retryable failure starts from minErrorBackoffMs (consecutiveFailures was not incremented)
    scheduler.onSyncStarted()
    scheduler.onSyncFailed({ retryable: true })
    vi.advanceTimersByTime(AUTO_SYNC_MIN_BACKOFF_MS - 1)
    expect(triggers).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(triggers).toHaveLength(3)

    // onSyncCancelled clears inFlight and optionally clears dirty
    scheduler.onSyncStarted()
    scheduler.onSyncCancelled({ keepDirty: false })
    expect(scheduler.isDirty()).toBe(false)
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('does not classify unknown local errors as permanent non-retryable cloud sync errors (P1-02)', () => {
    useFakeClock()
    expect(isRetryableSyncError(new Error('无法将学习数据保存到本地浏览器存储'))).toBe(true)
    expect(isRetryableSyncError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(true)
    expect(isRetryableSyncError(new RemotePlaintextError())).toBe(false)
    expect(isRetryableSyncError(new GitHubSyncError('Bad credentials', { status: 401, retryable: false }))).toBe(false)
    expect(isRetryableSyncError(new Error('同步加密口令错误或远端密文已损坏，请核对加密口令'))).toBe(false)
    vi.useRealTimers()
  })
})

describe('CloudSyncController post-save concurrency guards (Issue #11 P1-3)', () => {
  function createDeferred<T>() {
    let resolve!: (val: T) => void
    let reject!: (err: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  function makeNoteProgress(id: number, text: string, updatedAt: number): SyncableProgress {
    return {
      ...createEmptyProgress(),
      updatedAt,
      questionNotes: {
        [String(id)]: { canonicalId: id, text, updatedAt },
      },
    }
  }

  it('keeps dirty and triggers follow-up push when a new local edit happens while saveProgress is awaiting (chainDepth 0 and 1)', async () => {
    let progress = makeNoteProgress(1, '初始笔记', 100)
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }

    const saveDeferred1 = createDeferred<void>()
    let syncCallCount = 0
    const uploadedPayloads: SyncableProgress[] = []

    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      syncWithGitHubFn: async (local): Promise<SyncResult> => {
        syncCallCount += 1
        uploadedPayloads.push(local)
        return {
          progress: local,
          pulled: false,
          pushed: true,
          syncedAt: 1000 + syncCallCount,
          summary: 'ok',
        }
      },
      saveProgressFn: async () => {
        if (syncCallCount === 1) {
          await saveDeferred1.promise
        }
      },
    })

    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    controller.attachScheduler(scheduler)

    const syncPromise = controller.runSync(true, false, 0)
    // Wait a microtask until saveProgressFn is pending
    await Promise.resolve()
    await Promise.resolve()

    // New local edit happens WHILE saveProgress is awaiting
    progress = makeNoteProgress(2, '落盘期间新增笔记', 200)
    controller.onLocalProgressMutated(progress)

    saveDeferred1.resolve()
    await syncPromise

    // chainDepth=0 chained a follow-up push that uploaded the new edit
    expect(syncCallCount).toBe(2)
    expect(uploadedPayloads[1].questionNotes['2']?.text).toBe('落盘期间新增笔记')
    expect(scheduler.isDirty()).toBe(false)
    expect(controller.getState().syncPending).toBe(false)

    // Verify chainDepth=1 also keeps dirty (scheduled retry instead of dropping) when edited during saveProgress
    const saveDeferred2 = createDeferred<void>()
    let secondPhaseCalls = 0
    const controllerDepth1 = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      syncWithGitHubFn: async (local): Promise<SyncResult> => {
        secondPhaseCalls += 1
        return { progress: local, pulled: false, pushed: true, syncedAt: 2000, summary: 'ok' }
      },
      saveProgressFn: async () => {
        await saveDeferred2.promise
      },
    })
    const scheduler2 = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    controllerDepth1.attachScheduler(scheduler2)

    const depth1Promise = controllerDepth1.runSync(true, false, 1)
    await Promise.resolve()
    await Promise.resolve()

    progress = makeNoteProgress(3, '第二链深编辑', 300)
    controllerDepth1.onLocalProgressMutated(progress)

    saveDeferred2.resolve()
    await depth1Promise

    expect(secondPhaseCalls).toBe(1)
    expect(scheduler2.isDirty()).toBe(true)
    expect(controllerDepth1.getState().syncPending).toBe(true)

    scheduler.dispose()
    scheduler2.dispose()
  })

  it('clears dirty without recording sync fingerprint or timestamp when progress resets during saveProgress', async () => {
    let progress = makeNoteProgress(1, '待重置笔记', 100)
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }
    const saveDeferred = createDeferred<void>()
    const persistLastSyncedAt = vi.fn(() => true)

    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      syncWithGitHubFn: async (local): Promise<SyncResult> => ({
        progress: local,
        pulled: false,
        pushed: true,
        syncedAt: 5000,
        summary: 'ok',
      }),
      saveProgressFn: async () => {
        await saveDeferred.promise
      },
    })

    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    controller.attachScheduler(scheduler)
    controller.onLocalProgressMutated(progress)

    const syncPromise = controller.runSync(true, false, 0)
    await Promise.resolve()
    await Promise.resolve()

    progress = createEmptyProgress()
    controller.onExternalProgressReset()

    saveDeferred.resolve()
    await syncPromise

    expect(scheduler.isDirty()).toBe(false)
    expect(controller.getState().syncPending).toBe(false)
    expect(controller.getLastSyncedFingerprint()).toBeNull()
    expect(persistLastSyncedAt).not.toHaveBeenCalled()

    // Also verify reject path during reset
    const saveRejectDeferred = createDeferred<void>()
    const controllerReject = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      syncWithGitHubFn: async (local): Promise<SyncResult> => ({
        progress: local,
        pulled: false,
        pushed: true,
        syncedAt: 6000,
        summary: 'ok',
      }),
      saveProgressFn: async () => {
        await saveRejectDeferred.promise
      },
    })
    controllerReject.attachScheduler(scheduler)
    const rejectPromise = controllerReject.runSync(true, false, 0)
    await Promise.resolve()
    await Promise.resolve()
    controllerReject.onExternalProgressReset()
    saveRejectDeferred.reject(new Error('本地进度已重置'))
    await rejectPromise

    expect(scheduler.isDirty()).toBe(false)
    expect(controllerReject.getState().syncPending).toBe(false)
    scheduler.dispose()
  })

  it('keeps dirty and reschedules for the new target when sync config changes during saveProgress', async () => {
    vi.useFakeTimers()
    try {
      let progress = makeNoteProgress(1, '切仓库笔记', 100)
      const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
      const settings = { ...DEFAULT_LOCAL_SETTINGS }
      const saveDeferred = createDeferred<void>()
      const persistLastSyncedAt = vi.fn(() => true)
      const triggers: AutoSyncTrigger[] = []

      const controller = new CloudSyncController({
        getProgress: () => progress,
        setProgress: (next) => {
          progress = next
        },
        getSettings: () => settings,
        getCredentials: () => creds,
        persistLastSyncedAt,
        reconcileActiveRouteAfterMerge: () => {},
        notify: () => {},
        isOfflineFn: () => false,
        isHiddenFn: () => false,
        clearRemoteCacheFn: () => {},
        syncWithGitHubFn: async (local): Promise<SyncResult> => ({
          progress: local,
          pulled: false,
          pushed: true,
          syncedAt: 7000,
          summary: 'ok',
        }),
        saveProgressFn: async () => {
          await saveDeferred.promise
        },
      })

      const scheduler = new AutoSyncScheduler({
        isEnabled: () => true,
        isOnline: () => true,
        onTrigger: (t) => triggers.push(t),
      })
      controller.attachScheduler(scheduler)

      const syncPromise = controller.runSync(true, false, 0)
      await Promise.resolve()
      await Promise.resolve()

      controller.onSyncConfigChanged(true)
      saveDeferred.resolve()
      await syncPromise

      expect(scheduler.isDirty()).toBe(true)
      expect(controller.getState().syncPending).toBe(true)
      expect(controller.getLastSyncedFingerprint()).toBeNull()
      expect(persistLastSyncedAt).not.toHaveBeenCalled()

      // Rescheduled within 6s debounce (not throttled to 20s since stale push did not record lastPushAt)
      vi.advanceTimersByTime(AUTO_SYNC_EDIT_DEBOUNCE_MS)
      expect(triggers).toEqual(['edit_debounced'])
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('honors a clear registered during an in-flight sync', async () => {
    let progress = makeNoteProgress(1, '待清笔记', 100)
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }
    const firstDeferred = createDeferred<SyncResult>()
    const seenClearOptions: Array<ClearProgressOptions | undefined> = []

    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      saveProgressFn: async () => undefined,
      syncWithGitHubFn: async (local, _settings, _creds, opts): Promise<SyncResult> => {
        seenClearOptions.push(opts?.clearOptions)
        if (seenClearOptions.length === 1) {
          return firstDeferred.promise
        }
        const cleared = opts?.clearOptions ? clearProgressRecords(local, opts.clearOptions, 5000).progress : local
        return {
          progress: cleared,
          pulled: false,
          pushed: true,
          syncedAt: 5000,
          summary: '已清除学习记录并加密同步至 GitHub 云端',
        }
      },
    })

    // Start background sync at depth=1 (to also verify queued clearOptions bypasses depth limit)
    const firstSync = controller.runSync(true, false, 1)
    await Promise.resolve()

    // Trigger clear sync while firstSync is in-flight
    await controller.registerPendingCloudClear({ includeNotes: true }, 5000)
    const queuedClear = controller.runSync(false)

    firstDeferred.resolve({
      progress,
      pulled: false,
      pushed: false,
      syncedAt: 4000,
      summary: 'ok',
    })
    await Promise.all([firstSync, queuedClear])

    expect(seenClearOptions).toEqual([undefined, { includeNotes: true }])
    expect(progress.questionNotes['1']?.text).toBe('')
  })

  it('keeps the original clear target when saved settings change before registration completes', async () => {
    let settings = { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'RepoA' }
    const persistence = createDeferred<void>()
    const seen: Array<[string, ClearProgressOptions | undefined]> = []
    let progress = createEmptyProgress()
    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => ({ githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }),
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      savePendingCloudClearFn: () => persistence.promise,
      saveProgressFn: async () => undefined,
      syncWithGitHubFn: async (local, currentSettings, _creds, opts) => {
        seen.push([currentSettings.githubRepo, opts?.clearOptions])
        return { progress: local, pulled: false, pushed: false, syncedAt: 6000, summary: 'ok' }
      },
    })

    const registration = controller.registerPendingCloudClear({ includeNotes: true }, 5000)
    settings = { ...settings, githubRepo: 'RepoB' }
    controller.onSyncConfigChanged(true)
    persistence.resolve(undefined)
    expect((await registration).target.repo).toBe('RepoA')
    await controller.runSync(false)
    expect(seen).toEqual([['RepoB', undefined]])

    settings = { ...settings, githubRepo: 'RepoA' }
    controller.onSyncConfigChanged(true)
    await controller.runSync(false)
    expect(seen[1]).toEqual(['RepoA', { includeNotes: true }])
  })

  it('persists the confirmed versions across reloads and keeps unseen remote work (P1)', async () => {
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }
    let persistedClear: PendingCloudClear | null = null
    let pendingClearUiState = false

    let remoteSnapshot: SyncableProgress = {
      schemaVersion: 1,
      updatedAt: 3000,
      activeRuns: {},
      settledRuns: {
        remote_only_run: {
          id: 'remote_only_run',
          subjectCode: 'fire_technical',
          title: '远端独有轮次',
          subtitle: '1题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [1],
          items: [
            {
              questionId: 1,
              canonicalId: 1,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 1000,
          settledAt: 2000,
          updatedAt: 2000,
        },
      },
      deletedRunIds: {},
      questionNotes: {
        '7': { canonicalId: 7, text: '远端独有笔记', updatedAt: 2500 },
      },
      starredQuestions: {
        '7': { canonicalId: 7, starred: true, updatedAt: 2500 },
      },
    }

    let offline = true
    let localProgress = createEmptyProgress()
    localProgress.questionNotes['8'] = { canonicalId: 8, text: '已确认', updatedAt: 2400 }
    remoteSnapshot.questionNotes['8'] = { ...localProgress.questionNotes['8'] }

    const firstController = new CloudSyncController({
      getProgress: () => localProgress,
      setProgress: (next) => {
        localProgress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => offline,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => persistedClear,
      savePendingCloudClearFn: async (intent) => {
        persistedClear = intent
      },
      clearPendingCloudClearFn: async () => {
        persistedClear = null
      },
      onPendingClearChange: (active) => {
        pendingClearUiState = active
      },
    })

    await firstController.registerPendingCloudClear({ includeNotes: true, includeStarred: true }, 5000)
    expect(persistedClear).not.toBeNull()
    expect(pendingClearUiState).toBe(true)

    // Simulate closing app while offline and opening fresh session back online
    offline = false
    let rehydratedProgress = createEmptyProgress()
    const reloadedController = new CloudSyncController({
      getProgress: () => rehydratedProgress,
      setProgress: (next) => {
        rehydratedProgress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => offline,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => persistedClear,
      savePendingCloudClearFn: async (intent) => {
        persistedClear = intent
      },
      clearPendingCloudClearFn: async () => {
        persistedClear = null
      },
      onPendingClearChange: (active) => {
        pendingClearUiState = active
      },
      saveProgressFn: async () => undefined,
      syncWithGitHubFn: async (local, _s, _c, opts): Promise<SyncResult> => {
        if (opts?.clearOptions) {
          expect(opts.clearVersions).toEqual({ 'note:8': 2400 })
          const clearedRemote = clearProgressRecordsUpTo(
            remoteSnapshot,
            opts.clearOptions,
            opts.clearRequestedAt ?? 5000,
            opts,
          ).progress
          const clearedLocal = clearProgressRecordsUpTo(
            local,
            opts.clearOptions,
            opts.clearRequestedAt ?? 5000,
            opts,
          ).progress
          remoteSnapshot = mergeProgress(clearedLocal, clearedRemote)
        } else {
          remoteSnapshot = mergeProgress(local, remoteSnapshot)
        }
        return {
          progress: remoteSnapshot,
          pulled: false,
          pushed: true,
          syncedAt: 6000,
          summary: '已清除学习记录并加密同步至 GitHub 云端',
        }
      },
    })
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    reloadedController.attachScheduler(scheduler)
    reloadedController.hydratePendingCloudClear(persistedClear)
    expect(scheduler.isDirty()).toBe(true)

    // Normal automatic sync (without explicit clearOptions) must honor persisted PendingCloudClear
    await reloadedController.runSync(true)

    expect(persistedClear).toBeNull()
    expect(pendingClearUiState).toBe(false)
    for (const saved of [rehydratedProgress, remoteSnapshot]) {
      expect(saved.settledRuns.remote_only_run).toBeDefined()
      expect(saved.questionNotes['7']?.text).toBe('远端独有笔记')
      expect(saved.questionNotes['8']?.text).toBe('')
      expect(saved.starredQuestions?.['7']?.starred).toBe(true)
    }
    scheduler.dispose()
  })

  it('retains pending cloud clear when remote sync or local save fails, and clears only once both succeed', async () => {
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }
    let progress = createEmptyProgress()
    let persistedClear: PendingCloudClear | null = {
      target: buildSyncTargetBinding(settings)!,
      includeNotes: true,
      includeStarred: false,
      requestedAt: 5000,
    }
    let failRemote = true
    let failSave = false
    const seenClearOpts: Array<ClearProgressOptions | undefined> = []

    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => persistedClear,
      savePendingCloudClearFn: async (intent) => {
        persistedClear = intent
      },
      clearPendingCloudClearFn: async () => {
        persistedClear = null
      },
      saveProgressFn: async () => {
        if (failSave) throw new Error('QuotaExceededError')
      },
      syncWithGitHubFn: async (local, _s, _c, opts): Promise<SyncResult> => {
        seenClearOpts.push(opts?.clearOptions)
        if (failRemote) {
          throw new GitHubSyncError('服务器暂时不可用', { status: 500, retryable: true })
        }
        return {
          progress: local,
          pulled: false,
          pushed: true,
          syncedAt: 7000,
          summary: 'ok',
        }
      },
    })
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    controller.attachScheduler(scheduler)
    controller.hydratePendingCloudClear(persistedClear)

    // 1. Remote sync fails -> pending clear retained and scheduler stays dirty
    await controller.runSync(true)
    expect(persistedClear).not.toBeNull()
    expect(scheduler.isDirty()).toBe(true)
    expect(controller.getState().syncPending).toBe(true)

    // 2. Remote sync succeeds, but local save fails -> pending clear STILL retained
    failRemote = false
    failSave = true
    await controller.runSync(true)
    expect(persistedClear).not.toBeNull()
    expect(scheduler.isDirty()).toBe(true)

    // 3. Both succeed -> pending clear removed
    failSave = false
    await controller.runSync(true)
    expect(persistedClear).toBeNull()
    expect(seenClearOpts).toEqual([{ includeNotes: true }, { includeNotes: true }, { includeNotes: true }])
    scheduler.dispose()
  })

  it('binds pending cloud clear to exact target and avoids wiping a different repo while retrying on original target', async () => {
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const targetA = { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'RepoA' }
    const targetB = { ...DEFAULT_LOCAL_SETTINGS, githubRepo: 'RepoB' }
    let currentSettings = targetA
    let progress = createEmptyProgress()
    let persistedClear: PendingCloudClear | null = {
      target: buildSyncTargetBinding(targetA)!,
      includeNotes: true,
      includeStarred: true,
      requestedAt: 5000,
    }
    const calls: Array<{ repo: string; clearOptions?: ClearProgressOptions }> = []

    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: (next) => {
        progress = next
      },
      getSettings: () => currentSettings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: () => {},
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => persistedClear,
      savePendingCloudClearFn: async (intent) => {
        persistedClear = intent
      },
      clearPendingCloudClearFn: async () => {
        persistedClear = null
      },
      saveProgressFn: async () => undefined,
      syncWithGitHubFn: async (local, s, _c, opts): Promise<SyncResult> => {
        calls.push({ repo: s.githubRepo, clearOptions: opts?.clearOptions })
        return {
          progress: local,
          pulled: false,
          pushed: Boolean(opts?.clearOptions),
          syncedAt: 8000,
          summary: 'ok',
        }
      },
    })
    controller.hydratePendingCloudClear(persistedClear)

    // Switch to RepoB -> must NOT apply RepoA's clear intent
    currentSettings = targetB
    controller.onSyncConfigChanged(true)
    expect(controller.hasActivePendingCloudClear()).toBe(false)
    await controller.runSync(true)
    expect(calls[0]).toEqual({ repo: 'RepoB', clearOptions: undefined })
    expect(persistedClear).not.toBeNull()

    // Switch back to RepoA -> must apply RepoA's pending clear intent and clear it
    currentSettings = targetA
    controller.onSyncConfigChanged(true)
    expect(controller.hasActivePendingCloudClear()).toBe(true)
    await controller.runSync(true)
    expect(calls[1]).toEqual({ repo: 'RepoA', clearOptions: { includeNotes: true, includeStarred: true } })
    expect(persistedClear).toBeNull()
  })

  it('preserves post-clear offline local work while clearing older remote records, and enables auto-flush even when autoSyncOnSubmit is off', async () => {
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS, autoSyncOnSubmit: false }
    let localProgress = makeNoteProgress(99, '清除后离线新建笔记', 8000)
    const remoteProgress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 3000,
      questionNotes: {
        '7': { canonicalId: 7, text: '远端旧笔记', updatedAt: 2000 },
      },
    }
    let persistedClear: PendingCloudClear | null = {
      target: buildSyncTargetBinding(settings)!,
      includeNotes: true,
      includeStarred: false,
      requestedAt: 5000,
    }

    vi.useFakeTimers()
    try {
      const triggered: AutoSyncTrigger[] = []
      const controller = new CloudSyncController({
        getProgress: () => localProgress,
        setProgress: (next) => {
          localProgress = next
        },
        getSettings: () => settings,
        getCredentials: () => creds,
        persistLastSyncedAt: () => true,
        reconcileActiveRouteAfterMerge: () => {},
        notify: () => {},
        isOfflineFn: () => false,
        isHiddenFn: () => false,
        loadPendingCloudClearFn: async () => persistedClear,
        savePendingCloudClearFn: async (intent) => {
          persistedClear = intent
        },
        clearPendingCloudClearFn: async () => {
          persistedClear = null
        },
        saveProgressFn: async () => undefined,
        syncWithGitHubFn: async (local, _s, _c, opts): Promise<SyncResult> => {
          const clearedRemote = clearProgressRecords(
            remoteProgress,
            opts!.clearOptions!,
            opts!.clearRequestedAt!,
          ).progress
          const clearedLocal = clearProgressRecordsUpTo(local, opts!.clearOptions!, opts!.clearRequestedAt!).progress
          return {
            progress: mergeProgress(clearedLocal, clearedRemote),
            pulled: false,
            pushed: true,
            syncedAt: 9000,
            summary: 'ok',
          }
        },
      })

      const scheduler = new AutoSyncScheduler({
        isEnabled: () => settings.autoSyncOnSubmit || controller.hasActivePendingCloudClear(),
        isOnline: () => true,
        onTrigger: (t) => {
          triggered.push(t)
          void controller.runSync(true, false, 0, t)
        },
      })
      controller.attachScheduler(scheduler)
      controller.hydratePendingCloudClear(persistedClear)

      scheduler.onOnline()
      vi.advanceTimersByTime(AUTO_SYNC_IMMEDIATE_DELAY_MS)
      expect(triggered).toEqual(['online_reconnect'])
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(localProgress.questionNotes['7']?.text).toBe('')
      expect(localProgress.questionNotes['99']?.text).toBe('清除后离线新建笔记')
      expect(persistedClear).toBeNull()
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the pending clear active and surfaces an error when marker deletion fails', async () => {
    const creds = { githubToken: 'github_pat_test', syncPassphrase: 'SyncTest#2026!' }
    const settings = { ...DEFAULT_LOCAL_SETTINGS }
    const progress = createEmptyProgress()
    const pending: PendingCloudClear = {
      target: buildSyncTargetBinding(settings)!,
      includeNotes: true,
      includeStarred: false,
      requestedAt: 5000,
    }
    const notifications: Array<{ msg: string; tone?: string }> = []
    const controller = new CloudSyncController({
      getProgress: () => progress,
      setProgress: () => {},
      getSettings: () => settings,
      getCredentials: () => creds,
      persistLastSyncedAt: () => true,
      reconcileActiveRouteAfterMerge: () => {},
      notify: (msg, tone) => notifications.push({ msg, tone }),
      isOfflineFn: () => false,
      isHiddenFn: () => false,
      loadPendingCloudClearFn: async () => pending,
      savePendingCloudClearFn: async () => {},
      clearPendingCloudClearFn: async () => {
        throw new Error('localStorage blocked')
      },
      saveProgressFn: async () => undefined,
      syncWithGitHubFn: async (local): Promise<SyncResult> => ({
        progress: local,
        pulled: false,
        pushed: true,
        syncedAt: 7000,
        summary: 'ok',
      }),
    })
    const scheduler = new AutoSyncScheduler({
      isEnabled: () => true,
      isOnline: () => true,
      onTrigger: () => {},
    })
    controller.attachScheduler(scheduler)
    controller.hydratePendingCloudClear(pending)

    await controller.runSync(true)
    expect(controller.hasActivePendingCloudClear()).toBe(true)
    expect(scheduler.isDirty()).toBe(true)
    expect(controller.getState().syncPending).toBe(true)
    expect(notifications.some((entry) => entry.tone === 'error' && entry.msg.includes('待清除标记未能安全删除'))).toBe(
      true,
    )
    scheduler.dispose()
  })
})
