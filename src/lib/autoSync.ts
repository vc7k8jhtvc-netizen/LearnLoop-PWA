import type { SyncVisualState } from '../types'

export const AUTO_SYNC_EDIT_DEBOUNCE_MS = 6_000
export const AUTO_SYNC_MIN_PUSH_INTERVAL_MS = 20_000
export const AUTO_SYNC_EDIT_MAX_WAIT_MS = 30_000
export const AUTO_SYNC_IMMEDIATE_DELAY_MS = 150
export const AUTO_SYNC_FOREGROUND_COOLDOWN_MS = 45_000
export const AUTO_SYNC_MIN_BACKOFF_MS = 15_000
export const AUTO_SYNC_MAX_BACKOFF_MS = 300_000

export type AutoSyncTrigger =
  | 'startup'
  | 'edit_debounced'
  | 'edit_max_wait'
  | 'submit'
  | 'exit_practice'
  | 'background_flush'
  | 'foreground_resume'
  | 'online_reconnect'

export interface AutoSyncSchedulerOptions {
  isEnabled: () => boolean
  isOnline: () => boolean
  onTrigger: (trigger: AutoSyncTrigger) => void
  editDebounceMs?: number
  minPushIntervalMs?: number
  editMaxWaitMs?: number
  immediateDelayMs?: number
  foregroundCooldownMs?: number
  minErrorBackoffMs?: number
  maxErrorBackoffMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => number
  clearTimer?: (id: number) => void
}

const defaultSetTimer = (fn: () => void, ms: number): number => globalThis.setTimeout(fn, ms) as unknown as number

const defaultClearTimer = (id: number): void => {
  globalThis.clearTimeout(id)
}

/**
 * Framework-agnostic coordinator that schedules debounced background syncs for
 * unfinished edits while preventing GitHub API secondary rate-limit bursts.
 */
export class AutoSyncScheduler {
  private readonly isEnabled: () => boolean
  private readonly isOnline: () => boolean
  private readonly onTrigger: (trigger: AutoSyncTrigger) => void
  private readonly editDebounceMs: number
  private readonly minPushIntervalMs: number
  private readonly editMaxWaitMs: number
  private readonly immediateDelayMs: number
  private readonly foregroundCooldownMs: number
  private readonly minErrorBackoffMs: number
  private readonly maxErrorBackoffMs: number
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => number
  private readonly clearTimer: (id: number) => void

  private dirty = false
  private inFlight = false
  private permanentError = false
  private firstDirtyAt: number | null = null
  private lastSuccessAt = 0
  private lastPushAt = 0
  private consecutiveFailures = 0
  private backoffUntil = 0
  private serverRetryUntil = 0
  private retryPending = false
  private debounceTimer: number | null = null
  private maxWaitTimer: number | null = null
  private immediateTimer: number | null = null
  private backoffRetryTimer: number | null = null
  private disposed = false

  constructor(options: AutoSyncSchedulerOptions) {
    this.isEnabled = options.isEnabled
    this.isOnline = options.isOnline
    this.onTrigger = options.onTrigger
    this.editDebounceMs = options.editDebounceMs ?? AUTO_SYNC_EDIT_DEBOUNCE_MS
    this.minPushIntervalMs = options.minPushIntervalMs ?? AUTO_SYNC_MIN_PUSH_INTERVAL_MS
    this.editMaxWaitMs = options.editMaxWaitMs ?? AUTO_SYNC_EDIT_MAX_WAIT_MS
    this.immediateDelayMs = options.immediateDelayMs ?? AUTO_SYNC_IMMEDIATE_DELAY_MS
    this.foregroundCooldownMs = options.foregroundCooldownMs ?? AUTO_SYNC_FOREGROUND_COOLDOWN_MS
    this.minErrorBackoffMs = options.minErrorBackoffMs ?? AUTO_SYNC_MIN_BACKOFF_MS
    this.maxErrorBackoffMs = options.maxErrorBackoffMs ?? AUTO_SYNC_MAX_BACKOFF_MS
    this.now = options.now ?? (() => Date.now())
    this.setTimer = options.setTimer ?? defaultSetTimer
    this.clearTimer = options.clearTimer ?? defaultClearTimer
  }

  private clearTimerField(field: 'debounceTimer' | 'maxWaitTimer' | 'immediateTimer' | 'backoffRetryTimer'): void {
    const id = this[field]
    if (id !== null) {
      this.clearTimer(id)
      this[field] = null
    }
  }

  private clearAllTimers(): void {
    this.clearTimerField('debounceTimer')
    this.clearTimerField('maxWaitTimer')
    this.clearTimerField('immediateTimer')
    this.clearTimerField('backoffRetryTimer')
  }

  private fireTrigger(trigger: AutoSyncTrigger): void {
    if (this.disposed || this.permanentError) return
    if (!this.isEnabled() || !this.isOnline()) return
    if (this.getServerRetryDelay() > 0) {
      this.ensureBackoffRetryTimer(this.now())
      return
    }
    this.clearAllTimers()
    this.onTrigger(trigger)
  }

  private scheduleImmediate(trigger: AutoSyncTrigger): void {
    this.clearTimerField('immediateTimer')
    this.immediateTimer = this.setTimer(() => {
      this.immediateTimer = null
      this.fireTrigger(trigger)
    }, this.immediateDelayMs)
  }

  private ensureBackoffRetryTimer(t: number): void {
    if (
      this.backoffRetryTimer !== null ||
      this.permanentError ||
      (!this.dirty && !this.retryPending) ||
      !this.isEnabled() ||
      !this.isOnline()
    ) {
      return
    }
    const delay = Math.min(2_147_483_647, Math.max(0, this.backoffUntil - t, this.serverRetryUntil - t))
    this.backoffRetryTimer = this.setTimer(() => {
      this.backoffRetryTimer = null
      this.fireTrigger('edit_debounced')
    }, delay)
  }

  private scheduleNonUrgentEdit(t: number): void {
    if (this.permanentError) return
    this.clearTimerField('debounceTimer')
    this.clearTimerField('backoffRetryTimer')

    const earliestPushAt = this.lastPushAt > 0 ? this.lastPushAt + this.minPushIntervalMs : 0
    const debounceTarget = Math.max(t + this.editDebounceMs, earliestPushAt, this.backoffUntil)

    this.debounceTimer = this.setTimer(
      () => {
        this.debounceTimer = null
        this.fireTrigger('edit_debounced')
      },
      Math.max(0, debounceTarget - t),
    )

    if (this.maxWaitTimer === null) {
      const origin = this.firstDirtyAt ?? t
      const maxWaitTarget = Math.max(origin + this.editMaxWaitMs, earliestPushAt, this.backoffUntil)
      this.maxWaitTimer = this.setTimer(
        () => {
          this.maxWaitTimer = null
          this.fireTrigger('edit_max_wait')
        },
        Math.max(0, maxWaitTarget - t),
      )
    }
  }

  onStartup(): void {
    if (this.disposed || this.permanentError || !this.isEnabled() || !this.isOnline()) return
    if (this.now() < this.backoffUntil) {
      this.ensureBackoffRetryTimer(this.now())
      return
    }
    this.clearAllTimers()
    this.scheduleImmediate('startup')
  }

  onLocalProgressChanged(opts?: { urgent?: boolean; reason?: 'submit' | 'exit_practice' }): void {
    if (this.disposed) return
    const t = this.now()
    this.dirty = true
    if (this.firstDirtyAt === null) {
      this.firstDirtyAt = t
    }

    if (this.permanentError || !this.isEnabled() || !this.isOnline()) {
      this.clearAllTimers()
      return
    }

    if (opts?.urgent) {
      const reason = opts.reason ?? 'submit'
      if (t < this.backoffUntil && reason !== 'submit') {
        this.ensureBackoffRetryTimer(t)
        return
      }
      this.clearAllTimers()
      this.scheduleImmediate(reason)
      return
    }

    this.scheduleNonUrgentEdit(t)
  }

  onExitPractice(): void {
    if (this.disposed || this.permanentError || !this.dirty || !this.isEnabled() || !this.isOnline()) {
      return
    }
    const t = this.now()
    if (t < this.backoffUntil) {
      this.ensureBackoffRetryTimer(t)
      return
    }
    this.clearAllTimers()
    this.scheduleImmediate('exit_practice')
  }

  onVisibilityHidden(): void {
    if (this.disposed || this.permanentError || this.inFlight || !this.dirty || !this.isEnabled() || !this.isOnline()) {
      return
    }
    const t = this.now()
    if (t < this.backoffUntil) return
    // Mobile browsers freeze timers as soon as the page hides, so dispatch synchronously
    this.fireTrigger('background_flush')
  }

  onVisibilityVisible(): void {
    if (this.disposed || this.permanentError || !this.isEnabled() || !this.isOnline()) return
    const t = this.now()
    if (t < this.backoffUntil) {
      if (this.dirty || this.retryPending) {
        this.ensureBackoffRetryTimer(t)
      }
      return
    }
    if (this.dirty || this.lastSuccessAt === 0 || t - this.lastSuccessAt >= this.foregroundCooldownMs) {
      this.clearAllTimers()
      this.scheduleImmediate('foreground_resume')
    }
  }

  onOnline(): void {
    if (this.disposed || this.permanentError) return
    this.consecutiveFailures = 0
    this.backoffUntil = this.serverRetryUntil
    this.clearTimerField('backoffRetryTimer')
    if (!this.isEnabled()) return
    const t = this.now()
    if (this.getServerRetryDelay() > 0) {
      this.ensureBackoffRetryTimer(t)
      return
    }
    if (
      this.dirty ||
      this.retryPending ||
      this.lastSuccessAt === 0 ||
      t - this.lastSuccessAt >= this.foregroundCooldownMs
    ) {
      this.clearAllTimers()
      this.scheduleImmediate('online_reconnect')
    }
  }

  onSyncStarted(): void {
    if (this.disposed) return
    this.inFlight = true
    this.clearAllTimers()
  }

  onSyncSucceeded(info: { pushed: boolean; stillDirty: boolean; hasPendingResync: boolean }): void {
    if (this.disposed) return
    this.inFlight = false
    this.permanentError = false
    this.clearAllTimers()
    const t = this.now()
    this.lastSuccessAt = t
    if (info.pushed) {
      this.lastPushAt = t
    }
    this.consecutiveFailures = 0
    this.backoffUntil = 0
    this.serverRetryUntil = 0
    this.retryPending = false
    this.dirty = info.stillDirty
    this.firstDirtyAt = info.stillDirty ? t : null

    if (info.stillDirty && !info.hasPendingResync && this.isEnabled() && this.isOnline()) {
      this.scheduleNonUrgentEdit(t)
    }
  }

  onSyncFailed(info: { retryable?: boolean; retryAfterMs?: number; skipBackoff?: boolean } = {}): void {
    if (this.disposed) return
    this.inFlight = false
    this.clearAllTimers()

    const retryable = info.retryable ?? true
    if (!retryable) {
      const t = this.now()
      this.consecutiveFailures += 1
      const exp = Math.min(30, this.consecutiveFailures - 1)
      const expDelay = Math.min(this.maxErrorBackoffMs, this.minErrorBackoffMs * 2 ** exp)
      this.backoffUntil = t + expDelay
      this.permanentError = true
      this.retryPending = false
      return
    }

    if (info.skipBackoff) {
      // Background/hidden network interruption: keep dirty without exponential backoff
      // so onVisibilityVisible() flushes immediately when the user returns to foreground.
      this.dirty = true
      return
    }

    const t = this.now()
    this.retryPending = true
    this.consecutiveFailures += 1
    const exp = Math.min(30, this.consecutiveFailures - 1)
    const expDelay = Math.min(this.maxErrorBackoffMs, this.minErrorBackoffMs * 2 ** exp)
    if (typeof info.retryAfterMs === 'number' && Number.isFinite(info.retryAfterMs) && info.retryAfterMs > 0) {
      this.serverRetryUntil = Math.max(this.serverRetryUntil, t + info.retryAfterMs)
    }
    this.backoffUntil = t + expDelay
    this.ensureBackoffRetryTimer(t)
  }

  onSyncCancelled(info: { keepDirty?: boolean; reschedule?: boolean } = {}): void {
    if (this.disposed) return
    this.inFlight = false
    if (info.keepDirty === false) {
      this.dirty = false
      this.firstDirtyAt = null
      this.clearAllTimers()
      return
    }
    if (info.keepDirty === true) {
      this.dirty = true
      if (this.firstDirtyAt === null) {
        this.firstDirtyAt = this.now()
      }
      if (info.reschedule && !this.permanentError && this.isEnabled() && this.isOnline()) {
        this.scheduleNonUrgentEdit(this.now())
      }
    }
  }

  onConfigChanged(): void {
    if (this.disposed) return
    this.permanentError = false
    this.consecutiveFailures = 0
    this.backoffUntil = this.serverRetryUntil
    this.clearTimerField('backoffRetryTimer')
    if (!this.isEnabled()) {
      this.clearAllTimers()
      return
    }
    if (this.getServerRetryDelay() > 0) {
      this.ensureBackoffRetryTimer(this.now())
    } else if (this.dirty && this.isOnline()) {
      this.scheduleNonUrgentEdit(this.now())
    }
  }

  resetDirty(): void {
    if (this.disposed) return
    this.dirty = false
    this.firstDirtyAt = null
    this.clearAllTimers()
  }

  /** Marks local sync state as dirty without starting or resetting debounce timers. */
  markDirty(): void {
    if (this.disposed) return
    this.dirty = true
    if (this.firstDirtyAt === null) {
      this.firstDirtyAt = this.now()
    }
  }

  isDirty(): boolean {
    return this.dirty
  }

  getServerRetryDelay(): number {
    return Math.max(0, this.serverRetryUntil - this.now())
  }

  dispose(): void {
    this.disposed = true
    this.clearAllTimers()
  }
}

export function createAutoSyncScheduler(options: AutoSyncSchedulerOptions): AutoSyncScheduler {
  return new AutoSyncScheduler(options)
}

export interface SyncVisualMeta {
  modifierClass: string
  title: string
  ariaLabel: string
  footerHint: string
  isOffline: boolean
}

const SYNC_VISUAL_META: Record<SyncVisualState, SyncVisualMeta> = {
  disconnected: {
    modifierClass: '',
    title: '云端同步未开启（点击去设置）',
    ariaLabel: '开启加密云同步',
    footerHint: '',
    isOffline: false,
  },
  syncing: {
    modifierClass: ' syncing',
    title: '正在加密同步云端进度…',
    ariaLabel: '正在加密同步云端进度',
    footerHint: '',
    isOffline: false,
  },
  offline_dirty: {
    modifierClass: ' offlineDirty',
    title: '当前离线，有本地改动待联网自动同步',
    ariaLabel: '离线暂存中，恢复联网后将自动同步',
    footerHint: ' · 离线暂存中（联网后自动同步）',
    isOffline: true,
  },
  offline: {
    modifierClass: ' offline',
    title: '当前处于离线状态',
    ariaLabel: '当前处于离线状态',
    footerHint: ' · 当前离线',
    isOffline: true,
  },
  error: {
    modifierClass: ' error',
    title: '云端同步失败（点击重试）',
    ariaLabel: '云端同步失败，点击重试',
    footerHint: ' · 上次同步未完成',
    isOffline: false,
  },
  pending: {
    modifierClass: ' pending',
    title: '有本地改动等待自动同步（点击立即加密同步）',
    ariaLabel: '等待自动同步，点击立即加密同步',
    footerHint: ' · 等待自动同步',
    isOffline: false,
  },
  synced: {
    modifierClass: '',
    title: '云端已同步（点击立即同步）',
    ariaLabel: '立即加密云同步',
    footerHint: '',
    isOffline: false,
  },
}

/** Returns consistent visual class, labels, and status hints for a SyncVisualState. */
export function getSyncVisualMeta(state: SyncVisualState): SyncVisualMeta {
  return SYNC_VISUAL_META[state]
}
