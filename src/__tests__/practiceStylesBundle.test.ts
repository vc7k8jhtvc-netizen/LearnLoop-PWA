import { describe, expect, it } from 'vitest'
import { readCssBundle } from './helpers/readCssBundle'

describe('practice eager style bundle (issue #42 P3-14)', () => {
  it('ships question-grid case grouping and pending styles with practice.css', () => {
    const eager = readCssBundle('src/styles/practice.css')
    for (const selector of [
      '.qGridCaseGroups',
      '.qGridCaseGroup',
      '.qGridCaseHeader',
      '.qGridCaseKind',
      '.qGridCaseTitle',
      '.qGridBtn.pending',
    ]) {
      expect(eager).toContain(selector)
    }
    const lazyCase = readCssBundle('src/styles/practice-case.css')
    expect(lazyCase).not.toContain('.qGridCaseHeader')
  })
})
