import { AutoSyncScheduler, type AutoSyncTrigger } from '../../lib/autoSync'
import type { ClearProgressOptions } from '../../lib/merge'
import { hasValidSyncCredentials } from '../../lib/syncCredentials'
import { acknowledgeCloudClearOperation, loadCloudClearOperations, saveCloudClearOperation } from '../../lib/storage'
import type { PendingCloudClear, SyncCredentials, SyncableProgress } from '../../types'
import { CloudSyncController, type CloudSyncControllerDeps } from './controller'

export interface CloudSyncRuntimeOptions {
  controllerDeps: CloudSyncControllerDeps
}

/**
 * Owns the heavyweight cloud-sync feature: transport controller, scheduler,
 * and browser lifecycle listeners. It is loaded only after sync is enabled or
 * a persisted cloud-clear operation needs reconciliation.
 */
export class CloudSyncRuntime {
  private readonly controllerDeps: CloudSyncControllerDeps
  private readonly controller: CloudSyncController
  private scheduler: AutoSyncScheduler | null = null

  constructor({ controllerDeps }: CloudSyncRuntimeOptions) {
    this.controllerDeps = controllerDeps
    this.controller = new CloudSyncController({
      ...controllerDeps,
      loadPendingCloudClearFn: controllerDeps.loadPendingCloudClearFn ?? loadCloudClearOperations,
      savePendingCloudClearFn: controllerDeps.savePendingCloudClearFn ?? saveCloudClearOperation,
      clearPendingCloudClearFn: controllerDeps.clearPendingCloudClearFn ?? acknowledgeCloudClearOperation,
    })
  }

  start(): void {
    if (this.scheduler) return
    const scheduler = new AutoSyncScheduler({
      isEnabled: () =>
        hasValidSyncCredentials(this.controllerDeps.getCredentials()) &&
        (this.controllerDeps.getSettings().autoSyncOnSubmit || this.controller.hasActivePendingCloudClear()),
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      onTrigger: (trigger) => {
        void this.controller.runSync(true, false, 0, trigger)
      },
    })
    this.scheduler = scheduler
    this.controller.attachScheduler(scheduler)

    document.addEventListener('visibilitychange', this.handleVisibilityChange)
    window.addEventListener('pagehide', this.handlePageHide)
    window.addEventListener('online', this.handleOnline)
  }

  dispose(): void {
    const scheduler = this.scheduler
    if (!scheduler) return
    document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    window.removeEventListener('pagehide', this.handlePageHide)
    window.removeEventListener('online', this.handleOnline)
    scheduler.dispose()
    this.controller.attachScheduler(null)
    this.scheduler = null
  }

  runSync(silent = false, allowPlaintextMigration = false, chainDepth = 0, trigger?: AutoSyncTrigger): Promise<void> {
    return this.controller.runSync(silent, allowPlaintextMigration, chainDepth, trigger)
  }

  rotatePassphrase(
    nextPassphrase: string,
    persistCredentials?: (next: SyncCredentials) => Promise<boolean>,
  ): Promise<{ rotatedAt: number; sha?: string; credentialsSaved?: boolean }> {
    return this.controller.rotatePassphrase(nextPassphrase, persistCredentials)
  }

  hydratePendingCloudClear(intent: PendingCloudClear | PendingCloudClear[] | null): void {
    this.controller.hydratePendingCloudClear(intent)
  }

  registerPendingCloudClear(
    options: ClearProgressOptions,
    requestedAt?: number,
    snapshot?: SyncableProgress,
  ): Promise<PendingCloudClear> {
    return this.controller.registerPendingCloudClear(options, requestedAt, snapshot)
  }

  onLocalProgressMutated(
    next: SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ): void {
    this.controller.onLocalProgressMutated(next, opts)
  }

  onExternalProgressReset(): void {
    this.controller.onExternalProgressReset()
  }

  onSyncConfigChanged(resetRemoteCache: boolean): void {
    this.controller.onSyncConfigChanged(resetRemoteCache)
  }

  onExitPractice(): void {
    this.controller.onExitPractice()
  }

  onStartup(): void {
    this.controller.onStartup()
  }

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.scheduler?.onVisibilityHidden()
    } else if (document.visibilityState === 'visible') {
      this.scheduler?.onVisibilityVisible()
    }
  }

  private readonly handlePageHide = (): void => {
    this.scheduler?.onVisibilityHidden()
  }

  private readonly handleOnline = (): void => {
    this.scheduler?.onOnline()
  }
}
