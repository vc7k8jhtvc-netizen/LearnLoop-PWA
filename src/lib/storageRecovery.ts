import { formatRecoverySnapshotJson, parseImportedBackupWithReport } from './backupSnapshot'
import { idbGetRaw, readLocalStorageRaw, unwrapEnvelope } from './idbClient'
import { PROGRESS_KEY, PROGRESS_LOCAL_KEY } from './storageBroadcast'
import { SETTINGS_KEY, sanitizeSettingsForStorage } from './storageSettings'
import { sanitizeProgressSnapshot } from './storageWriteQueue'

export { parseImportedBackupWithReport }

export async function exportRawStorageSnapshot(): Promise<string> {
  let idbProgress: unknown
  let idbSettings: unknown
  let idbProgressError: unknown = null
  try {
    idbProgress = (await idbGetRaw(PROGRESS_KEY)) ?? null
  } catch (err) {
    idbProgress = null
    idbProgressError = err
  }
  try {
    idbSettings = (await idbGetRaw(SETTINGS_KEY)) ?? null
  } catch {
    idbSettings = null
  }
  const localProgress = readLocalStorageRaw(PROGRESS_LOCAL_KEY) ?? null
  const localUnwrapped = unwrapEnvelope<unknown>(localProgress)
  const hasLocalProgressFallback = Boolean(localUnwrapped && sanitizeProgressSnapshot(localUnwrapped.data))
  if (idbProgressError && !hasLocalProgressFallback) {
    const detail = idbProgressError instanceof Error && idbProgressError.message ? `：${idbProgressError.message}` : ''
    throw new Error(`无法读取 IndexedDB 学习进度，且没有有效的本地镜像可备份${detail}`)
  }

  // Explicitly exclude sync-creds-v1 so PAT & passphrase never appear in recovery exports
  return formatRecoverySnapshotJson({
    idbProgress,
    localProgress,
    idbSettings: idbSettings ? sanitizeSettingsForStorage(unwrapEnvelope(idbSettings)?.data) : null,
  })
}
