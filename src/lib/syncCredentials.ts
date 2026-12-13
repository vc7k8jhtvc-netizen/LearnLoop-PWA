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

export interface SyncPassphraseStrength {
  score: 0 | 1 | 2 | 3 | 4
  label: '太短' | '弱' | '一般' | '较强' | '强'
  hints: string[]
}

export function assessSyncPassphraseStrength(passphrase: unknown): SyncPassphraseStrength {
  const normalized = normalizeSyncPassphrase(passphrase)
  if (normalized.length < MIN_SYNC_PASSPHRASE_LENGTH) {
    return {
      score: 0,
      label: '太短',
      hints: [`至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`],
    }
  }

  const classes = [
    /[a-z]/.test(normalized),
    /[A-Z]/.test(normalized),
    /\d/.test(normalized),
    /[^A-Za-z0-9]/.test(normalized),
  ].filter(Boolean).length
  const commonPattern = /(password|passphrase|123456|qwerty|abc123|learnloop)/i.test(normalized)
  let rawScore = 1
  if (normalized.length >= 12) rawScore += 1
  if (normalized.length >= 16) rawScore += 1
  if (classes >= 3) rawScore += 1
  if (classes === 4 && normalized.length >= 12) rawScore += 1
  if (commonPattern) rawScore -= 2
  const score = Math.max(1, Math.min(4, rawScore)) as 1 | 2 | 3 | 4

  const hints: string[] = []
  if (normalized.length < 12) hints.push('建议不少于 12 个字符')
  if (classes < 3) hints.push('混合大小写、数字和符号')
  if (commonPattern) hints.push('避免常见单词或连续数字')
  if (hints.length === 0) hints.push('强度良好；请妥善保管口令，丢失后无法解密云端记录')

  const label: SyncPassphraseStrength['label'] = score === 1 ? '弱' : score === 2 ? '一般' : score === 3 ? '较强' : '强'
  return { score, label, hints }
}
