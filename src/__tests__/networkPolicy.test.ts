import { afterEach, describe, expect, it, vi } from 'vitest'
import { shouldAutoPrecacheBulkAssets } from '../lib/networkPolicy'

describe('networkPolicy bulk precache decisions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps mobile first visits light when Network Information API is unavailable', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })
    expect(shouldAutoPrecacheBulkAssets()).toBe(false)

    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
    expect(shouldAutoPrecacheBulkAssets()).toBe(true)
  })

  it('allows only fast non-saving non-cellular connections', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone)',
      connection: { saveData: false, type: 'wifi', effectiveType: '4g' },
    })
    expect(shouldAutoPrecacheBulkAssets()).toBe(true)

    for (const connection of [
      { saveData: true, type: 'wifi', effectiveType: '4g' },
      { saveData: false, type: 'cellular', effectiveType: '4g' },
      { saveData: false, type: 'none', effectiveType: '4g' },
      { saveData: false, type: 'wifi', effectiveType: 'slow-2g' },
      { saveData: false, type: 'wifi', effectiveType: '2g' },
      { saveData: false, type: 'wifi', effectiveType: '3g' },
    ]) {
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0', connection })
      expect(shouldAutoPrecacheBulkAssets()).toBe(false)
    }
  })
})
