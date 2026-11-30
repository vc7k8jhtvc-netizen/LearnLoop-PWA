import type { SyncableProgress } from '../types'
import { sanitizeImportedProgress } from './merge'

export const MIN_SYNC_PASSPHRASE_LENGTH = 8
export const ENCRYPTED_PROGRESS_FORMAT = 'learnloop-encrypted-progress'
export const ENCRYPTED_PROGRESS_VERSION = 1
export const DEFAULT_PBKDF2_ITERATIONS = 600_000

const MIN_ITERATIONS = 10_000
const MAX_ITERATIONS = 5_000_000
const SALT_BYTES = 16
const IV_BYTES = 12
const CACHE_KEY_SALT = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

export interface EncryptedProgressEnvelope {
  format: typeof ENCRYPTED_PROGRESS_FORMAT
  version: typeof ENCRYPTED_PROGRESS_VERSION
  kdf: 'PBKDF2-SHA256'
  iterations: number
  cipher: 'AES-256-GCM'
  salt: string
  iv: string
  ciphertext: string
  updatedAt: number
}

function requireWebCrypto(): Crypto {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj || !cryptoObj.subtle || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('当前环境不支持 Web Crypto 加密接口，请使用现代 HTTPS 浏览器')
  }
  return cryptoObj
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const cleaned = b64.replace(/\s+/g, '')
  const binary = atob(cleaned)
  const buf = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function normalizeSyncPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') return ''
  const trimmed = passphrase.trim()
  return typeof trimmed.normalize === 'function' ? trimmed.normalize('NFC') : trimmed
}

export function isValidSyncPassphrase(passphrase: unknown): passphrase is string {
  return normalizeSyncPassphrase(passphrase).length >= MIN_SYNC_PASSPHRASE_LENGTH
}

function assertValidPassphrase(passphrase: string): string {
  const normalized = normalizeSyncPassphrase(passphrase)
  if (normalized.length < MIN_SYNC_PASSPHRASE_LENGTH) {
    throw new Error(`同步加密口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`)
  }
  return normalized
}

/**
 * Produces a salted in-memory digest of the passphrase so sync caches never retain
 * plaintext passphrases on the JS heap.
 */
export async function hashPassphraseForCache(passphrase: string): Promise<string> {
  const normalized = normalizeSyncPassphrase(passphrase)
  const payload = `${CACHE_KEY_SALT}:${normalized}`
  const cryptoObj = globalThis.crypto
  if (cryptoObj?.subtle) {
    const digest = await cryptoObj.subtle.digest('SHA-256', new TextEncoder().encode(payload))
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  let h = 0x811c9dc5
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `fnv-${(h >>> 0).toString(16)}`
}

async function deriveAesKeyFromRawPassphrase(
  rawPassphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const cryptoObj = requireWebCrypto()
  const keyMaterial = await cryptoObj.subtle.importKey(
    'raw',
    new TextEncoder().encode(rawPassphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  )
  return cryptoObj.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

function buildAad(version: number): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(`${ENCRYPTED_PROGRESS_FORMAT}:v${version}`)
  const buf = new ArrayBuffer(encoded.byteLength)
  new Uint8Array(buf).set(encoded)
  return new Uint8Array(buf)
}

export function isEncryptedEnvelope(raw: unknown): raw is EncryptedProgressEnvelope {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return (
    obj.format === ENCRYPTED_PROGRESS_FORMAT &&
    obj.version === ENCRYPTED_PROGRESS_VERSION &&
    obj.kdf === 'PBKDF2-SHA256' &&
    obj.cipher === 'AES-256-GCM' &&
    typeof obj.iterations === 'number' &&
    Number.isInteger(obj.iterations) &&
    typeof obj.salt === 'string' &&
    obj.salt.length > 0 &&
    typeof obj.iv === 'string' &&
    obj.iv.length > 0 &&
    typeof obj.ciphertext === 'string' &&
    obj.ciphertext.length > 0 &&
    typeof obj.updatedAt === 'number' &&
    Number.isFinite(obj.updatedAt)
  )
}

/**
 * Encrypts a SyncableProgress snapshot with PBKDF2-SHA256 + AES-256-GCM
 * before leaving the browser for GitHub sync.
 */
export async function encryptProgress(
  progress: SyncableProgress,
  passphrase: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<EncryptedProgressEnvelope> {
  const normalizedPassphrase = assertValidPassphrase(passphrase)
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new Error('无效的密钥派生迭代次数')
  }

  const cryptoObj = requireWebCrypto()
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES))
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  cryptoObj.getRandomValues(salt)
  cryptoObj.getRandomValues(iv)

  const key = await deriveAesKeyFromRawPassphrase(normalizedPassphrase, salt, iterations, 'encrypt')
  const plaintext = new TextEncoder().encode(JSON.stringify(progress))
  const encryptedBuf = await cryptoObj.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: buildAad(ENCRYPTED_PROGRESS_VERSION),
    },
    key,
    plaintext,
  )

  return {
    format: ENCRYPTED_PROGRESS_FORMAT,
    version: ENCRYPTED_PROGRESS_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    cipher: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuf)),
    updatedAt: progress.updatedAt || Date.now(),
  }
}

/**
 * Decrypts a remote EncryptedProgressEnvelope and validates the resulting snapshot.
 */
export async function decryptProgress(
  envelope: EncryptedProgressEnvelope,
  passphrase: string,
): Promise<SyncableProgress> {
  const normalizedPassphrase = assertValidPassphrase(passphrase)
  if (!isEncryptedEnvelope(envelope)) {
    throw new Error('远端加密数据格式无效')
  }
  if (envelope.iterations < MIN_ITERATIONS || envelope.iterations > MAX_ITERATIONS) {
    throw new Error('远端加密参数超出安全范围')
  }

  const cryptoObj = requireWebCrypto()
  let salt: Uint8Array<ArrayBuffer>
  let iv: Uint8Array<ArrayBuffer>
  let ciphertext: Uint8Array<ArrayBuffer>
  try {
    salt = base64ToBytes(envelope.salt)
    iv = base64ToBytes(envelope.iv)
    ciphertext = base64ToBytes(envelope.ciphertext)
  } catch {
    throw new Error('同步加密口令错误或远端密文已损坏，请核对加密口令')
  }
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || ciphertext.byteLength < 16) {
    throw new Error('远端加密数据参数长度异常或密文已损坏')
  }

  const tryDecrypt = async (candidate: string): Promise<ArrayBuffer> => {
    const key = await deriveAesKeyFromRawPassphrase(candidate, salt, envelope.iterations, 'decrypt')
    return cryptoObj.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: buildAad(envelope.version),
      },
      key,
      ciphertext,
    )
  }

  let decryptedBuf: ArrayBuffer
  try {
    decryptedBuf = await tryDecrypt(normalizedPassphrase)
  } catch {
    const legacyTrimmed = typeof passphrase === 'string' ? passphrase.trim() : ''
    if (legacyTrimmed && legacyTrimmed !== normalizedPassphrase) {
      try {
        decryptedBuf = await tryDecrypt(legacyTrimmed)
      } catch {
        throw new Error('同步加密口令错误或远端密文已损坏，请核对加密口令')
      }
    } else {
      throw new Error('同步加密口令错误或远端密文已损坏，请核对加密口令')
    }
  }

  try {
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(decryptedBuf)
    return sanitizeImportedProgress(JSON.parse(jsonText))
  } catch {
    throw new Error('同步解密成功但数据格式损坏')
  }
}
