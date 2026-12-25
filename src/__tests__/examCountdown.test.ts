import { describe, expect, it } from 'vitest'
import { getExamCountdown, getNextBeijingMidnightDelayMs } from '../lib/examCountdown'

describe('exam countdown', () => {
  it('counts Beijing calendar days until the exam', () => {
    expect(getExamCountdown(Date.parse('2026-12-17T16:00:00.000Z'))).toMatchObject({
      phase: 'upcoming',
      daysRemaining: 310,
      targetDateLabel: '2027 年 10 月 24 日',
    })
    expect(getExamCountdown(Date.parse('2026-12-18T15:59:59.999Z'))).toMatchObject({
      phase: 'upcoming',
      daysRemaining: 310,
    })
  })

  it('switches from today to started at Beijing midnight', () => {
    expect(getExamCountdown(Date.parse('2027-10-23T16:00:00.000Z'))).toMatchObject({
      phase: 'today',
      daysRemaining: 0,
      daysElapsed: 0,
    })
    expect(getExamCountdown(Date.parse('2027-10-24T15:59:59.999Z'))).toMatchObject({
      phase: 'today',
    })
    expect(getExamCountdown(Date.parse('2027-10-24T16:00:00.000Z'))).toMatchObject({
      phase: 'started',
      daysRemaining: 0,
      daysElapsed: 1,
    })
  })

  it('schedules the refresh just after the next Beijing calendar day starts', () => {
    expect(getNextBeijingMidnightDelayMs(Date.parse('2026-12-18T15:59:59.000Z'))).toBe(1_100)
    expect(getNextBeijingMidnightDelayMs(Date.parse('2026-12-18T16:00:00.000Z'))).toBe(86_400_100)
  })
})
