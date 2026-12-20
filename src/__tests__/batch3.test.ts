import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatBeijingShortDate } from '../components/history/HistoryDiagnosticsPanel'
import { readCssBundle } from './helpers/readCssBundle'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) =>
  rel.endsWith('.css') ? readCssBundle(rel) : fsSync.readFileSync(path.join(ROOT, rel), 'utf8')

describe('Issue #15 Batch 3 accessibility and engineering guards', () => {
  it('formats chart dates in UTC+8 and applies extra top padding to labels', () => {
    const ts = Date.UTC(2026, 11, 2, 16, 30)
    expect(formatBeijingShortDate(ts)).toBe('12/3')
    expect(read('src/components/history/TrendChartCard.tsx')).toContain('const padT = 34')
  })

  it('uses accessible lecture close, focus visibility, and moderate axe gate', () => {
    expect(read('src/components/LectureDrawer.tsx')).toContain('iconToolBtn sm lectureCloseBtn')
    const focusTrap = read('src/hooks/useFocusTrap.ts')
    expect(focusTrap).toContain('getClientRects()')
    expect(focusTrap).toContain('e.isComposing')
    expect(read('e2e/helpers.ts')).toContain('const violations = results.violations')
  })

  it('keeps Safari backdrop fallbacks, lightbox bounds, touch targets, and narrow practice header compact', () => {
    expect(read('src/styles/lecture.css')).toContain('-webkit-backdrop-filter: blur(14px) saturate(120%)')
    expect(read('src/styles/shared-content.css')).toContain(
      'max-height: calc(100vh - 96px - var(--safe-top) - var(--safe-bottom))',
    )
    expect(read('src/styles/settings.css')).toContain('min-height: 44px')
    expect(read('src/styles/practice.css')).toContain('@media (max-width: 440px)')
    expect(read('src/styles/home-bank.css')).toContain('.bankHeaderCard')
  })

  it('provides alt text for every explanation image and validates linked lecture questions', () => {
    for (const file of ['fire_technical.json', 'fire_comprehensive.json']) {
      const json = JSON.parse(read(`public/data/${file}`)) as {
        questions: Array<{
          sourceLabel: string
          explanationImagePaths?: string[]
          explanationImageAltTexts?: string[]
        }>
      }
      for (const q of json.questions) {
        const paths = q.explanationImagePaths ?? []
        if (paths.length === 0) continue
        expect(q.explanationImageAltTexts?.length, q.sourceLabel).toBe(paths.length)
        expect(q.explanationImageAltTexts?.every((alt) => alt.trim().length > 0)).toBe(true)
      }
    }
    expect(read('scripts/sync-manifest.mjs')).toContain('linkedQuestionId')
    expect(read('scripts/e2e-https-server.mjs')).toContain("'.jpg': 'image/jpeg'")
    expect(read('.gitignore')).toContain('coverage/')
  })
})
