const BEIJING_OFFSET_MS = 8 * 3600 * 1000

function toBeijingDate(ms: number): Date {
  return new Date(ms + BEIJING_OFFSET_MS)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function beijingDayKey(ms: number): string {
  return toBeijingDate(ms).toISOString().split('T')[0]
}

export function formatBeijingDateTime(ms: number): string {
  const d = toBeijingDate(ms)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

export function formatBeijingTimestamp(ms: number): string {
  const d = toBeijingDate(ms)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} UTC+8`
}

export function formatBeijingFileStamp(ms = Date.now()): string {
  const d = toBeijingDate(ms)
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`
}
