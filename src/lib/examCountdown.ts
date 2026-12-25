import { beijingDayKey } from './dateTime'

export const EXAM_START_YEAR = 2027
export const EXAM_START_MONTH = 10
export const EXAM_START_DAY = 24
export const EXAM_START_DATE_LABEL = '2027 年 10 月 24 日'

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const EXAM_START_UTC_DAY_MS = Date.UTC(EXAM_START_YEAR, EXAM_START_MONTH - 1, EXAM_START_DAY)

export type ExamCountdownPhase = 'upcoming' | 'today' | 'started'

export interface ExamCountdownInfo {
  phase: ExamCountdownPhase
  daysRemaining: number
  daysElapsed: number
  targetDateLabel: string
}

/**
 * Counts Beijing calendar-day boundaries rather than elapsed 24-hour blocks so
 * the homepage always matches the local exam date, regardless of device timezone.
 */
export function getExamCountdown(nowMs = Date.now()): ExamCountdownInfo {
  const [year, month, day] = beijingDayKey(nowMs)
    .split('-')
    .map((part) => Number(part))
  const todayUtcDayMs = Date.UTC(year, month - 1, day)
  const dayDelta = Math.round((EXAM_START_UTC_DAY_MS - todayUtcDayMs) / DAY_MS)

  if (dayDelta > 0) {
    return {
      phase: 'upcoming',
      daysRemaining: dayDelta,
      daysElapsed: 0,
      targetDateLabel: EXAM_START_DATE_LABEL,
    }
  }
  if (dayDelta === 0) {
    return {
      phase: 'today',
      daysRemaining: 0,
      daysElapsed: 0,
      targetDateLabel: EXAM_START_DATE_LABEL,
    }
  }
  return {
    phase: 'started',
    daysRemaining: 0,
    daysElapsed: Math.abs(dayDelta),
    targetDateLabel: EXAM_START_DATE_LABEL,
  }
}

/** Returns a safe delay until just after the next Beijing calendar day starts. */
export function getNextBeijingMidnightDelayMs(nowMs = Date.now()): number {
  const shiftedMs = nowMs + BEIJING_OFFSET_MS
  const sinceMidnightMs = ((shiftedMs % DAY_MS) + DAY_MS) % DAY_MS
  return Math.max(1_000, DAY_MS - sinceMidnightMs + 100)
}
