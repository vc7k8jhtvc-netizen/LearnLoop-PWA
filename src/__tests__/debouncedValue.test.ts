import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { type MiniDomHandle, installMiniDom, renderHook } from './helpers/miniDom'

describe('useDebouncedValue', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.useRealTimers()
    dom.teardown()
  })

  it('applies blank values during render so lecture section navigation works immediately after clearing search', () => {
    vi.useFakeTimers()
    const { result, rerender, unmount } = renderHook(
      (query: string) => useDebouncedValue<string>(query, 130),
      '' as string,
      dom,
    )
    expect(result.current).toBe('')

    rerender('压力机')
    expect(result.current).toBe('')
    vi.advanceTimersByTime(130)
    expect(result.current).toBe('压力机')

    rerender('压力机 安全')
    expect(result.current).toBe('压力机')

    // Clearing the search applies synchronously on the next render (issue #42 P3-13)
    // so unfiltered sections exist in the same frame and scrollIntoView can find them.
    rerender('')
    expect(result.current).toBe('')
    vi.advanceTimersByTime(130)
    expect(result.current).toBe('')
    unmount()
  })
})
