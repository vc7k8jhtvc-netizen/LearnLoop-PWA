import type { SyncableProgress } from '../types'
import { type SanitizeReport, sanitizeProgressWithReport } from './merge'

export const MIN_SYNC_PASSPHRASE_LENGTH = 8
export const ENCRYPTED_PROGRESS_FORMAT = 'learnloop-encrypted-progress'
export const ENCRYPTED_PROGRESS_VERSION = 2
const LEGACY_ENCRYPTED_PROGRESS_VERSION = 1
export const DEFAULT_PBKDF2_ITERATIONS = 600_000

const MIN_ITERATIONS = 10_000
export const MAX_ITERATIONS = 2_000_000
const SALT_BYTES = 16
const IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const AUTO_COMPRESS_MIN_BYTES = 512
export const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024
export const SYNC_PAYLOAD_WARN_BYTES = 8 * 1024 * 1024
export const MAX_ENCRYPT_PLAINTEXT_BYTES = 24 * 1024 * 1024
export const MAX_ENCRYPTED_ENVELOPE_BYTES = 16 * 1024 * 1024
export const MAX_ENCRYPTED_ENVELOPE_B64_CHARS = Math.ceil(MAX_ENCRYPTED_ENVELOPE_BYTES / 3) * 4
const MAX_UNCOMPRESSED_CIPHERTEXT_BYTES = MAX_DECOMPRESSED_BYTES + AES_GCM_TAG_BYTES
const MAX_UNCOMPRESSED_CIPHERTEXT_B64_CHARS = Math.ceil(MAX_UNCOMPRESSED_CIPHERTEXT_BYTES / 3) * 4
function createRuntimeCacheSalt(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
const CACHE_KEY_SALT = createRuntimeCacheSalt()

/** Formats a byte count into a human-readable B / KB / MB label. */
export function formatByteSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (safe < 1024) return `${Math.round(safe)} B`
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`
}

/** Measures the exact UTF-8 byte length of any JSON-serializable payload. */
export function measureUtf8JsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

/** Measures the UTF-8 plaintext byte size of a SyncableProgress snapshot before compression/encryption. */
export function measureProgressPlaintextBytes(progress: SyncableProgress): number {
  return measureUtf8JsonBytes(progress)
}

export type PayloadCompression = 'none' | 'gzip'

export interface EncryptedProgressEnvelope {
  format: typeof ENCRYPTED_PROGRESS_FORMAT
  version: 1 | 2
  compression?: PayloadCompression
  kdf: 'PBKDF2-SHA256'
  iterations: number
  cipher: 'AES-256-GCM'
  salt: string
  iv: string
  ciphertext: string
  updatedAt: number
}

export interface EncryptProgressOptions {
  compression?: 'auto' | PayloadCompression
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
  const payload = `${CACHE_KEY_SALT}:${passphrase}`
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

function buildAad(version: 1 | 2, compression?: PayloadCompression): Uint8Array<ArrayBuffer> {
  const aadText =
    version === LEGACY_ENCRYPTED_PROGRESS_VERSION
      ? `${ENCRYPTED_PROGRESS_FORMAT}:v1`
      : `${ENCRYPTED_PROGRESS_FORMAT}:v2:${compression ?? 'none'}`
  const encoded = new TextEncoder().encode(aadText)
  const buf = new ArrayBuffer(encoded.byteLength)
  new Uint8Array(buf).set(encoded)
  return new Uint8Array(buf)
}

function supportsGzipStreams(): boolean {
  return typeof CompressionStream === 'function'
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(totalBytes))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function gzipBytes(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new CompressionStream('gzip')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()

  const writePromise = (async () => {
    await writer.write(input)
    await writer.close()
  })()

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  const readPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value)
        totalBytes += value.byteLength
      }
    }
  })()

  const results = await Promise.allSettled([readPromise, writePromise])
  if (results[0].status === 'rejected') throw results[0].reason
  if (results[1].status === 'rejected') throw results[1].reason
  return concatChunks(chunks, totalBytes)
}

async function gunzipBytesWithLimit(
  input: Uint8Array<ArrayBuffer>,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream !== 'function') {
    const { gunzipWithLimit } = await import('./gunzip')
    return gunzipWithLimit(input, maxBytes)
  }
  const stream = new DecompressionStream('gzip')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()

  const writePromise = (async () => {
    await writer.write(input)
    await writer.close()
  })()

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  const readPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel('Decompressed payload exceeds size limit').catch(() => {})
          await writer.abort('Decompressed payload exceeds size limit').catch(() => {})
          throw new Error('远端同步数据解压后体积超出安全限制')
        }
        chunks.push(value)
      }
    }
  })()

  const results = await Promise.allSettled([readPromise, writePromise])
  if (results[0].status === 'rejected') {
    throw results[0].reason instanceof Error ? results[0].reason : new Error('远端压缩数据损坏，无法解压')
  }
  if (results[1].status === 'rejected') {
    throw results[1].reason instanceof Error ? results[1].reason : new Error('远端压缩数据损坏，无法解压')
  }
  return concatChunks(chunks, totalBytes)
}

export function isEncryptedEnvelope(raw: unknown): raw is EncryptedProgressEnvelope {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  const versionValid =
    (obj.version === LEGACY_ENCRYPTED_PROGRESS_VERSION && obj.compression === undefined) ||
    (obj.version === ENCRYPTED_PROGRESS_VERSION && (obj.compression === 'gzip' || obj.compression === 'none'))

  return (
    obj.format === ENCRYPTED_PROGRESS_FORMAT &&
    versionValid &&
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
 * (with automatic gzip payload compression on v2 envelopes) before leaving the browser.
 */
export async function encryptProgress(
  progress: SyncableProgress,
  passphrase: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
  options?: EncryptProgressOptions,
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

  const encoded = new TextEncoder().encode(JSON.stringify(progress))
  if (encoded.byteLength > MAX_ENCRYPT_PLAINTEXT_BYTES) {
    throw new Error(
      `待加密同步数据明文体积（${formatByteSize(encoded.byteLength)}）超出安全上限（24 MB），请先在「设置 → 历史轮次归档与保留」导出归档并精简早期记录后再同步`,
    )
  }
  const rawBytes = new Uint8Array(new ArrayBuffer(encoded.byteLength))
  rawBytes.set(encoded)

  const compressionMode = options?.compression ?? 'auto'
  let version: 1 | 2 = LEGACY_ENCRYPTED_PROGRESS_VERSION
  let compression: PayloadCompression | undefined
  let plaintext: Uint8Array<ArrayBuffer> = rawBytes

  if (compressionMode === 'gzip') {
    if (!supportsGzipStreams()) {
      throw new Error('当前环境不支持 Gzip 压缩')
    }
    plaintext = await gzipBytes(rawBytes)
    version = ENCRYPTED_PROGRESS_VERSION
    compression = 'gzip'
  } else if (compressionMode === 'auto' && supportsGzipStreams() && rawBytes.byteLength >= AUTO_COMPRESS_MIN_BYTES) {
    const compressed = await gzipBytes(rawBytes)
    if (compressed.byteLength < rawBytes.byteLength) {
      plaintext = compressed
      version = ENCRYPTED_PROGRESS_VERSION
      compression = 'gzip'
    }
  }

  const key = await deriveAesKeyFromRawPassphrase(normalizedPassphrase, salt, iterations, 'encrypt')
  const encryptedBuf = await cryptoObj.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: buildAad(version, compression),
    },
    key,
    plaintext,
  )

  return {
    format: ENCRYPTED_PROGRESS_FORMAT,
    version,
    ...(version === ENCRYPTED_PROGRESS_VERSION ? { compression } : {}),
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
 * Decrypts a remote EncryptedProgressEnvelope (v1 plain or v2 compressed), validates the
 * snapshot, and returns the full sanitization report including dropped record counts.
 */
export async function decryptProgressWithReport(
  envelope: EncryptedProgressEnvelope,
  passphrase: string,
): Promise<SanitizeReport> {
  const normalizedPassphrase = assertValidPassphrase(passphrase)
  if (!isEncryptedEnvelope(envelope)) {
    throw new Error('远端加密数据格式无效')
  }
  if (envelope.iterations < MIN_ITERATIONS || envelope.iterations > MAX_ITERATIONS) {
    throw new Error('远端加密参数超出安全范围')
  }

  const cleanedSaltLen = envelope.salt.replace(/\s+/g, '').length
  const cleanedIvLen = envelope.iv.replace(/\s+/g, '').length
  if (cleanedSaltLen === 0 || cleanedSaltLen > 24 || cleanedIvLen === 0 || cleanedIvLen > 16) {
    throw new Error('远端加密数据参数长度异常或密文已损坏')
  }
  const isGzipped = envelope.version === ENCRYPTED_PROGRESS_VERSION && envelope.compression === 'gzip'
  const cleanedCiphertextLen = envelope.ciphertext.replace(/\s+/g, '').length
  const maxCiphertextB64Chars = isGzipped ? MAX_ENCRYPTED_ENVELOPE_B64_CHARS : MAX_UNCOMPRESSED_CIPHERTEXT_B64_CHARS
  if (cleanedCiphertextLen > maxCiphertextB64Chars) {
    throw new Error('远端同步数据体积超出安全限制')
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
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || ciphertext.byteLength < AES_GCM_TAG_BYTES) {
    throw new Error('远端加密数据参数长度异常或密文已损坏')
  }
  const maxCiphertextBytes = isGzipped ? MAX_ENCRYPTED_ENVELOPE_BYTES : MAX_UNCOMPRESSED_CIPHERTEXT_BYTES
  if (ciphertext.byteLength > maxCiphertextBytes) {
    throw new Error('远端同步数据体积超出安全限制')
  }

  const tryDecrypt = async (candidate: string): Promise<ArrayBuffer> => {
    const key = await deriveAesKeyFromRawPassphrase(candidate, salt, envelope.iterations, 'decrypt')
    return cryptoObj.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: buildAad(envelope.version, envelope.compression),
      },
      key,
      ciphertext,
    )
  }

  let decryptedBuf: ArrayBuffer | undefined
  const passphrases = new Set([normalizedPassphrase])
  if (envelope.version === 1 && typeof passphrase === 'string') {
    passphrases.add(passphrase)
    passphrases.add(passphrase.trim())
  }
  for (const candidate of passphrases) {
    try {
      decryptedBuf = await tryDecrypt(candidate)
      break
    } catch {
      // Older v1 writers derived the key from the original string.
    }
  }
  if (!decryptedBuf) throw new Error('同步加密口令错误或远端密文已损坏，请核对加密口令')

  try {
    const decryptedBytes = new Uint8Array(decryptedBuf)
    if (!isGzipped && decryptedBytes.byteLength > MAX_DECOMPRESSED_BYTES) {
      throw new Error('远端同步数据体积超出安全限制')
    }
    const plainBytes = isGzipped ? await gunzipBytesWithLimit(decryptedBytes, MAX_DECOMPRESSED_BYTES) : decryptedBytes
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(plainBytes)
    return sanitizeProgressWithReport(JSON.parse(jsonText))
  } catch (err) {
    if (err instanceof Error && (err.message.includes('安全限制') || err.message.includes('不支持 Gzip'))) {
      throw err
    }
    throw new Error('同步解密成功但数据格式损坏', { cause: err })
  }
}

/**
 * Decrypts a remote EncryptedProgressEnvelope (v1 plain or v2 compressed) and validates the snapshot.
 */
export async function decryptProgress(
  envelope: EncryptedProgressEnvelope,
  passphrase: string,
): Promise<SyncableProgress> {
  return (await decryptProgressWithReport(envelope, passphrase)).progress
}
