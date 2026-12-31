import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeHeroTelemetry } from '../components/home/LearningHeroCard'
import { computeQuestionGridCounts } from '../components/practice/QuestionGridPanel'
import { readCssBundle } from './helpers/readCssBundle'

const ROOT = path.resolve(__dirname, '../..')
const STYLES_DIR = path.join(ROOT, 'src/styles')
const read = (rel: string) =>
  rel.endsWith('.css') ? readCssBundle(rel) : fsSync.readFileSync(path.join(ROOT, rel), 'utf8')

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? ''
}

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
    const runtimeVars = new Set(['--explanation-table-columns', '--subject-cols', '--vv-offset-top'])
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
    const annualCss = read('src/styles/home-annual.css')
    const paperCardBlock = annualCss.match(/\.paperCard\s*\{[^}]*\}/)?.[0] ?? ''
    expect(paperCardBlock).toBeTruthy()
    expect(paperCardBlock).not.toContain('border-radius')
    expect(paperCardBlock).not.toContain('box-shadow')
    expect(annualCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.paperCard/)
  })

  it('gives .bankHeaderCard flex-column gap and uses stable opaque surfaces for long KP content', () => {
    const homeCss = read('src/styles/home.css')
    const bankCss = read('src/styles/home-bank.css')
    const responsiveCss = read('src/styles/responsive.css')

    const bankBlock = bankCss.match(/\.bankHeaderCard\s*\{[^}]*\}/)?.[0] ?? ''
    expect(bankBlock).toContain('display: flex')
    expect(bankBlock).toContain('flex-direction: column')
    expect(bankBlock).toContain('gap:')
    expect(bankCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.bankHeaderCard/)

    const kpToolbarBlock = homeCss.match(/\.kpToolbar\s*\{[^}]*\}/)?.[0] ?? ''
    expect(kpToolbarBlock).toContain('var(--surface)')
    expect(kpToolbarBlock).toContain('var(--shadow-card)')

    const kpListBlock = homeCss.match(/\.kpList\s*\{[^}]*\}/)?.[0] ?? ''
    expect(kpListBlock).toContain('var(--surface)')
    expect(kpListBlock).toContain('var(--shadow-card)')
    // Keep the list unclipped so sticky chapter/part headings can pin to the viewport.
    expect(kpListBlock).toContain('overflow: visible')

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
    const practiceUiState = read('src/components/practice/usePracticeUiState.ts')
    const practiceWorkspace = read('src/components/practice/PracticeWorkspace.tsx')
    expect(header).toContain("sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'")
    expect(header).toContain('答题卡与笔记</span>')
    expect(practiceView).toContain('sidePanePref ?? !activeCaseMaterial')
    expect(practiceUiState).toContain('handleCloseSidePane')
    expect(practiceWorkspace).toContain('sidePaneOverlayBackdrop')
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
    const historyCss = read('src/styles/history.css')
    const responsiveCss = read('src/styles/responsive.css')

    expect(historyCss).not.toMatch(/\.summaryTile\.accent\s*\{/)
    const accentValBlock = historyCss.match(/\.summaryTile\.accent\s+\.summaryTileValue\s*\{[^}]*\}/)?.[0] ?? ''
    expect(accentValBlock).toContain('var(--brand)')
    const passValBlock = historyCss.match(/\.summaryTile\.pass\s+\.summaryTileValue\s*\{[^}]*\}/)?.[0] ?? ''
    expect(passValBlock).toContain('var(--correct)')

    expect(historyCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.summaryTile,/)
    expect(historyCss).not.toContain('.summaryTile:not(.accent)')
    expect(responsiveCss).not.toContain('.summaryTile:not(.accent)')
  })

  it('renders HistorySummaryDashboard decorative SVGs safely, includes 60% threshold marker, and adds trend area fill', () => {
    const dashboard = read('src/components/history/HistorySummaryDashboard.tsx')
    const trendCard = read('src/components/history/TrendChartCard.tsx')
    const historyCss = read('src/styles/history.css')

    expect(dashboard).toContain('className="summaryGaugeSvg" viewBox="0 0 144 96" aria-hidden="true"')
    expect(dashboard).toContain('className="summarySparkSvg" viewBox="0 0 160 44" aria-hidden="true"')
    expect(dashboard).toContain('markerPct={60}')
    expect(dashboard).toContain('className="summaryTile accent"')
    expect(dashboard).toContain("summary.passedCount > 0 ? ' pass' : ''")
    expect(historyCss).not.toMatch(/\.summaryTile\.accent\s*\{/)
    expect(trendCard).toContain('className="trendAreaFill"')
    expect(historyCss).toContain('.trendAreaFill')
  })

  it('computes bounded hero telemetry ratios across normal, cleared, zero, and clamped states', () => {
    expect(
      computeHeroTelemetry({
        total: 600,
        answered: 128,
        correctLatest: 89,
        wrongLatest: 39,
        accuracy: 70,
        pct: 21,
      }),
    ).toEqual({
      totalPool: 600,
      remainingCount: 472,
      clampedPct: 21,
      clampedAccuracy: 70,
      correctBankPct: 14.8,
      wrongBankPct: 6.5,
      wrongRatioPct: 30,
      allWrongCleared: false,
    })

    expect(
      computeHeroTelemetry(
        {
          total: 0,
          answered: 0,
          correctLatest: 0,
          wrongLatest: 0,
          accuracy: 0,
          pct: 0,
        },
        247,
      ),
    ).toEqual({
      totalPool: 247,
      remainingCount: 247,
      clampedPct: 0,
      clampedAccuracy: 0,
      correctBankPct: 0,
      wrongBankPct: 0,
      wrongRatioPct: 0,
      allWrongCleared: false,
    })

    expect(
      computeHeroTelemetry({
        total: 100,
        answered: 120,
        correctLatest: 120,
        wrongLatest: 0,
        accuracy: 105,
        pct: 120,
      }),
    ).toEqual({
      totalPool: 100,
      remainingCount: 0,
      clampedPct: 100,
      clampedAccuracy: 100,
      correctBankPct: 100,
      wrongBankPct: 0,
      wrongRatioPct: 0,
      allWrongCleared: true,
    })
  })

  it('renders Scheme A dual concentric hero rings, pill legend, and threshold meters without breaking hooks', () => {
    const heroTsx = read('src/components/home/LearningHeroCard.tsx')
    const homeCss = read('src/styles/home.css')

    expect(heroTsx).toContain('className="heroDualRingSvg" viewBox="0 0 132 132" aria-hidden="true"')
    expect(heroTsx).toContain('heroCoverageFill')
    expect(heroTsx).toContain('heroAccuracyFill')
    expect(heroTsx).toContain('heroRingPill')
    expect(heroTsx).toContain('heroMeterPassTick')
    expect(heroTsx).toContain('className="heroFocus"')
    expect(heroTsx).toContain("className={`heroOverview${mobileOverviewOpen ? ' mobileOpen' : ''}`}")
    expect(heroTsx).toContain('className="heroStatBox wrong clickable"')
    expect(homeCss).toContain('.heroMeterPassTick')
    expect(homeCss).toContain('.heroDualRingSvg')
  })

  it('keeps mobile KP browsing compact with overview disclosure and chapter accordions', () => {
    const heroTsx = read('src/components/home/LearningHeroCard.tsx')
    const kpTsx = read('src/components/home/KnowledgePointsTab.tsx')
    const kpControlsTsx = read('src/components/home/KnowledgePointControls.tsx')
    const kpChapterTsx = read('src/components/home/KnowledgePointChapterList.tsx')
    const homeCss = read('src/styles/home.css')
    const responsiveCss = read('src/styles/responsive.css')

    expect(heroTsx).toContain('mobileOverviewOpen')
    expect(heroTsx).toContain('className="heroOverviewToggle')
    expect(heroTsx).toContain('aria-controls="hero-overview-details"')
    expect(kpTsx).toContain('isBrowseMode')
    expect(kpTsx).toContain('chapterGroups')
    expect(kpChapterTsx).toContain('kpChapterToggle')
    expect(kpControlsTsx).toContain('kpMobileFilterToggle')
    expect(kpControlsTsx).toContain('kpAdvancedControls')
    expect(kpTsx).toContain('kpLoadMoreBtn')
    expect(kpTsx).toContain('filteredVisibleCount')
    expect(homeCss).toContain('.kpChapterToggle')
    expect(homeCss).toContain('.kpLoadMoreRow')
    expect(homeCss).toContain('.kpMobileFilterToggle')
    expect(responsiveCss).toContain('.heroOverview.mobileOpen .heroOverviewBody')
    expect(responsiveCss).toContain('.kpAdvancedControls.mobileOpen')
  })

  it('keeps the mobile app bar lightweight and aligned with page content', () => {
    const responsiveCss = read('src/styles/responsive.css')
    const start = responsiveCss.indexOf('@media (max-width: 767px)')
    const end = responsiveCss.indexOf('/* ── Mobile Narrow Refinements', start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const mobileShell = responsiveCss.slice(start, end)
    expect(mobileShell).toContain('.topbar {')
    expect(mobileShell).toContain('background: transparent;')
    expect(mobileShell).toContain('backdrop-filter: none;')
    expect(mobileShell).toContain('.topbar::before,')
    expect(mobileShell).toContain('width: 34px;')
    expect(mobileShell).toContain('.topbar .shellToolBtn,')
    expect(mobileShell).toContain('box-shadow: none;')
    expect(mobileShell).toContain('padding: 0 max(2px, var(--safe-right)) 0 max(2px, var(--safe-left));')
  })

  it('keeps 440px mobile review and settings controls reachable', () => {
    const settledTsx = read('src/components/practice/SettledOverviewCard.tsx')
    const practiceCss = read('src/styles/practice.css')
    const settingsCss = read('src/styles/settings.css')
    const sharedContentCss = read('src/styles/shared-content.css')
    const wrongBankTsx = read('src/components/home/WrongBankTab.tsx')

    expect(settledTsx).toContain('mobileCollapsed')
    expect(settledTsx).toContain('展开成绩报告')
    expect(settledTsx).not.toContain('AI 复盘')
    expect(settledTsx).toContain('AI 评分 JSON 回填')
    expect(practiceCss).toContain('.settledOverview.mobileCollapsed .settledOverviewBody')
    expect(settingsCss).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.settingsNav\s*\{[\s\S]*?position: sticky;/)
    expect(sharedContentCss).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.kpLectureQuickBtn/)
    expect(wrongBankTsx).toContain('bankAdvancedToggle')
    expect(wrongBankTsx).toContain('bank-advanced-filters')
  })

  it('keeps lazy image trigger buttons at the 24px minimum target size before images load', () => {
    const sharedContentCss = read('src/styles/shared-content.css')
    for (const selector of ['.stemImageBtn', '.explanationImageBtn']) {
      const rule = cssRule(sharedContentCss, selector)
      expect(rule).toContain('min-width: 24px;')
      expect(rule).toContain('min-height: 24px;')
    }
  })

  it('keeps lecture reader body text readable, mobile chrome compact, and figures thumbnail-sized', () => {
    const lectureCss = read('src/styles/lecture.css')

    expect(cssRule(lectureCss, '.lecturePara')).toContain('calc(15px * var(--reading-scale, 1))')

    const figureRule = cssRule(lectureCss, '.lectureBlockImages .explanationImage')
    expect(figureRule).toContain('max-width: min(100%, 440px)')
    expect(figureRule).toContain('max-height: 280px')

    const compactIdx = lectureCss.indexOf('@media (max-width: 767px)')
    expect(compactIdx).toBeGreaterThan(-1)
    const compactCss = lectureCss.slice(compactIdx)
    expect(compactCss).toMatch(/\.lectureBlockImages \.explanationImage\s*\{[^}]*max-width: min\(100%, 300px\)/)
    expect(compactCss).toMatch(/\.lectureBlockImages \.explanationImage\s*\{[^}]*max-height: 200px/)
    expect(compactCss).toMatch(/\.lectureSheetFooter\s*\{[^}]*flex-wrap: nowrap/)
    expect(compactCss).toMatch(/\.lectureChapterSub\s*\{[^}]*display: none/)
  })

  it('implements optical Liquid Glass bevel rims, spring capsules, and reduced-transparency fallbacks', () => {
    const tokensCss = read('src/styles/tokens.css')
    const baseCss = read('src/styles/base.css')
    const homeCss = read('src/styles/home.css')
    const responsiveCss = read('src/styles/responsive.css')
    const shellTsx = read('src/components/AppShellChrome.tsx')
    const homeTsx = read('src/components/HomeView.tsx')

    for (const token of [
      '--glass-filter:',
      '--glass-optical-base:',
      '--glass-optical-rim:',
      '--glass-optical-shadow:',
      '--ease-spring:',
    ]) {
      expect(tokensCss).toContain(token)
    }

    expect(baseCss).toContain('mask-composite: exclude')
    expect(baseCss).toContain('.bottomTabSpringPill')
    expect(baseCss).toContain('.desktopNavSpringPill')
    expect(homeCss).toContain('.subjectSegment::after')
    expect(homeCss).toContain('.scopeSegmentBar::after')

    // role="tablist" containers use ::after pseudo-elements for sliding capsules so only role="tab" buttons are DOM children
    expect(homeTsx).toContain("'--subject-active': activeSubjectIdx")
    expect(homeTsx).toContain("'--scope-active': activeScopeIdx")
    expect(shellTsx).toContain('handleGlassPointerMove')
    expect(shellTsx).toContain('bottomTabSpringPill')

    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.bottomTabSpringPill/)
    expect(responsiveCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.scopeSegmentBar::after/)
  })

  it('limits Liquid Glass to floating navigation, sheets, and overlays', () => {
    const baseCss = read('src/styles/base.css')
    const historyCss = read('src/styles/history.css')
    const homeCss = read('src/styles/home.css')
    const homeAnnualCss = read('src/styles/home-annual.css')
    const settingsCss = read('src/styles/settings.css')
    const practiceCss = read('src/styles/practice.css')
    const practiceCaseCss = read('src/styles/practice-case.css')
    const sharedCss = read('src/styles/shared-content.css')
    const shellOverlaysCss = read('src/styles/shell-overlays.css')
    const lectureCss = read('src/styles/lecture.css')
    const homeBankCss = read('src/styles/home-bank.css')

    const solidRules: Array<[string, string]> = [
      [baseCss, '.sectionCard'],
      [baseCss, '.desktopNav'],
      [baseCss, '.topbar .shellToolBtn'],
      [baseCss, '.btn'],
      [baseCss, '.pillTab'],
      [baseCss, '.modeSegment'],
      [baseCss, '.chip'],
      [historyCss, '.summaryTile'],
      [historyCss, '.historyCard'],
      [historyCss, '.diagCard'],
      [homeCss, '.subjectSegment'],
      [homeCss, '.heroOverview'],
      [homeCss, '.heroPrefsPanel'],
      [homeCss, '.scopeSegmentBar'],
      [homeCss, '.extraResumeToggle'],
      [homeCss, '.resumeCard'],
      [homeAnnualCss, '.paperListCard'],
      [settingsCss, '.settingsNav'],
      [settingsCss, '.themeChoiceCard'],
      [settingsCss, '.fontScaleCard'],
      [practiceCss, '.practiceBackBtn'],
      [practiceCss, '.questionCard'],
      [practiceCss, '.optBtn'],
      [practiceCss, '.sideCard'],
      [practiceCaseCss, '.practiceWorkspace.withCasePane.withSidePane .sidePane'],
      [sharedCss, '.lecturePageBadge'],
      [shellOverlaysCss, '.updateBanner'],
      [shellOverlaysCss, '.toast'],
      [shellOverlaysCss, '.emptyState'],
      [lectureCss, '.lectureSheetHeader .lectureCloseBtn'],
      [homeBankCss, '.bankItem'],
      [homeBankCss, '.bankHeaderCard'],
      [homeBankCss, '.bankSubChip'],
    ]

    for (const [css, selector] of solidRules) {
      const block = cssRule(css, selector)
      expect(block, `${selector} should be a solid surface`).toBeTruthy()
      expect(block, `${selector} must not blur page content`).not.toMatch(/backdrop-filter\s*:/)
      expect(block, `${selector} must not use Liquid Glass tokens`).not.toMatch(/--glass-/)
    }

    const floatingGlassRules: Array<[string, string]> = [
      [baseCss, '.topbar'],
      [baseCss, '.bottomTabBar'],
      [baseCss, '.actionDialogBackdrop'],
      [baseCss, '.actionDialog'],
      [homeCss, '.stickySelectionBar'],
      [practiceCss, '.practiceBar'],
      [practiceCss, '.mobileDock'],
      [lectureCss, '.lectureOverlay'],
      [sharedCss, '.lightbox'],
    ]

    for (const [css, selector] of floatingGlassRules) {
      const block = cssRule(css, selector)
      expect(block, `${selector} should retain intentional glass`).toMatch(/backdrop-filter\s*:/)
    }
  })

  it('guards tablet sticky offset, exposed mobile controls, unified AI dock tone, and CSS hygiene', () => {
    const homeCss = read('src/styles/home.css')
    const practiceCss = read('src/styles/practice.css')
    const responsiveCss = read('src/styles/responsive.css')
    const tableDrillCss = read('src/styles/table-drill.css')
    const heroTsx = read('src/components/home/LearningHeroCard.tsx')
    const kpControlsTsx = read('src/components/home/KnowledgePointControls.tsx')
    const mobileDockTsx = read('src/components/practice/PracticeMobileDockAndDrawer.tsx')

    // Tablet 768px-959px sticky offset + opaque scope bar
    expect(cssRule(homeCss, '.scopeSegmentBar')).toContain('background: var(--surface);')
    expect(homeCss).toMatch(
      /@media \(min-width: 768px\) and \(max-width: 959px\)[\s\S]*?\.scopeSegmentBar\s*\{[\s\S]*?top: calc\(78px \+ var\(--safe-top\)\)/,
    )

    // Exposed mobile controls: heroPrefsTrigger outside heroOverviewBody & kpTableDrillBtn before kpAdvancedControls
    const overviewBodyIdx = heroTsx.indexOf('id="hero-overview-details"')
    const prefsTriggerIdx = heroTsx.indexOf('className={`heroPrefsTrigger')
    expect(overviewBodyIdx).toBeGreaterThan(-1)
    expect(prefsTriggerIdx).toBeGreaterThan(overviewBodyIdx)
    const betweenOverviewAndPrefs = heroTsx.slice(overviewBodyIdx, prefsTriggerIdx)
    expect(betweenOverviewAndPrefs).toContain('</div>\n        </div>')

    const tableDrillIdx = kpControlsTsx.indexOf('kpTableDrillBtn')
    const advancedControlsIdx = kpControlsTsx.indexOf('id="kp-advanced-controls"')
    expect(tableDrillIdx).toBeGreaterThan(-1)
    expect(tableDrillIdx).toBeLessThan(advancedControlsIdx)

    // Mobile practiceBar compact scroll margin & unified AI button tone
    expect(practiceCss).toContain('scroll-margin-top: calc(78px + var(--safe-top))')
    expect(mobileDockTsx).not.toContain('onCopyDockSettledReview')
    expect(mobileDockTsx).not.toContain('AI 复盘')

    // Mobile table drill compact header
    expect(tableDrillCss).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.tableDrillSheet \.lectureChapterSub/)

    // Mobile refinements use the 440px iPhone baseline.
    const max440Matches = responsiveCss.match(/@media \(max-width: 440px\)/g) ?? []
    expect(max440Matches.length).toBeGreaterThan(0)

    // QuestionGridPanel counts helper
    const counts = computeQuestionGridCounts({
      questions: [
        {
          id: 1,
          canonicalId: 1,
          year: '2026',
          sourceKey: '2026-1',
          sourceLabel: '2026年真题 第1题',
          questionNo: 1,
          type: 'single_choice',
          stem: 'Q1',
          options: [],
          correctOptionIds: ['A'],
          explanation: '',
          kpIds: [],
        },
        {
          id: 2,
          canonicalId: 2,
          year: '2026',
          sourceKey: '2026-2',
          sourceLabel: '2026年真题 第2题',
          questionNo: 2,
          type: 'single_choice',
          stem: 'Q2',
          options: [],
          correctOptionIds: ['B'],
          explanation: '',
          kpIds: [],
        },
      ],
      currentQuestionId: 1,
      noteDraft: 'remember this',
      settledByQid: new Map([
        [
          1,
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            flagged: true,
          },
        ],
        [
          2,
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['B'],
            correctOptionIds: ['B'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            flagged: false,
          },
        ],
      ]),
    })
    expect(counts).toEqual({ all: 2, wrong: 1, flagged: 1, notes: 1 })
  })

  it('styles .directionHighlight with serif seal-ink underline instead of padded fluorescent blocks', () => {
    const sharedCss = read('src/styles/shared-content.css')
    const tokensCss = read('src/styles/tokens.css')
    const block = cssRule(sharedCss, '.directionHighlight')
    expect(block).toContain('color: var(--seal)')
    expect(block).toContain('text-decoration: underline')
    expect(block).toContain('text-decoration-color: var(--seal-underline)')
    expect(block).not.toContain('--highlight-bg')
    expect(block).not.toContain('padding:')
    expect(block).not.toContain('margin:')
    expect(tokensCss.match(/--seal-underline:/g)?.length).toBe(2)
  })

  it('keeps excluded options neutral, subjective hits green, media canvas tokenized, and settingsNav opaque', () => {
    const practiceCss = read('src/styles/practice.css')
    const caseCss = read('src/styles/practice-case.css')
    const sharedCss = read('src/styles/shared-content.css')
    const settingsCss = read('src/styles/settings.css')
    const tokensCss = read('src/styles/tokens.css')

    const excludedLetter = cssRule(practiceCss, '.optBtn.excluded .optLetter')
    expect(excludedLetter).toContain('color: var(--muted)')
    expect(excludedLetter).not.toContain('--wrong')

    const kwMark = cssRule(caseCss, '.subjectiveKwMark')
    expect(kwMark).toContain('background: var(--correct-bg)')
    expect(kwMark).toContain('color: var(--correct)')
    expect(kwMark).not.toContain('padding:')

    const caseImg = cssRule(caseCss, '.caseMaterialImg')
    expect(caseImg).toContain('background: var(--media-canvas)')
    expect(caseImg).not.toContain('#ffffff')
    expect(sharedCss).toContain('background: var(--media-canvas)')
    expect(tokensCss.match(/--media-canvas:/g)?.length).toBe(2)

    const settingsNav = cssRule(settingsCss, '.settingsNav')
    expect(settingsNav).toContain('background: var(--surface);')
  })

  it('adds P1 micro-feedback, directional question slide, smooth disclosure, and overlay exit transitions', () => {
    const tokensCss = read('src/styles/tokens.css')
    const baseCss = read('src/styles/base.css')
    const practiceCss = read('src/styles/practice.css')
    const lectureCss = read('src/styles/lecture.css')
    const sharedCss = read('src/styles/shared-content.css')
    const tableDrillCss = read('src/styles/table-drill.css')
    const homeCss = read('src/styles/home.css')
    const exitHook = read('src/hooks/useExitTransition.ts')

    expect(tokensCss).toContain('--duration-exit:')
    expect(exitHook).toContain('(prefers-reduced-motion: reduce)')
    expect(baseCss).toContain('.actionDialogBackdrop.closing')
    expect(baseCss).toContain('@keyframes dialogExit')
    expect(practiceCss).toContain('@keyframes optLetterPop')
    expect(practiceCss).toContain('@keyframes optWrongShake')
    expect(practiceCss).toContain('.questionCardSlide.next')
    expect(practiceCss).toContain('.questionCardSlide.prev')
    expect(practiceCss).toContain('@keyframes panelReveal')
    expect(practiceCss).toContain('.drawerSheet.closing')
    expect(lectureCss).toContain('.lectureSheet.closing')
    expect(sharedCss).toContain('@keyframes clozeRevealPop')
    expect(sharedCss).toContain('@keyframes iconSpringPop')
    expect(tableDrillCss).toContain('@keyframes starSpringPop')
    expect(homeCss).toContain('@keyframes chapterRowsReveal')
  })

  it('guards Issue #28 UI review fixes across mobile, desktop, history, and design tokens', () => {
    const baseCss = read('src/styles/base.css')
    const homeCss = read('src/styles/home.css')
    const practiceCss = read('src/styles/practice.css')
    const shellOverlaysCss = read('src/styles/shell-overlays.css')
    const settingsCss = read('src/styles/settings.css')
    const responsiveCss = read('src/styles/responsive.css')
    const tokensCss = read('src/styles/tokens.css')
    const headerTsx = read('src/components/practice/PracticeHeaderBar.tsx')
    const sidePaneTsx = read('src/components/practice/PracticeSidePane.tsx')
    const noteEditorTsx = read('src/components/practice/PracticeNoteEditor.tsx')
    const kpControlsTsx = read('src/components/home/KnowledgePointControls.tsx')
    const kpChapterTsx = read('src/components/home/KnowledgePointChapterList.tsx')
    const historyTsx = read('src/components/history/HistorySummaryDashboard.tsx')
    const exitHook = read('src/hooks/useExitTransition.ts')
    const lectureTsx = read('src/components/LectureDrawer.tsx')
    const casePaneTsx = read('src/components/practice/CaseMaterialPane.tsx')

    expect(cssRule(homeCss, '.heroStatBox.clickable')).toContain('width: calc(100% + 12px)')
    expect(homeCss).toMatch(/\.heroStatBox \+ \.heroStatBox::before\s*\{[^}]*height: 1px;/)

    expect(cssRule(practiceCss, '.qGrid')).toMatch(/padding: 6px;/)
    expect(cssRule(practiceCss, '.drawerBody')).toContain('padding: 4px 6px')
    expect(baseCss).toMatch(/\.bottomTabBar\s*\{[\s\S]*?background-color: var\(--dock-glass-bg\)/)
    expect(practiceCss).toMatch(/\.mobileDock\s*\{[\s\S]*?background-color: var\(--dock-glass-bg\)/)
    expect(baseCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.bottomTabBar/)
    expect(practiceCss).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.mobileDock/)

    expect(tokensCss).toContain('--toast-error-bg: #fde8e8;')
    expect(shellOverlaysCss).toMatch(/\.toast\s*\{[\s\S]*?top: calc\(84px \+ var\(--safe-top\)\)/)
    expect(shellOverlaysCss).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.toast\s*\{[\s\S]*?bottom: calc\(var\(--bottom-nav-h\)/,
    )

    expect(practiceCss).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?grid-template-areas: 'back title actions'[\s\S]*?\.practiceTimerMeta\s*\{[\s\S]*?display: inline-flex/,
    )
    expect(headerTsx).toContain('metaText={!isSettled ?')
    expect(headerTsx).toContain('已答 ${answeredCount}/${questionsLength}')

    expect(cssRule(practiceCss, '.summarySheet')).toContain('background: var(--surface)')
    expect(cssRule(practiceCss, '.summarySheet')).toContain('backdrop-filter: none')
    expect(cssRule(practiceCss, '.sidePaneGridBox')).toContain('flex: 0 1 auto')
    expect(cssRule(practiceCss, '.sidePaneGridBox')).toContain('max-height: min(52vh, 520px)')
    expect(cssRule(practiceCss, '.sidePaneNoteBox')).toContain('max-height: min(46vh, 420px)')
    expect(cssRule(practiceCss, '.sidePaneNoteBox')).toContain('overflow-y: auto')
    expect(sidePaneTsx).toContain("['all', '全部', 0]")
    expect(noteEditorTsx).toContain('className="noteCollapseBtn"')

    expect(kpChapterTsx).toContain('className="kpPartHeading"')
    expect(kpControlsTsx).toContain('placeholder="搜索讲次或考点"')
    expect(homeCss).toMatch(/\.kpPartHeading\s*\{[^}]*position: sticky;/)

    expect(historyTsx).toContain('{hasValue && markerLine && (')
    expect(historyTsx).toContain("summary.passedCount > 0 ? ' pass' : ''")
    expect(exitHook).toContain('reset: () => void')
    expect(lectureTsx).toContain('resetExitTransition()')
    expect(casePaneTsx).toContain('className="caseDrawerBody" tabIndex={0}')

    expect(tokensCss).toMatch(
      /--fs-xs: 12px;[\s\S]*--fs-sm: 12.5px;[\s\S]*--fs-md: 13.5px;[\s\S]*--fs-lg: 16px;[\s\S]*--fs-xl: 20px;/,
    )
    const allCss = cssFiles.map((file) => file.text).join('\n')
    expect(allCss).not.toMatch(/font-size:\s*(10|11|11\.5|12|12\.5|13|13\.5|14|14\.5|15|15\.5|16|20|21)px;/)
    expect(settingsCss + responsiveCss).not.toMatch(/#0849b0|#69d4ff|#141922/i)
    expect((allCss.match(/!important/g) ?? []).length).toBeLessThanOrEqual(14)

    const maxWidths = Array.from(allCss.matchAll(/@media \(max-width: (\d+)px\)/g), (match) => Number(match[1]))
    expect(Array.from(new Set(maxWidths)).sort((a, b) => a - b)).toEqual([440, 767, 959])
  })

  it('Wave 1 CSS 级联顺序、降级回退与关键组件结构守卫', () => {
    const practiceCss = read('src/styles/practice.css')
    const tableDrillCss = read('src/styles/table-drill.css')
    const homeCss = read('src/styles/home.css')
    const responsiveCss = read('src/styles/responsive.css')
    const historyCss = read('src/styles/history.css')
    const aiModalTsx = read('src/components/practice/AiGradeImportModal.tsx')
    const practiceViewTsx = read('src/components/PracticeView.tsx')

    // Consolidated 767px tablet rule block must precede consolidated 440px mobile block so narrower screen overrides win
    expect(practiceCss.indexOf('@media (max-width: 767px)')).toBeGreaterThan(-1)
    expect(practiceCss.lastIndexOf('@media (max-width: 767px)')).toBeLessThan(
      practiceCss.lastIndexOf('@media (max-width: 440px)'),
    )
    expect(tableDrillCss.lastIndexOf('@media (max-width: 767px)')).toBeLessThan(
      tableDrillCss.indexOf('@media (max-width: 440px)'),
    )
    expect(responsiveCss.lastIndexOf('@media (max-width: 767px)')).toBeLessThan(
      responsiveCss.indexOf('@media (max-width: 440px)'),
    )

    // Base .kpPartHeading precedes its responsive media overrides
    expect(homeCss.indexOf('.kpPartHeading {')).toBeLessThan(
      homeCss.lastIndexOf('@media (min-width: 768px) and (max-width: 959px)'),
    )

    // Low-specificity :where() resets + contrast rim disable + backdrop fallbacks + clean print
    expect(responsiveCss).toContain(':where(')
    expect(responsiveCss).toMatch(/@media \(prefers-contrast: more\)[\s\S]*--glass-optical-rim:\s*none/)
    expect(practiceCss).toContain(
      '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))',
    )
    expect(practiceCss).toContain('@media print')
    expect(historyCss.slice(historyCss.lastIndexOf('@media print'))).not.toContain('!important')

    // Self-contained modal styles & semantic empty-state landmark
    expect(aiModalTsx).toContain("import '../../styles/practice-ai.css'")
    expect(aiModalTsx).not.toContain("import '../../styles/practice-case.css'")
    expect(read('src/components/practice/AiGradeImportModal.tsx')).toContain("import '../../styles/practice-ai.css'")
    expect(practiceViewTsx).toContain('const handleNoteChange = useCallback')
    expect(practiceViewTsx.slice(practiceViewTsx.indexOf('const practiceNoteContextValue'))).not.toContain(
      'react-hooks/exhaustive-deps',
    )
    expect(practiceViewTsx).toMatch(/return \(\s*<main className="pageWrap">/)
  })

  it('keeps every stylesheet module within the 950-line maintainability ceiling', () => {
    const files = fsSync.readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css'))
    for (const file of files) {
      const lineCount = fsSync.readFileSync(path.join(STYLES_DIR, file), 'utf8').split(/\r?\n/).length
      expect(lineCount, `${file} exceeds 950 lines (${lineCount})`).toBeLessThanOrEqual(950)
    }
  })
})

describe('cross-route navigation and practice UX guards', () => {
  it('resets scroll on view changes, uses safe history back on exit/return, and restores practice snapshots', () => {
    const appTsx = read('src/App.tsx')
    const appNavigationTs = read('src/components/app/useAppNavigation.ts')
    expect(appNavigationTs).toContain('resetWindowScrollToTop()')
    expect(appNavigationTs).toContain('prevScrollViewRef')
    expect(appNavigationTs).toContain('.practiceBarTitle h1')
    expect(appNavigationTs).toContain('canGoBackTo(target)')
    expect(appNavigationTs).toContain('window.history.back()')
    expect(appNavigationTs).toContain('navigateRoute(target, { replace: true })')
    expect(appNavigationTs).not.toContain('navigateRoute(practiceReturnRouteRef.current, { replace: true })')
    expect(appNavigationTs).toContain(
      'settingsReturnRouteRef.current = { route: routeRef.current, snapshot: snapshot ?? null }',
    )
    expect(appTsx).toContain('restoreSnapshot={practiceRestoreSnapshot}')
    expect(appTsx).toContain('onConsumeRestoreSnapshot={handleConsumePracticeRestore}')
    expect(appTsx).toContain('onReturnToPractice={')

    const headerTsx = read('src/components/practice/PracticeHeaderBar.tsx')
    expect(headerTsx).toContain('ref={titleRef} tabIndex={-1}')
    expect(headerTsx).toContain('titleRef.current?.focus({ preventScroll: true })')

    const practiceView = read('src/components/PracticeView.tsx')
    expect(practiceView).toContain('restoreSnapshot')
    expect(practiceView).toContain('shouldScrollSettledQuestionIntoView')
    expect(practiceView).toContain('.resultPanel .resultVerdict')
    expect(practiceView).toContain('hasAnsweredSubjective={hasAnsweredSubjective}')
    expect(read('src/components/practice/PracticeWorkspace.tsx')).toContain(
      'hasAnsweredSubjective={hasAnsweredSubjective}',
    )
    expect(practiceView).toContain("window.scrollTo({ top: windowTop, behavior: 'auto' })")

    const resultPanel = read('src/components/practice/ResultExplanationPanel.tsx')
    expect(resultPanel).toContain('role="status"')
    expect(resultPanel).toContain('aria-live="polite"')
    expect(resultPanel).toContain('aria-atomic="true"')

    const rubricPanel = read('src/components/practice/SubjectiveRubricPanel.tsx')
    expect(rubricPanel).not.toContain('{idx + 1}. {item.id}')
    expect(rubricPanel).not.toContain('要点 ${item.id} 评分')

    const summaryModal = read('src/components/practice/SubmitSummaryModal.tsx')
    expect(summaryModal).toContain('客观题留空按跳过计分；主观题留空可在交卷后对照评分要点自评（计入待自评）')

    const uiState = read('src/components/practice/usePracticeUiState.ts')
    expect(uiState).toContain('initialSettledIdx')
    expect(uiState).toContain('initialSettledOverviewCollapsed')

    const homeView = read('src/components/HomeView.tsx')
    expect(homeView).toContain('compactMobile={!isTabletOrDesktop}')
    const heroCard = read('src/components/home/LearningHeroCard.tsx')
    expect(heroCard).toContain('compactMobile')
    expect(heroCard).toContain('!compactMobile')

    const historyView = read('src/components/HistoryView.tsx')
    expect(historyView).toContain("import { isSubjectEntryVisible } from '../lib/examFocus'")
    expect(historyView).toContain('buildHistoryDiagnostics(runs, shownPacks')

    const searchPanel = read('src/components/home/search/SearchControlsPanel.tsx')
    expect(searchPanel).toContain('{!searchQuery.trim() && (')
    expect(searchPanel).toContain('getLectureSearchExamples(subjectCode)')
  })
})
