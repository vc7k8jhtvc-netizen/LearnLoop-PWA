import { describe, expect, it } from 'vitest'
import { resolveReviewTimerDelayMs } from '../hooks/useReviewRefreshClock'

describe('review refresh clock', () => {
  it('uses live wall-clock time when a stale stats timestamp is passed to the review timer', () => {
    const next = Date.now() + 1000
    const delay = resolveReviewTimerDelayMs(next, 0)
    expect(delay).not.toBeNull()
    expect(delay!).toBeGreaterThan(0)
    expect(delay!).toBeLessThanOrEqual(1050)
  })
})
