export const SWIPE_MIN_DISTANCE_PX = 64
export const SWIPE_MAX_DURATION_MS = 700
export const SWIPE_HORIZONTAL_RATIO = 1.5
export const SWIPE_MIN_SLOW_VELOCITY_PX_PER_MS = 0.18
export const SWIPE_LONG_DISTANCE_PX = 100

/**
 * Evaluates a completed touch gesture to decide whether it represents a deliberate
 * horizontal question navigation swipe ('next' on left swipe, 'prev' on right swipe).
 */
export function evaluateHorizontalSwipe(input: {
  dx: number
  dy: number
  durationMs: number
}): 'next' | 'prev' | null {
  const { dx, dy, durationMs } = input
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(durationMs)) {
    return null
  }
  if (durationMs < 0 || durationMs > SWIPE_MAX_DURATION_MS) {
    return null
  }
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < SWIPE_MIN_DISTANCE_PX) return null
  if (absX < absY * SWIPE_HORIZONTAL_RATIO) return null
  if (
    durationMs > 350 &&
    absX < SWIPE_LONG_DISTANCE_PX &&
    absX / durationMs < SWIPE_MIN_SLOW_VELOCITY_PX_PER_MS
  ) {
    return null
  }
  return dx < 0 ? 'next' : 'prev'
}
