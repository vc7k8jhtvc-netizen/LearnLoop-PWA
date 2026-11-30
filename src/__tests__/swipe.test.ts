import { describe, expect, it } from 'vitest'
import { evaluateHorizontalSwipe } from '../lib/swipe'

describe('evaluateHorizontalSwipe', () => {
  it('detects left (next) and right (prev) horizontal swipes', () => {
    expect(evaluateHorizontalSwipe({ dx: -120, dy: 15, durationMs: 240 })).toBe('next')
    expect(evaluateHorizontalSwipe({ dx: 95, dy: -20, durationMs: 180 })).toBe('prev')
  })

  it('rejects short drags, slow drags, and vertical scrolls', () => {
    expect(evaluateHorizontalSwipe({ dx: -40, dy: 0, durationMs: 150 })).toBeNull()
    expect(evaluateHorizontalSwipe({ dx: 120, dy: 0, durationMs: 900 })).toBeNull()
    expect(evaluateHorizontalSwipe({ dx: -80, dy: 70, durationMs: 200 })).toBeNull()
    expect(evaluateHorizontalSwipe({ dx: 10, dy: -180, durationMs: 250 })).toBeNull()
  })
})
