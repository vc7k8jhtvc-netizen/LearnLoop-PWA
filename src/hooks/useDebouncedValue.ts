import { useEffect, useState } from 'preact/hooks'

/**
 * Returns `value` after it has stayed unchanged for `delayMs`. Blank strings apply
 * immediately so clearing a search box never feels laggy.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    if (typeof value === 'string' && !value.trim()) {
      setDebounced(value)
      return
    }
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  // Blank values apply during render so dependent DOM (e.g. unfiltered lecture sections)
  // exists in the same frame as the cleared input, letting scrollIntoView find targets.
  if (typeof value === 'string' && !value.trim()) return value
  return debounced
}
