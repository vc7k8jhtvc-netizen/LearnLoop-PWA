import type { SyncCredentials } from '../types'

/** New passphrases must be at least 12 characters after trimming/normalization. */
export const MIN_SYNC_PASSPHRASE_LENGTH = 12
/** Previous releases accepted 8 characters; kept only to decrypt/rotate existing ciphertexts. */
export const LEGACY_MIN_SYNC_PASSPHRASE_LENGTH = 8

const INVISIBLE_OR_CONTROL_CHAR_RE = /\p{Cc}|\p{Cf}|\p{Cs}/u
const INVISIBLE_FILLER_RE = /[\u115F\u1160\u2800\u3164\uFFA0]/u
const VARIATION_SELECTOR_RE = new RegExp('[\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}]', 'u')
const MIN_VISIBLE_CHARS = 8
const MAX_VISIBLE_WHITESPACE_RATIO = 2

const WEAK_PASSPHRASE_STEMS = [
  'password',
  'passw0rd',
  'passphrase',
  'qwerty',
  'abc123',
  'abcd1234',
  'learnloop',
  'letmein',
  'iloveyou',
  'welcome',
  'changeme',
  'default',
  'administrator',
  'admin',
  'secret',
  'sunshine',
  'princess',
  'football',
  'monkey',
  'dragon',
  'master',
  '1q2w3e4r',
  '1qaz2wsx',
  'qazwsx',
  'asdfgh',
  'zxcvbn',
  '123456',
  '111111',
  '000000',
  '666666',
  '888888',
  '123123',
  '112233',
] as const

export type SyncPassphraseValidationCode = 'TOO_SHORT' | 'INVISIBLE' | 'BLANK' | 'WEAK'

export interface SyncPassphraseValidationIssue {
  code: SyncPassphraseValidationCode
  message: string
}

export type SyncPassphraseValidationResult =
  { ok: true; normalized: string } | { ok: false; normalized: string; issue: SyncPassphraseValidationIssue }

export function normalizeSyncPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') return ''
  const trimmed = passphrase.trim()
  return typeof trimmed.normalize === 'function' ? trimmed.normalize('NFC') : trimmed
}

function hasInvisibleOrControlChars(value: string): boolean {
  return (
    INVISIBLE_OR_CONTROL_CHAR_RE.test(value) || INVISIBLE_FILLER_RE.test(value) || VARIATION_SELECTOR_RE.test(value)
  )
}

function compactForWeakCheck(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

function leetCompactForWeakCheck(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/\$/g, 's')
    .replace(/!/g, 'i')
    .replace(/[^a-z0-9]/g, '')
}

function isRepeatedOrSequential(compact: string): boolean {
  if (compact.length < 8) return false
  if (/^(.)\1+$/.test(compact)) return true
  if (/^(.{1,4})\1+$/.test(compact)) return true
  const isAlpha = /^[a-z]+$/.test(compact)
  const isDigit = /^\d+$/.test(compact)
  if (!isAlpha && !isDigit) return false
  let forward = true
  let backward = true
  for (let i = 1; i < compact.length; i += 1) {
    const delta = compact.charCodeAt(i) - compact.charCodeAt(i - 1)
    if (delta !== 1) forward = false
    if (delta !== -1) backward = false
  }
  return forward || backward
}

function hasDominantWeakStem(compact: string): boolean {
  for (const stem of WEAK_PASSPHRASE_STEMS) {
    if (!compact.includes(stem)) continue
    const remainder = compact.split(stem).join('')
    const remainingLetters = (remainder.match(/[a-z]/g) ?? []).length
    if (remainingLetters < 5) return true
  }
  return false
}

function isWeakPassphrase(normalized: string): boolean {
  const compact = compactForWeakCheck(normalized)
  if (!compact) return true
  if (isRepeatedOrSequential(compact)) return true
  if (hasDominantWeakStem(compact) || hasDominantWeakStem(leetCompactForWeakCheck(normalized))) return true
  const commonPattern = /(password|passphrase|123456|qwerty|abc123|learnloop)/i.test(normalized)
  return commonPattern && assessSyncPassphraseStrength(normalized).score < 2
}

export function validateSyncPassphrase(passphrase: unknown): SyncPassphraseValidationResult {
  const normalized = normalizeSyncPassphrase(passphrase)
  if (normalized.length > 0 && hasInvisibleOrControlChars(normalized)) {
    return {
      ok: false,
      normalized,
      issue: {
        code: 'INVISIBLE',
        message: '同步口令不能包含零宽字符、方向控制符或其他不可见/控制字符',
      },
    }
  }
  if (normalized.length < MIN_SYNC_PASSPHRASE_LENGTH) {
    return {
      ok: false,
      normalized,
      issue: {
        code: 'TOO_SHORT',
        message: `同步口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`,
      },
    }
  }
  const compact = normalized.replace(/\s+/g, '')
  if (compact.length < MIN_VISIBLE_CHARS || compact.length * MAX_VISIBLE_WHITESPACE_RATIO <= normalized.length) {
    return {
      ok: false,
      normalized,
      issue: {
        code: 'BLANK',
        message: '同步口令不能主要由空格或不可见字符组成',
      },
    }
  }
  if (isWeakPassphrase(normalized)) {
    return {
      ok: false,
      normalized,
      issue: {
        code: 'WEAK',
        message:
          '同步口令过于简单，请避免常见弱口令（如 password、123456、qwerty、abc123、learnloop）或重复/连续字符，并混合大小写字母、数字与符号',
      },
    }
  }
  return { ok: true, normalized }
}

export function getSyncPassphraseIssue(passphrase: unknown): SyncPassphraseValidationIssue | null {
  const result = validateSyncPassphrase(passphrase)
  return result.ok ? null : result.issue
}

export function isValidSyncPassphrase(passphrase: unknown): passphrase is string {
  return validateSyncPassphrase(passphrase).ok
}

/** Whether a passphrase satisfies the legacy 8+ raw-character policy used by v1 ciphertexts. */
export function isLegacyCompatibleSyncPassphrase(passphrase: unknown): boolean {
  return (
    typeof passphrase === 'string' &&
    passphrase.length >= LEGACY_MIN_SYNC_PASSPHRASE_LENGTH &&
    passphrase.trim().length > 0
  )
}

export function hasValidSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isValidSyncPassphrase(creds.syncPassphrase)
}

export function hasLegacyCompatibleSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isLegacyCompatibleSyncPassphrase(creds.syncPassphrase)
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

  const hasInvisible = hasInvisibleOrControlChars(normalized)
  const compact = normalized.replace(/\s+/g, '')
  const mostlyWhitespace =
    compact.length < MIN_VISIBLE_CHARS || compact.length * MAX_VISIBLE_WHITESPACE_RATIO <= normalized.length
  const classes = [
    /[a-z]/.test(normalized),
    /[A-Z]/.test(normalized),
    /\d/.test(normalized),
    /[^A-Za-z0-9\s]/.test(normalized),
  ].filter(Boolean).length
  const commonPattern =
    /(password|passphrase|123456|qwerty|abc123|learnloop)/i.test(normalized) ||
    isRepeatedOrSequential(compactForWeakCheck(normalized)) ||
    hasDominantWeakStem(compactForWeakCheck(normalized)) ||
    hasDominantWeakStem(leetCompactForWeakCheck(normalized))
  let rawScore = 1
  if (normalized.length >= 16) rawScore += 1
  if (classes >= 3) rawScore += 1
  if (classes === 4 && normalized.length >= 16) rawScore += 1
  if (commonPattern) rawScore -= 2
  if (hasInvisible || mostlyWhitespace) rawScore = 0
  const score = Math.max(1, Math.min(4, rawScore)) as 1 | 2 | 3 | 4
  if (hasInvisible || mostlyWhitespace) {
    return {
      score: 1,
      label: '弱',
      hints: [hasInvisible ? '不能包含零宽字符或不可见控制字符' : '不能主要由空格组成'],
    }
  }

  const hints: string[] = []
  if (normalized.length < 16) hints.push('建议不少于 16 个字符')
  if (classes < 3) hints.push('混合大小写、数字和符号')
  if (commonPattern) hints.push('避免常见单词、连续数字或重复字符')
  if (hints.length === 0) hints.push('强度良好；请妥善保管口令，丢失后无法解密云端记录')

  const label: SyncPassphraseStrength['label'] = score === 1 ? '弱' : score === 2 ? '一般' : score === 3 ? '较强' : '强'
  return { score, label, hints }
}
