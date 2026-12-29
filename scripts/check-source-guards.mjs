// Source/CSS/migration guards moved out of Vitest unit tests: these check static
// source text, CSS cascade rules, and removed legacy paths. Behavior belongs in tests.
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const failures = []

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
}

function readCssBundle(relPath, seen = new Set()) {
  const fullPath = path.resolve(ROOT, relPath)
  if (seen.has(fullPath)) return ''
  seen.add(fullPath)
  const dir = path.dirname(fullPath)
  const raw = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n')
  return raw.replace(/^@import\s+['"](\.[^'"]+)['"]\s*;\s*$/gm, (_, target) => {
    const childRel = path.relative(ROOT, path.resolve(dir, target))
    return readCssBundle(childRel, seen)
  })
}

function check(label, condition) {
  if (!condition) failures.push(label)
}

function readSource(rel) {
  return rel.endsWith('.css') ? readCssBundle(rel) : read(rel)
}

function contains(rel, needle) {
  check(`${rel} should contain ${JSON.stringify(needle)}`, readSource(rel).includes(needle))
}

function notContains(rel, needle) {
  check(`${rel} should not contain ${JSON.stringify(needle)}`, !readSource(rel).includes(needle))
}

function cssRule(css, selector) {
  for (const prefix of ['\n', '\n  ']) {
    const start = css.indexOf(`${prefix}${selector} {`)
    if (start >= 0) return css.slice(start, css.indexOf('}', start) + 1)
  }
  return ''
}

// History diagnostics chart + accessibility guardrails
contains('src/components/history/TrendChartCard.tsx', 'const padT = 34')
contains('src/components/LectureDrawer.tsx', 'iconToolBtn sm lectureCloseBtn')
contains('src/hooks/useFocusTrap.ts', 'getClientRects()')
contains('src/hooks/useFocusTrap.ts', 'e.isComposing')
contains('e2e/helpers.ts', 'const violations = results.violations')
contains('src/styles/lecture.css', '-webkit-backdrop-filter: blur(14px) saturate(120%)')
contains('src/styles/shared-content.css', 'max-height: calc(100vh - 96px - var(--safe-top) - var(--safe-bottom))')
contains('src/styles/settings.css', 'min-height: 44px')
contains('src/styles/practice.css', '@media (max-width: 440px)')
contains('src/styles/home-bank.css', '.bankHeaderCard')
contains('scripts/sync-manifest.mjs', 'linkedQuestionId')
contains('scripts/e2e-https-server.mjs', "'.jpg': 'image/jpeg'")
contains('.gitignore', 'coverage/')

// 440px screenshot review fixes
const homeCss = readCssBundle('src/styles/home.css')
const responsiveCss = readCssBundle('src/styles/responsive.css')
const sharedCss = readCssBundle('src/styles/shared-content.css')
const settingsCss = readCssBundle('src/styles/settings.css')
const tokensCss = readCssBundle('src/styles/tokens.css')

check('.kpList should keep overflow visible', cssRule(homeCss, '.kpList').includes('overflow: visible;'))
const kpPartHeading = cssRule(homeCss, '.kpPartHeading')
check('.kpPartHeading should be sticky below the safe-area top', kpPartHeading.includes('position: sticky;'))
check('.kpPartHeading should respect --safe-top', kpPartHeading.includes('max(8px, var(--safe-top))'))
check('home.css must not re-add the old sticky offset', !homeCss.includes('top: calc(72px + var(--safe-top));'))
check('responsive.css should keep 16px form control rule', responsiveCss.includes('textarea:not(.subjectiveTextarea),'))
check('responsive.css should keep select font-size rule', responsiveCss.includes('select:not([multiple]) {'))
check(
  '.noteTextarea::placeholder should inherit font-size',
  cssRule(sharedCss, '.noteTextarea::placeholder').includes('font-size: inherit;'),
)
const noteFocus = cssRule(sharedCss, 'textarea.noteTextarea:focus')
check('note textarea should keep ruled background', noteFocus.includes('var(--note-pad-y) no-repeat local'))
check('note textarea should keep repeating-line gradient', noteFocus.includes('repeating-linear-gradient('))
contains('src/components/HomeView.tsx', 'className="pageTitle homePageTitle"')
check(
  '.homePageTitle should stay visually hidden for a11y',
  cssRule(responsiveCss, '.homePageTitle').includes('clip-path: inset(50%);'),
)
check(
  'active theme card should not carry box-shadow',
  cssRule(settingsCss, '.themeChoiceCard.active').includes('box-shadow: none;'),
)
contains('src/components/settings/AppearancePreferencesCard.tsx', 'className="checkboxText"')
contains('src/components/HistoryView.tsx', '{hasSettledRuns && <HistorySummaryDashboard summary={summary} />}')
check('tokens.css must not reintroduce #162438', !tokensCss.includes('#162438'))

// Canonical responsive breakpoint set (440 / 768 / 960 / 1200 boundaries plus compact-desktop 1399)
const ALLOWED_BREAKPOINT_WIDTHS = new Set([440, 767, 768, 959, 960, 1199, 1200, 1399])
const styleFiles = fs.readdirSync(path.join(ROOT, 'src/styles')).filter((name) => name.endsWith('.css'))
for (const styleFile of styleFiles) {
  const css = read(`src/styles/${styleFile}`)
  for (const match of css.matchAll(/@media[^{]*?(?:min|max)-width:\s*(\d+)px/g)) {
    const width = Number(match[1])
    check(`src/styles/${styleFile} uses non-canonical breakpoint ${width}px`, ALLOWED_BREAKPOINT_WIDTHS.has(width))
  }
}

// Theme color consistency across CSS tokens, manifest, and static HTML shells
const themeColors = read('src/lib/themeColors.ts')
check('light theme color constant should match tokens.css', /LIGHT_THEME_COLOR = '#eef4fc'/.test(themeColors))
check('dark theme color constant should match tokens.css', /DARK_THEME_COLOR = '#070a10'/.test(themeColors))
check('tokens.css light canvas should match LIGHT_THEME_COLOR', tokensCss.includes('--light-canvas: #eef4fc;'))
check('tokens.css dark canvas should match DARK_THEME_COLOR', tokensCss.includes('--dark-canvas: #070a10;'))
check(
  'manifest theme_color should match light canvas',
  read('public/manifest.webmanifest').includes('"theme_color": "#eef4fc"'),
)
check('index.html light theme-color meta should match light canvas', read('index.html').includes('content="#eef4fc"'))

// Removed legacy badge and copy-review entry points
notContains('src/components/HomeView.tsx', 'tabCountBadge')
check('home.css must not style .tabCountBadge', !homeCss.includes('.tabCountBadge'))
check('responsive.css must not style .tabCountBadge', !responsiveCss.includes('.tabCountBadge'))
for (const removedFile of [
  'src/components/home/homeReviewExport.ts',
  'src/components/practice/practiceReviewCopy.ts',
  'src/components/settings/PromptTemplateCard.tsx',
  'src/lib/openCodeConfig.ts',
  'src/lib/openCodeEndpoint.ts',
  'src/lib/aiWebSearch.ts',
  'src/lib/webSearchClient.ts',
  'src/lib/aiError.ts',
  'worker/src/index.ts',
]) {
  check(`removed legacy file should stay deleted: ${removedFile}`, !fs.existsSync(path.join(ROOT, removedFile)))
}
contains('src/components/SettingsView.tsx', 'AiAssistantSettingsCard')
notContains('src/components/SettingsView.tsx', 'PromptTemplateCard')
notContains('src/components/SettingsView.tsx', 'settings-review')
for (const [rel, needle] of [
  ['src/components/practice/SettledOverviewCard.tsx', 'onCopyReviewScope'],
  ['src/components/practice/ResultExplanationPanel.tsx', 'onCopySingleReview'],
  ['src/components/practice/PracticeHeaderBar.tsx', 'onCopyWrongReview'],
  ['src/components/practice/QuestionReadingCard.tsx', 'onCopyReview'],
  ['src/components/practice/PracticeMobileDockAndDrawer.tsx', 'onCopyDockSettledReview'],
  ['src/components/practice/AiGradeImportModal.tsx', 'onCopyGradingPrompt'],
  ['src/components/HomeView.tsx', 'copyQuestionsForReview'],
  ['src/components/home/WrongBankTab.tsx', '复制 AI 复盘'],
  ['src/components/home/search/SearchControlsPanel.tsx', '复制 AI 横向复盘'],
  ['src/components/HistoryView.tsx', 'handleCopyWrong'],
]) {
  notContains(rel, needle)
}

if (failures.length > 0) {
  console.error(`[guards] ${failures.length} source guard(s) failed:`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log('[guards] source, CSS, and legacy-removal guards passed')
