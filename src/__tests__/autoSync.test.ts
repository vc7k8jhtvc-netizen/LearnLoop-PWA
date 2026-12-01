import { describe, expect, it, vi } from 'vitest'
import { GitHubSyncError, RemotePlaintextError, isRetryableSyncError } from '../lib/githubSync'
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
    expect(isRetryableSyncError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(
      true,
    )
    expect(isRetryableSyncError(new RemotePlaintextError())).toBe(false)
    expect(isRetryableSyncError(new GitHubSyncError('Bad credentials', { status: 401, retryable: false }))).toBe(
      false,
    )
    expect(isRetryableSyncError(new Error('同步加密口令错误或远端密文已损坏，请核对加密口令'))).toBe(
      false,
    )
    vi.useRealTimers()
  })
})
