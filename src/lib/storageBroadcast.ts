import { getResetGeneration, readLocalStorageString, unwrapEnvelope } from './idbClient'

export const PROGRESS_KEY = 'progress-v1'
export const PROGRESS_LOCAL_KEY = `learnloop:${PROGRESS_KEY}`
export const PROGRESS_RESET_SIGNAL_KEY = 'learnloop:progress-reset-at'
const PROGRESS_CHANNEL_NAME = 'learnloop-progress-sync'

export type ProgressChangeKind = 'update' | 'reset'

export const TAB_INSTANCE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

let sharedBroadcastChannel: BroadcastChannel | null = null

function getSharedBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (sharedBroadcastChannel) return sharedBroadcastChannel
  try {
    sharedBroadcastChannel = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
    return sharedBroadcastChannel
  } catch {
    return null
  }
}

function postProgressChannelMessage(payload: Record<string, unknown>): void {
  const ch = getSharedBroadcastChannel()
  if (!ch) return
  try {
    ch.postMessage({ ...payload, senderId: TAB_INSTANCE_ID })
  } catch {
    try {
      ch.close()
    } catch {
      // Ignore close failure
    }
    sharedBroadcastChannel = null
  }
}

export function broadcastProgressUpdated(revision: number): void {
  postProgressChannelMessage({ type: 'progress-updated', revision })
}

export function broadcastProgressReset(generation: string | undefined): void {
  postProgressChannelMessage({ type: 'progress-reset', generation })
}

export type StorageSyncKey = 'settings-v1' | 'sync-creds-v1' | 'ai-config-v1'

export function broadcastStorageUpdated(key: StorageSyncKey, revision: number): void {
  postProgressChannelMessage({ type: 'storage-updated', key, revision })
}

export function subscribeStorageUpdates(
  keys: readonly StorageSyncKey[],
  onUpdate: (key: StorageSyncKey) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined' || keys.length === 0) return () => {}
  let channel: BroadcastChannel | null = null
  try {
    channel = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
    const allowed = new Set<string>(keys)
    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; key?: string; senderId?: string } | null
      if (!msg || msg.type !== 'storage-updated' || msg.senderId === TAB_INSTANCE_ID || !msg.key) return
      if (allowed.has(msg.key)) onUpdate(msg.key as StorageSyncKey)
    }
  } catch {
    return () => {}
  }
  return () => {
    try {
      channel?.close()
    } catch {
      // Ignore close failure
    }
  }
}

export function closeBroadcastChannelForTests(): void {
  if (sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel.close()
    } catch {
      // Ignore close error
    }
    sharedBroadcastChannel = null
  }
}

export function newestResetGeneration(a?: string, b?: string): string | undefined {
  return !a || (b && b > a) ? b : a
}

export function readLocalResetGeneration(): string | undefined {
  return getResetGeneration(readLocalStorageString(PROGRESS_RESET_SIGNAL_KEY))
}

export function subscribeProgressChangesWithState(
  callbacks: {
    getGeneration: () => string | undefined
    setGeneration: (next: string | undefined) => void
    observeProgressRevision: (revision: number) => void
    cancelPendingWrites: () => void
  },
  onExternalChange: (kind: ProgressChangeKind) => void,
): () => void {
  const cleanups: Array<() => void> = []
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
      ch.onmessage = (event: MessageEvent) => {
        const msg = event.data as { type?: string; revision?: number; senderId?: string; generation?: string } | null
        if (!msg || msg.senderId === TAB_INSTANCE_ID) return
        if (msg.type === 'progress-updated') {
          if (typeof msg.revision === 'number') {
            callbacks.observeProgressRevision(msg.revision)
          }
          onExternalChange('update')
        } else if (msg.type === 'progress-reset') {
          const generation = getResetGeneration(msg.generation)
          const currentGeneration = callbacks.getGeneration()
          if (generation && currentGeneration && generation <= currentGeneration) return
          callbacks.setGeneration(newestResetGeneration(currentGeneration, generation))
          callbacks.cancelPendingWrites()
          onExternalChange('reset')
        }
      }
      cleanups.push(() => ch.close())
    } catch {
      // Ignore restricted BroadcastChannel environments
    }
  }
  if (typeof window !== 'undefined') {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PROGRESS_RESET_SIGNAL_KEY && e.newValue) {
        const generation = getResetGeneration(e.newValue)
        const currentGeneration = callbacks.getGeneration()
        if (generation && currentGeneration && generation <= currentGeneration) return
        callbacks.setGeneration(newestResetGeneration(currentGeneration, generation))
        callbacks.cancelPendingWrites()
        onExternalChange('reset')
        return
      }
      if (e.key === PROGRESS_LOCAL_KEY) {
        if (e.newValue === null) {
          // Do not treat localStorage quota purge of the fallback mirror as a progress reset
          onExternalChange('update')
          return
        }
        try {
          const parsed = JSON.parse(e.newValue) as unknown
          const unwrapped = unwrapEnvelope<unknown>(parsed)
          if (unwrapped) {
            callbacks.observeProgressRevision(unwrapped.revision)
          }
        } catch {
          // Ignore malformed mirror payload
        }
        onExternalChange('update')
      }
    }
    window.addEventListener('storage', onStorage)
    cleanups.push(() => window.removeEventListener('storage', onStorage))
  }
  return () => {
    for (const fn of cleanups) fn()
  }
}
