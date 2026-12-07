import type { SyncableProgress } from '../types'

export const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024
export const SYNC_PAYLOAD_WARN_BYTES = 8 * 1024 * 1024
export const MAX_ENCRYPT_PLAINTEXT_BYTES = 24 * 1024 * 1024
export const MAX_ENCRYPTED_ENVELOPE_BYTES = 16 * 1024 * 1024
export const MAX_ENCRYPTED_ENVELOPE_B64_CHARS = Math.ceil(MAX_ENCRYPTED_ENVELOPE_BYTES / 3) * 4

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
