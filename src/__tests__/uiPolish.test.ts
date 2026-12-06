import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const STYLES_DIR = path.join(ROOT, 'src/styles')
const read = (rel: string) => fsSync.readFileSync(path.join(ROOT, rel), 'utf8')

function extractTopLevelSelectors(css: string): string[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let depth = 0
  let buf = ''
  const selectors: string[] = []
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (ch === '{') {
      if (depth === 0) {
        const sel = buf.trim()
        if (sel && !sel.startsWith('@')) {
          selectors.push(sel.replace(/\s+/g, ' '))
        }
        buf = ''
      }
      depth += 1
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
      if (depth === 0) buf = ''
    } else if (depth === 0) {
      buf += ch
    }
  }
  return selectors
}

describe('UI polish and CSS integrity guards', () => {
  const cssFiles = fsSync
    .readdirSync(STYLES_DIR)
    .filter((file) => file.endsWith('.css'))
    .map((file) => ({
      name: file,
      text: fsSync.readFileSync(path.join(STYLES_DIR, file), 'utf8'),
    }))

  it('defines every CSS custom property referenced in src/styles/*.css (except runtime inline vars)', () => {
    const runtimeVars = new Set(['--explanation-table-columns', '--subject-cols'])
    const defined = new Set<string>()
    const used = new Map<string, string[]>()

    for (const file of cssFiles) {
      const lines = file.text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        for (const match of line.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
          defined.add(match[1])
        }
        for (const match of line.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
          const name = match[1]
          const refs = used.get(name) ?? []
          refs.push(`${file.name}:${i + 1}`)
          used.set(name, refs)
        }
      }
    }

    const missing: Record<string, string[]> = {}
    for (const [name, refs] of used.entries()) {
      if (!defined.has(name) && !runtimeVars.has(name)) {
        missing[name] = refs
      }
    }
    expect(missing).toEqual({})
  })

  it('has zero duplicate top-level selectors within or across stylesheet modules', () => {
    const globalSeen = new Map<string, string[]>()
    for (const file of cssFiles) {
      const localSeen = new Map<string, number>()
      for (const sel of extractTopLevelSelectors(file.text)) {
        localSeen.set(sel, (localSeen.get(sel) ?? 0) + 1)
        const files = globalSeen.get(sel) ?? []
        files.push(file.name)
        globalSeen.set(sel, files)
      }
      const localDups = Array.from(localSeen.entries()).filter(([, count]) => count > 1)
      expect(localDups, `Duplicate top-level selectors in ${file.name}`).toEqual([])
    }
    const crossDups = Array.from(globalSeen.entries()).filter(([, files]) => files.length > 1)
    expect(crossDups, 'Duplicate top-level selectors across CSS modules').toEqual([])
  })

  it('uses dynamic --subject-cols grid in HomeView and .subjectSegment instead of hardcoded 2 columns', () => {
    const homeTsx = read('src/components/HomeView.tsx')
    const homeCss = read('src/styles/home.css')
    expect(homeTsx).toContain("'--subject-cols'")
    expect(homeTsx).toContain('{sub.shortName}')
    const segBlock = homeCss.match(/\.subjectSegment\s*\{[^}]*\}/)?.[0] ?? ''
    expect(segBlock).toContain('repeat(var(--subject-cols, 3), minmax(0, 1fr))')
    expect(segBlock).not.toContain('repeat(2,')
  })

  it('keeps .paperCard flat inside .paperListCard while preserving reduced-transparency fallback', () => {
    const homeCss = read('src/styles/home.css')
    const responsiveCss = read('src/styles/responsive.css')
    const paperCardBlock = homeCss.match(/\.paperCard\s*\{[^}]*\}/)?.[0] ?? ''
    expect(paperCardBlock).toBeTruthy()
    expect(paperCardBlock).not.toContain('border-radius')
    expect(paperCardBlock).not.toContain('box-shadow')
    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.paperCard/)
  })

  it('gives .bankHeaderCard flex-column gap and unifies .kpToolbar/.kpList elevated cards', () => {
    const homeCss = read('src/styles/home.css')
    const responsiveCss = read('src/styles/responsive.css')

    const bankBlock = homeCss.match(/\.bankHeaderCard\s*\{[^}]*\}/)?.[0] ?? ''
    expect(bankBlock).toContain('display: flex')
    expect(bankBlock).toContain('flex-direction: column')
    expect(bankBlock).toContain('gap:')

    const kpToolbarBlock = homeCss.match(/\.kpToolbar\s*\{[^}]*\}/)?.[0] ?? ''
    expect(kpToolbarBlock).toContain('var(--surface-elevated)')
    expect(kpToolbarBlock).toContain('var(--shadow-card)')

    const kpListBlock = homeCss.match(/\.kpList\s*\{[^}]*\}/)?.[0] ?? ''
    expect(kpListBlock).toContain('var(--surface-elevated)')
    expect(kpListBlock).toContain('var(--shadow-card)')
    expect(kpListBlock).toContain('overflow: hidden')

    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.kpToolbar/)
    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.kpList/)
  })

  it('aligns .kpMetaChip.adaptive.due color tokens with omission semantics', () => {
    const homeCss = read('src/styles/home.css')
    const dueBlock = homeCss.match(/\.kpMetaChip\.adaptive\.due\s*\{[^}]*\}/)?.[0] ?? ''
    expect(dueBlock).toContain('var(--omission)')
    expect(dueBlock).toContain('var(--omission-border)')
    expect(dueBlock).toContain('var(--omission-bg)')
    expect(dueBlock).not.toContain('var(--seal)')
  })

  it('preserves accessible desktop sidePane toggle naming and smart default visibility', () => {
    const header = read('src/components/practice/PracticeHeaderBar.tsx')
    const practiceView = read('src/components/PracticeView.tsx')
    expect(header).toContain("sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'")
    expect(header).toContain('答题卡与笔记</span>')
    expect(practiceView).toContain('sidePanePref ?? !activeCaseMaterial')
    expect(practiceView).toContain('sidePaneOverlayBackdrop')
  })

  it('keeps entrance animations transform-only without opacity animations', () => {
    const baseCss = read('src/styles/base.css')
    const practiceCss = read('src/styles/practice.css')
    const lectureCss = read('src/styles/lecture.css')
    for (const [label, css, name] of [
      ['base.css', baseCss, 'dialogRise'],
      ['practice.css', practiceCss, 'sheetSlideUp'],
      ['lecture.css', lectureCss, 'drawerSlideIn'],
    ] as const) {
      const kf = css.match(new RegExp(`@keyframes ${name}\\s*\\{[\\s\\S]*?\\}\\s*\\}`))?.[0] ?? ''
      expect(kf, `${label} missing @keyframes ${name}`).toBeTruthy()
      expect(kf, `${label} ${name} must not animate opacity`).not.toContain('opacity')
    }
  })

  it('keeps .summaryTile.accent card surface unified with standard tiles while retaining numeric highlight', () => {
    const settingsCss = read('src/styles/settings.css')
    const responsiveCss = read('src/styles/responsive.css')

    expect(settingsCss).not.toMatch(/\.summaryTile\.accent\s*\{/)
    const accentValBlock = settingsCss.match(/\.summaryTile\.accent\s+\.summaryTileValue\s*\{[^}]*\}/)?.[0] ?? ''
    expect(accentValBlock).toContain('var(--brand)')
    const passValBlock = settingsCss.match(/\.summaryTile\.pass\s+\.summaryTileValue\s*\{[^}]*\}/)?.[0] ?? ''
    expect(passValBlock).toContain('var(--correct)')

    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.summaryTile,/)
    expect(responsiveCss).not.toContain('.summaryTile:not(.accent)')
  })

  it('renders HistorySummaryDashboard decorative SVGs safely, includes 60% threshold marker, and adds trend area fill', () => {
    const dashboard = read('src/components/history/HistorySummaryDashboard.tsx')
    const diagnosticsPanel = read('src/components/history/HistoryDiagnosticsPanel.tsx')
    const settingsCss = read('src/styles/settings.css')

    expect(dashboard).toContain('className="summaryGaugeSvg" viewBox="0 0 144 96" aria-hidden="true"')
    expect(dashboard).toContain('className="summarySparkSvg" viewBox="0 0 160 44" aria-hidden="true"')
    expect(dashboard).toContain('markerPct={60}')
    expect(dashboard).toContain('className="summaryTile accent"')
    expect(dashboard).toContain('className="summaryTile pass"')
    expect(settingsCss).not.toMatch(/\.summaryTile\.accent\s*\{/)
    expect(diagnosticsPanel).toContain('className="trendAreaFill"')
    expect(settingsCss).toContain('.trendAreaFill')
  })
})
