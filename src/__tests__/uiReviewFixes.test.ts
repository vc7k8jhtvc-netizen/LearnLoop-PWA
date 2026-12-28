import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssBundle } from './helpers/readCssBundle'

const read = (path: string) =>
  path.endsWith('.css')
    ? readCssBundle(path)
    : readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n')

function rule(css: string, selector: string): string {
  for (const prefix of ['\n', '\n  ']) {
    const start = css.indexOf(`${prefix}${selector} {`)
    if (start >= 0) return css.slice(start, css.indexOf('}', start) + 1)
  }
  return ''
}

describe('440px 截图复核修正守卫', () => {
  const homeCss = read('src/styles/home.css')
  const responsiveCss = read('src/styles/responsive.css')
  const sharedCss = read('src/styles/shared-content.css')
  const settingsCss = read('src/styles/settings.css')
  const tokensCss = read('src/styles/tokens.css')

  it('讲义篇标题相对视口吸顶，不在被裁切的列表卡片内下移', () => {
    expect(rule(homeCss, '.kpList')).toContain('overflow: visible;')
    const heading = rule(homeCss, '.kpPartHeading')
    expect(heading).toContain('position: sticky;')
    expect(heading).toContain('max(8px, var(--safe-top))')
    expect(homeCss).not.toContain('top: calc(72px + var(--safe-top));')
  })

  it('440px 下表单控件不低于 16px，笔记格线与文字行距对齐', () => {
    expect(responsiveCss).toContain('textarea:not(.subjectiveTextarea),')
    expect(responsiveCss).toContain('select:not([multiple]) {')
    expect(rule(sharedCss, '.noteTextarea::placeholder')).toContain('font-size: inherit;')
    const ruled = rule(sharedCss, 'textarea.noteTextarea:focus')
    expect(ruled).toContain('var(--note-pad-y) no-repeat local')
    expect(ruled).toContain('repeating-linear-gradient(')
  })

  it('首页首屏让位讲义列表，记录与设置页去除冗余视觉', () => {
    expect(read('src/components/HomeView.tsx')).toContain('className="pageTitle homePageTitle"')
    expect(rule(responsiveCss, '.homePageTitle')).toContain('clip-path: inset(50%);')
    expect(rule(settingsCss, '.themeChoiceCard.active')).toContain('box-shadow: none;')
    expect(read('src/components/settings/AppearancePreferencesCard.tsx')).toContain('className="checkboxText"')
    expect(read('src/components/HistoryView.tsx')).toContain(
      '{hasSettledRuns && <HistorySummaryDashboard summary={summary} />}',
    )
    expect(tokensCss).not.toContain('#162438')
  })

  it('错题笔记分段按钮不再渲染遮挡文字的独立数量角标', () => {
    expect(read('src/components/HomeView.tsx')).not.toContain('tabCountBadge')
    expect(homeCss).not.toContain('.tabCountBadge')
    expect(responsiveCss).not.toContain('.tabCountBadge')
  })
})
