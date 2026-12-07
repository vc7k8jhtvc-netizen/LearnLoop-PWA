import type { SyncCredentials } from '../types'

export const MIN_SYNC_PASSPHRASE_LENGTH = 8

export function normalizeSyncPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') return ''
  const trimmed = passphrase.trim()
  return typeof trimmed.normalize === 'function' ? trimmed.normalize('NFC') : trimmed
}

export function isValidSyncPassphrase(passphrase: unknown): passphrase is string {
  return normalizeSyncPassphrase(passphrase).length >= MIN_SYNC_PASSPHRASE_LENGTH
}

export function hasValidSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isValidSyncPassphrase(creds.syncPassphrase)
}
