import { getCloudClearOperationId } from '../../lib/storageCloudClear'
import { buildSyncTargetBinding, isSameSyncTarget } from '../../lib/storageSettings'
import type { LocalSettings, PendingCloudClear } from '../../types'

/**
 * In-memory registry of pending cloud-clear intents keyed by operation id, so
 * controller orchestration can look up the earliest request for the active target.
 */
export class PendingCloudClearRegistry {
  private readonly clears = new Map<string, PendingCloudClear>()

  get(settings: LocalSettings): PendingCloudClear | null {
    const target = buildSyncTargetBinding(settings)
    if (!target) return null
    let first: PendingCloudClear | null = null
    for (const intent of this.clears.values()) {
      if (isSameSyncTarget(intent.target, target) && (!first || intent.requestedAt < first.requestedAt)) {
        first = intent
      }
    }
    return first
  }

  add(intents: readonly PendingCloudClear[]): void {
    for (const intent of intents) this.clears.set(getCloudClearOperationId(intent), intent)
  }

  delete(intent: PendingCloudClear): void {
    this.clears.delete(getCloudClearOperationId(intent))
  }
}
