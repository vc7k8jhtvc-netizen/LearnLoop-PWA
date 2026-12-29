import type { SyncOptions } from '../../lib/githubSync'
import { getCloudClearOperationId } from '../../lib/storageCloudClear'
import type { PendingCloudClear } from '../../types'

export interface PendingResyncPlan {
  silent: boolean
}

/** Builds SyncOptions from a pending cloud-clear intent plus plaintext-migration flags. */
export function buildSyncRequestOptions(
  pendingClear: PendingCloudClear | null,
  opts: { allowPlaintextMigration: boolean; expectedPlaintextSha?: string },
): SyncOptions {
  const effectiveClearOptions = pendingClear
    ? {
        ...(pendingClear.includeNotes ? { includeNotes: true } : {}),
        ...(pendingClear.includeStarred ? { includeStarred: true } : {}),
      }
    : undefined
  return {
    allowPlaintextMigration: opts.allowPlaintextMigration,
    ...(opts.expectedPlaintextSha ? { expectedPlaintextSha: opts.expectedPlaintextSha } : {}),
    ...(effectiveClearOptions ? { clearOptions: effectiveClearOptions } : {}),
    ...(pendingClear
      ? {
          clearRequestedAt: pendingClear.requestedAt,
          clearVersions: pendingClear.clearVersions,
          notesRequestedAt: pendingClear.notesRequestedAt,
          starredRequestedAt: pendingClear.starredRequestedAt,
          clearOperationId: getCloudClearOperationId(pendingClear),
        }
      : {}),
  }
}

export interface PostSyncContinuationPlan {
  pendingResync: PendingResyncPlan | null
  stillDirty: boolean
  willChainResync: boolean
}

/**
 * Plans the post-success follow-up of one sync attempt: whether to chain another
 * silent resync, report dirty state to the scheduler, and keep the pending flag set.
 */
export function planPostSyncContinuation(params: {
  latestFingerprint: string
  remoteFingerprint: string
  remainingClearActive: boolean
  chainDepth: number
  pendingResync: PendingResyncPlan | null
  maxChainDepth: number
}): PostSyncContinuationPlan {
  let pendingResync = params.pendingResync
  if (params.remainingClearActive) {
    pendingResync = { silent: pendingResync ? pendingResync.silent : false }
  }
  const stillDirty = params.latestFingerprint !== params.remoteFingerprint || params.remainingClearActive
  if (stillDirty && params.chainDepth === 0) {
    pendingResync = pendingResync ?? { silent: true }
  }
  const willChainResync =
    Boolean(pendingResync) &&
    params.chainDepth < params.maxChainDepth &&
    (params.chainDepth < 1 || !pendingResync!.silent || params.remainingClearActive)
  return {
    pendingResync,
    stillDirty,
    willChainResync,
  }
}
