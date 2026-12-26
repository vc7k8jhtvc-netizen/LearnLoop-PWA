import { expect, test } from '@playwright/test'
import {
  clickMainNavigation,
  expectLectureTabReady,
  expectNoAxeViolations,
  expectSubmitButtonContrast,
  openAnnualPapers,
} from './helpers'

test.describe('Theme, Liquid Glass & Accessibility E2E Suite', () => {
  test('10. Dark theme persists across reload via theme-init.js, passes axe on Home/Practice/History/Settings, and scales stemText at mobile xlarge', async ({
    page,
    browserName,
  }) => {
    await page.goto('./')
    await page.waitForSelector('.learningHeroCard')

    await page.getByRole('button', { name: '切换为夜间模式' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await page.reload()
    await expectLectureTabReady(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expectNoAxeViolations(page)

    if (browserName === 'chromium') {
      const desktopViewport = page.viewportSize()!
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      })
      const sidebar = page.locator('.appShell .topbar')
      await expect(sidebar).toHaveCSS('backdrop-filter', 'none')
      await expect(sidebar).toHaveCSS('background-color', /^rgb\(/)

      await page.setViewportSize({ width: 390, height: 844 })
      const themeButton = page.getByRole('button', { name: '切换为日间模式' })
      await themeButton.hover()
      await expect(themeButton).toHaveCSS('backdrop-filter', 'none')
      await expect(themeButton).toHaveCSS('background-color', /^rgb\(/)
      await session.send('Emulation.setEmulatedMedia', { features: [] })
      await session.detach()
      await page.setViewportSize(desktopViewport)
    }

    // Dark theme PracticeView axe scan
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await expectSubmitButtonContrast(page)
    await page.locator('.optBtn').first().click()
    await expectNoAxeViolations(page)
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()

    // Dark theme HistoryView axe scan
    await clickMainNavigation(page, '记录')
    await page.waitForSelector('.pageWrap')
    await expectNoAxeViolations(page)

    // Dark theme SettingsView axe scan
    await clickMainNavigation(page, '设置')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expectNoAxeViolations(page)

    // Mobile viewport + xlarge font scale must actually enlarge .stemText (16.5px * 1.24 = 20.46px)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('[aria-label="阅读字号"]').getByRole('button', { name: /超大/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', 'xlarge')

    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)

    // Mobile 390px KnowledgePointsTab must not overflow horizontally (guards long outline truncation & grid tracks)
    await expect(page.locator('.kpRow').first()).toBeVisible()
    // 首章为纯讲义导学，展开一个含真题的章节以覆盖开练按钮与掌握度轨道
    await page.locator('.kpChapterToggle').filter({ hasText: '机械安全技术' }).first().click()
    await expect(page.locator('.kpRow:not(.lectureOnlyRow)').first()).toBeVisible()
    const kpLayout = await page.evaluate(() => {
      const vw = window.innerWidth
      const rows = Array.from(document.querySelectorAll('.kpRow'))
      const maxRowRight = rows.reduce((max, el) => Math.max(max, el.getBoundingClientRect().right), 0)
      const firstStartBtn = document.querySelector('.kpRow:not(.lectureOnlyRow) .kpStartBtn')
      const firstTrack = document.querySelector('.kpRow:not(.lectureOnlyRow) .kpMiniTrack')
      return {
        vw,
        docScrollWidth: document.documentElement.scrollWidth,
        maxRowRight,
        firstStartBtnRight: firstStartBtn ? firstStartBtn.getBoundingClientRect().right : 0,
        firstTrackHeight: firstTrack ? firstTrack.getBoundingClientRect().height : 0,
      }
    })
    expect(kpLayout.docScrollWidth).toBeLessThanOrEqual(kpLayout.vw)
    expect(kpLayout.maxRowRight).toBeLessThanOrEqual(kpLayout.vw + 1)
    expect(kpLayout.firstStartBtnRight).toBeLessThanOrEqual(kpLayout.vw + 1)
    expect(kpLayout.firstTrackHeight).toBeGreaterThan(0)
    await openAnnualPapers(page)

    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await expect(page.locator('.stemText')).toBeVisible()

    const stemFontSize = await page.locator('.stemText').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    expect(stemFontSize).toBeGreaterThan(19)
    expect(stemFontSize).toBeCloseTo(17 * 1.24, 1)
  })

  test('20. Liquid Glass UI regressions: hero contrast, system theme, ActionDialog confirm, header safe-area, SVG semantics, 44px touch targets, and reduced transparency', async ({
    page,
    browserName,
  }) => {
    const nativeDialogs: string[] = []
    page.on('dialog', (dialog) => {
      nativeDialogs.push(`${dialog.type()}:${dialog.message()}`)
      void dialog.dismiss()
    })

    async function expectHeroContrast(label: string) {
      const report = await page.evaluate(() => {
        function parseRgba(str: string): [number, number, number, number] {
          const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i)
          if (!m) return [0, 0, 0, 1]
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
        }
        function composite(
          fg: [number, number, number, number],
          bg: [number, number, number],
        ): [number, number, number] {
          const a = fg[3]
          return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)]
        }
        function lum([r, g, b]: [number, number, number]) {
          return [r, g, b]
            .map((v) => {
              const s = v / 255
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
            })
            .reduce((acc, c, i) => acc + c * [0.2126, 0.7152, 0.0722][i], 0)
        }
        function ratio(a: [number, number, number], b: [number, number, number]) {
          const la = lum(a)
          const lb = lum(b)
          return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
        }

        const hero = document.querySelector('.heroFocus') as HTMLElement
        const bgImg = getComputedStyle(hero).backgroundImage
        const stopMatches = bgImg.match(/rgba?\([^)]+\)/g) ?? []
        const solidStops = stopMatches
          .map(parseRgba)
          .filter((c) => c[3] >= 0.99)
          .map((c) => [c[0], c[1], c[2]] as [number, number, number])

        const headline = document.querySelector('.heroFocusHeadline') as HTMLElement
        const headlineFg = parseRgba(getComputedStyle(headline).color)
        const minHeadline = Math.min(...solidStops.map((s) => ratio(composite(headlineFg, s), s)))

        const primaryBtn = hero.querySelector('.btn.primary') as HTMLElement | null
        let minPrimary = 99
        if (primaryBtn) {
          const cs = getComputedStyle(primaryBtn)
          const bg = parseRgba(cs.backgroundColor)
          const fg = parseRgba(cs.color)
          minPrimary = Math.min(
            ...solidStops.map((s) => {
              const effBg = composite(bg, s)
              return ratio(composite(fg, effBg), effBg)
            }),
          )
        }

        const secondaryBtns = Array.from(hero.querySelectorAll<HTMLElement>('.btn.soft, .btn.ghost'))
        let minSecondary = 99
        for (const btn of secondaryBtns) {
          const cs = getComputedStyle(btn)
          const bg = parseRgba(cs.backgroundColor)
          const fg = parseRgba(cs.color)
          for (const s of solidStops) {
            const effBg = composite(bg, s)
            minSecondary = Math.min(minSecondary, ratio(composite(fg, effBg), effBg))
          }
        }
        return { stopCount: solidStops.length, minHeadline, minPrimary, minSecondary }
      })
      expect(report.stopCount, `${label} gradient stops`).toBeGreaterThanOrEqual(2)
      expect(report.minHeadline, `${label} headline contrast`).toBeGreaterThanOrEqual(4.5)
      expect(report.minPrimary, `${label} primary btn contrast`).toBeGreaterThanOrEqual(4.5)
      expect(report.minSecondary, `${label} secondary btn contrast`).toBeGreaterThanOrEqual(4.5)
    }

    await page.goto('/')
    await expectLectureTabReady(page)
    await expectHeroContrast('light')

    // Mobile header safe-area padding-top must not double-pad, and .iconToolBtn stays >= 44px at 375px
    const desktopViewport = page.viewportSize()!
    await page.setViewportSize({ width: 375, height: 812 })
    await expect(page.locator('header.topbar')).toHaveCSS('padding-top', '0px')
    const toolBtnBox = await page
      .locator('header.topbar .iconToolBtn, header.topbar .shellToolBtn')
      .first()
      .boundingBox()
    expect(toolBtnBox).not.toBeNull()
    expect(toolBtnBox!.width).toBeGreaterThanOrEqual(44)
    expect(toolBtnBox!.height).toBeGreaterThanOrEqual(44)

    // System theme mode in Settings reacts to prefers-color-scheme and syncs all theme-color meta tags
    await page.setViewportSize(desktopViewport)
    await clickMainNavigation(page, '设置')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expect(page.locator('.settingsNav button[aria-current="location"]')).toHaveCount(1)

    await page.emulateMedia({ colorScheme: 'dark' })
    const systemThemeBtn = page.getByRole('button', { name: /跟随系统/ })
    await systemThemeBtn.click()
    await expect(systemThemeBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    const darkMetaColors = await page.evaluate(() =>
      Array.from(document.querySelectorAll('meta[name="theme-color"]')).map((m) => m.getAttribute('content')),
    )
    expect(darkMetaColors.length).toBeGreaterThanOrEqual(2)
    expect(darkMetaColors.every((c) => c === '#070a10')).toBe(true)

    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await expectHeroContrast('dark')

    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    // Start a run, check practiceBar padding-top: 0px, settle 1 run for diagnostics SVG check
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await expect(page.locator('header.practiceBar')).toHaveCSS('padding-top', '0px')
    await page.locator('.optBtn').first().click()
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '确认交卷' }).click()
    await expect(page.locator('.resultSummaryCard, .settledScoreLine').first()).toBeVisible()
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()

    // Check HistoryDiagnosticsPanel has no HTML <p>/<ol> nested inside <svg>
    await clickMainNavigation(page, '记录')
    await page.waitForSelector('.pageWrap')
    const nestedHtmlInSvg = await page.evaluate(() => document.querySelectorAll('svg p, svg ol').length)
    expect(nestedHtmlInSvg).toBe(0)

    // Start a draft and abandon via custom ActionDialog (zero native window.confirm dialogs)
    await clickMainNavigation(page, '学习')
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await page.locator('.optBtn').first().click()
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.heroFocus')).toBeVisible()

    await page.locator('.heroFocus').getByRole('button', { name: '放弃草稿' }).click()
    const abandonDialog = page.getByRole('dialog', { name: '放弃未完成练习' })
    await expect(abandonDialog).toBeVisible()
    await abandonDialog.getByRole('button', { name: '确认放弃' }).click()
    await expect(abandonDialog).toHaveCount(0)
    await expect(page.locator('.heroFocus').getByRole('button', { name: '放弃草稿' })).toHaveCount(0)
    expect(nativeDialogs).toEqual([])

    // Verify prefers-reduced-transparency renders opaque surfaces on static cards too (Chromium CDP)
    if (browserName === 'chromium') {
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      })
      await openAnnualPapers(page)
      const paperCard = page.locator('.paperCard').first()
      await expect(paperCard).toHaveCSS('backdrop-filter', 'none')
      await expect(paperCard).toHaveCSS('background-color', /^rgb\(/)
      await clickMainNavigation(page, '设置')
      const sectionCard = page.locator('.sectionCard').first()
      await expect(sectionCard).toHaveCSS('backdrop-filter', 'none')
      await expect(sectionCard).toHaveCSS('background-color', /^rgb\(/)
      await session.send('Emulation.setEmulatedMedia', { features: [] })
      await session.detach()
    }

    // Verify .toast.error uses opaque solid background with no backdrop-filter and >= 4.5:1 contrast
    const toastErrorStyle = await page.evaluate(() => {
      const el = document.createElement('div')
      el.className = 'toast error'
      el.textContent = '同步失败示例'
      document.body.appendChild(el)
      const cs = getComputedStyle(el)
      const bg = cs.backgroundColor
      const color = cs.color
      const bf =
        cs.backdropFilter ||
        (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
        'none'
      el.remove()
      function parseRgb(str: string): [number, number, number] {
        const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
      }
      function lum([r, g, b]: [number, number, number]) {
        return [r, g, b]
          .map((v) => {
            const s = v / 255
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          })
          .reduce((acc, c, i) => acc + c * [0.2126, 0.7152, 0.0722][i], 0)
      }
      const l1 = lum(parseRgb(color))
      const l2 = lum(parseRgb(bg))
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      return { bg, color, bf, ratio }
    })
    expect(toastErrorStyle.bf).toBe('none')
    expect(toastErrorStyle.bg).toMatch(/^rgb\(/)
    expect(toastErrorStyle.ratio).toBeGreaterThanOrEqual(4.5)
  })

  test('22. iPhone 17 Pro Max settings section navigation remains reachable while scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await page.waitForSelector('.settingsNav')
    await page.waitForSelector('#settings-backup')
    expect(
      await page.locator('.settingsNav').evaluate((el) => {
        const style = getComputedStyle(el)
        return (
          style.backdropFilter ||
          (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
          'none'
        )
      }),
    ).toBe('none')

    await page.evaluate(() => window.scrollTo(0, 1500))
    await expect
      .poll(() => page.locator('.settingsNav').evaluate((el) => Math.round(el.getBoundingClientRect().top)))
      .toBeLessThan(80)
    const navTop = await page.locator('.settingsNav').evaluate((el) => Math.round(el.getBoundingClientRect().top))
    expect(navTop).toBeGreaterThanOrEqual(0)

    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await expect
      .poll(async () => {
        const navBottom = await page.locator('.settingsNav').evaluate((el) => el.getBoundingClientRect().bottom)
        const sectionTop = await page.locator('#settings-ai').evaluate((el) => el.getBoundingClientRect().top)
        return Math.round(sectionTop - navBottom)
      })
      .toBeGreaterThanOrEqual(-1)

    await expectNoAxeViolations(page)
  })

  test('23. Cold #/settings & #/home at 440x800 first-screen, 820x1180 tablet layout, and prefers-contrast: more pass layout and axe', async ({
    page,
    browserName,
  }) => {
    // 1. iPhone 17 Pro Max Safari initial visible height (440x800) on cold #/settings
    await page.setViewportSize({ width: 440, height: 800 })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expect(page.locator('.settingsNav')).toBeVisible()
    await expect(page.locator('#settings-backup')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
    await expectNoAxeViolations(page)

    // 2. Navigate to #/home at 440x800 and verify first-screen lecture list + zero overflow
    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await expect(page.locator('.kpRow').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
    await expectNoAxeViolations(page)

    // 3. Tablet 820x1180: horizontal topbar nav visible, sticky .scopeSegmentBar clears header.topbar without overlap
    await page.setViewportSize({ width: 820, height: 1180 })
    const topbar = page.locator('header.topbar')
    const scopeBar = page.locator('.scopeSegmentBar')
    await expect(topbar).toBeVisible()
    await expect(scopeBar).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 560))
    const tabletMetrics = await page.evaluate(() => {
      const topRect = document.querySelector('header.topbar')?.getBoundingClientRect()
      const scopeRect = document.querySelector('.scopeSegmentBar')?.getBoundingClientRect()
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        topBottom: topRect ? Math.round(topRect.bottom) : 0,
        scopeTop: scopeRect ? Math.round(scopeRect.top) : 0,
      }
    })
    expect(tabletMetrics.overflow).toBeLessThanOrEqual(1)
    expect(tabletMetrics.scopeTop).toBeGreaterThanOrEqual(tabletMetrics.topBottom - 1)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expectNoAxeViolations(page)

    // 4. Chromium CDP prefers-contrast: more + prefers-reduced-transparency: reduce
    if (browserName === 'chromium') {
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-contrast', value: 'more' },
          { name: 'prefers-reduced-transparency', value: 'reduce' },
        ],
      })
      await expect(topbar).toHaveCSS('backdrop-filter', 'none')
      await expectNoAxeViolations(page)
      await session.send('Emulation.setEmulatedMedia', { features: [] })
      await session.detach()
    }
  })

  test('24. iPhone 17 Pro Max 440x956 non-zero safe-area insets (62px top / 34px bottom) protect fixed/sticky bars across views', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 440, height: 956 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    })
    const page = await context.newPage()
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.setProperty('--safe-top', '62px')
        document.documentElement.style.setProperty('--safe-bottom', '34px')
      })
    })
    try {
      await page.goto('/')
      await expectLectureTabReady(page)

      const homeBox = await page.evaluate(() => ({
        topbarTop: Math.round(document.querySelector('header.topbar')?.getBoundingClientRect().top ?? -1),
        bottomTabBottom: Math.round(document.querySelector('nav.bottomTabBar')?.getBoundingClientRect().bottom ?? 9999),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }))
      expect(homeBox.topbarTop).toBeGreaterThanOrEqual(61)
      expect(homeBox.bottomTabBottom).toBeLessThanOrEqual(956 - 34 + 1)
      expect(homeBox.overflow).toBeLessThanOrEqual(1)

      await clickMainNavigation(page, '设置')
      await expect(page.locator('.settingsNav')).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 1500))
      await expect
        .poll(() => page.locator('.settingsNav').evaluate((el) => Math.round(el.getBoundingClientRect().top)))
        .toBeGreaterThanOrEqual(61)

      await clickMainNavigation(page, '学习')
      await openAnnualPapers(page)
      await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
      await expect(page.locator('header.practiceBar')).toBeVisible()

      const practiceBox = await page.evaluate(() => ({
        barTop: Math.round(document.querySelector('header.practiceBar')?.getBoundingClientRect().top ?? -1),
        dockBottom: Math.round(document.querySelector('footer.mobileDock')?.getBoundingClientRect().bottom ?? 9999),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }))
      expect(practiceBox.barTop).toBeGreaterThanOrEqual(61)
      expect(practiceBox.dockBottom).toBeLessThanOrEqual(956 - 34 + 1)
      expect(practiceBox.overflow).toBeLessThanOrEqual(1)
    } finally {
      await context.close()
    }
  })
})
