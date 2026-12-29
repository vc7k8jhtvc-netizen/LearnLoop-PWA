import { expect, test, type Browser, type Page } from '@playwright/test'
import { expectLectureTabReady, expectNoAxeViolations } from './helpers'

const MOBILE_VIEWPORT = { width: 440, height: 956 } as const

const MOBILE_CONTEXT_OPTIONS = {
  viewport: MOBILE_VIEWPORT,
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
} as const

async function withMobilePage(browser: Browser, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext(MOBILE_CONTEXT_OPTIONS)
  const page = await context.newPage()
  try {
    await run(page)
  } finally {
    await context.close()
  }
}

async function openHome(page: Page) {
  await page.goto('/')
  await expectLectureTabReady(page)
  await expect(page.locator('.kpChapterName').first()).toBeVisible()
}

test.describe('Mobile baseline 440x956 touch walkthrough @webkit', () => {
  test('home first screen keeps the first chapter and a lecture row above the bottom tab bar', async ({ browser }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      const bottomNav = page.locator('nav.bottomTabBar')
      await expect(bottomNav).toBeVisible()
      const navBox = await bottomNav.boundingBox()
      expect(navBox).not.toBeNull()

      const partHeading = page.locator('.kpPartHeading').first()
      const firstChapter = page.locator('.kpChapterName').first()
      const firstRow = page.locator('.kpRow').first()
      await expect(partHeading).toBeVisible()
      await expect(partHeading).toHaveText('导学')
      await expect(firstChapter).toBeVisible()
      await expect(firstChapter).toHaveText('科目导学')
      await expect(firstRow).toBeVisible()
      await expect(firstRow).toContainText('科目导学')

      const [partBox, chapterBox, rowBox] = await Promise.all([
        partHeading.boundingBox(),
        firstChapter.boundingBox(),
        firstRow.boundingBox(),
      ])
      for (const box of [partBox, chapterBox, rowBox]) {
        expect(box).not.toBeNull()
        expect(box!.y).toBeGreaterThanOrEqual(0)
        expect(box!.y).toBeLessThan(navBox!.y)
      }
      expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(navBox!.y + 1)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(1)
    })
  })

  test('chapter select-all shows a compact non-overflowing selection bar that launches practice', async ({
    browser,
  }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      const chapterToggle = page.locator('.kpChapterToggle').filter({ hasText: '机械安全技术' }).first()
      await chapterToggle.scrollIntoViewIfNeeded()
      await chapterToggle.tap()
      await expect(chapterToggle).toHaveAttribute('aria-expanded', 'true')

      const chapterSection = page.locator('.kpChapterSection').filter({
        has: page.locator('.kpChapterName', { hasText: '机械安全技术' }),
      })
      const selectAll = chapterSection.locator('button.kpChapterActionBtn[aria-pressed]')
      await expect(selectAll).toHaveAccessibleName('全选 机械安全技术')
      await selectAll.tap()
      await expect(selectAll).toHaveAttribute('aria-pressed', 'true')
      await expect(selectAll).toHaveAccessibleName('取消全选 机械安全技术')

      const selectionBar = page.locator('.stickySelectionBar')
      await expect(selectionBar).toBeVisible()
      await expect(selectionBar).toContainText('已选')

      const navBox = await page.locator('nav.bottomTabBar').boundingBox()
      const barBox = await selectionBar.boundingBox()
      expect(navBox).not.toBeNull()
      expect(barBox).not.toBeNull()
      expect(barBox!.height).toBeLessThanOrEqual(130)
      expect(barBox!.x).toBeGreaterThanOrEqual(-1)
      expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width + 1)
      expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(navBox!.y + 2)

      const mergeBtn = selectionBar.getByRole('button', { name: '合并开练' })
      const clearBtn = selectionBar.getByRole('button', { name: '清空' })
      const mergeBox = await mergeBtn.boundingBox()
      const clearBox = await clearBtn.boundingBox()
      expect(mergeBox).not.toBeNull()
      expect(clearBox).not.toBeNull()
      expect(mergeBox!.height).toBeLessThanOrEqual(48)
      // Action buttons stay in one horizontal row rather than stacking vertically.
      expect(Math.abs(clearBox!.y + clearBox!.height / 2 - (mergeBox!.y + mergeBox!.height / 2))).toBeLessThanOrEqual(4)

      await mergeBtn.tap()
      await expect(page.locator('.questionCard')).toBeVisible()
      await expect(page).toHaveURL(/#\/practice\//)
      await expect(selectionBar).toHaveCount(0)
    })
  })

  test('full-bank search hides hot keywords and keeps the first hit above the bottom tab bar', async ({ browser }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      await page.getByRole('tab', { name: '全库检索', exact: true }).tap()
      const searchInput = page.getByRole('searchbox', { name: '全题库关键词检索' })
      await expect(searchInput).toBeVisible()
      await expect(page.locator('.searchHotChips')).toBeVisible()

      await searchInput.fill('有限空间')
      await expect(page.locator('.searchHotChips')).toHaveCount(0)

      const firstHit = page.locator('.bankItem').first()
      await expect(firstHit).toBeVisible()
      await expect(firstHit).toContainText('有限空间')

      const navBox = await page.locator('nav.bottomTabBar').boundingBox()
      const hitBox = await firstHit.boundingBox()
      expect(navBox).not.toBeNull()
      expect(hitBox).not.toBeNull()
      expect(hitBox!.y).toBeGreaterThanOrEqual(0)
      expect(hitBox!.y).toBeLessThan(navBox!.y)
      await expect(firstHit).toBeInViewport()

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(1)
    })
  })

  test('top-level view switches reset scroll and touch navigation returns home', async ({ browser }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      await page.evaluate(() => window.scrollTo(0, 600))
      await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThanOrEqual(550)

      const tapBottomTab = async (name: '学习' | '记录' | '设置') => {
        const button = page.locator('nav.bottomTabBar').getByRole('button', { name, exact: true })
        await expect(button).toBeVisible()
        const box = await button.boundingBox()
        expect(box).not.toBeNull()
        await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2)
      }

      await tapBottomTab('设置')
      const settingsTitle = page.getByRole('heading', { name: '学习偏好与设置', exact: true })
      await expect(settingsTitle).toBeVisible()
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      await expect(settingsTitle).toBeInViewport()

      await tapBottomTab('学习')
      await expectLectureTabReady(page)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      await expect(page.locator('.kpChapterName').first()).toBeInViewport()
    })
  })

  test('chapter practice supports touch answer, submit confirmation, and settled report with axe scan', async ({
    browser,
  }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      const startChapter = page.getByRole('button', { name: /^刷本章：/ }).first()
      await startChapter.scrollIntoViewIfNeeded()
      await startChapter.tap()
      await expect(page.locator('.questionCard')).toBeVisible()

      const firstOption = page.locator('.questionCard .optBtn').first()
      await firstOption.tap()
      await expect(firstOption).toHaveAttribute('aria-pressed', 'true')

      await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).tap()
      const summaryDialog = page.getByRole('dialog', { name: '确认本轮作答' })
      await expect(summaryDialog).toBeVisible()
      await summaryDialog.getByRole('button', { name: '确认交卷', exact: true }).tap()

      await expect(page.locator('.settledOverview')).toBeVisible()
      await expect(page.getByRole('region', { name: '本轮成绩报告' })).toBeVisible()
      await expect(page).toHaveURL(/\/settled$/)
      await expectNoAxeViolations(page)

      // Grid "错题" counts only wrong/omission; skipped objective and pending subjective stay separate.
      await page.locator('footer.mobileDock .dockGridBtn').tap()
      const gridDialog = page.getByRole('dialog')
      await expect(gridDialog).toBeVisible()
      const gridFilters = gridDialog.locator('[aria-label="筛选题号"]')
      const wrongFilter = gridFilters.getByRole('button', { name: '错题', exact: true })
      await expect(wrongFilter).toBeVisible()
      const wrongCountLabels = await wrongFilter.locator('.gridFilterCount').allInnerTexts()
      expect(wrongCountLabels.every((label) => label.trim() === '0' || label.trim() === '1')).toBe(true)
      await expect(
        gridFilters.getByRole('button', { name: '待评', exact: true }).locator('.gridFilterCount'),
      ).toHaveText('4')
      await gridDialog.getByRole('button', { name: '关闭答题卡' }).tap()
      await expect(gridDialog).toHaveCount(0)
    })
  })

  test('returning from settings restores the settled question, collapsed report, and scroll via history back', async ({
    browser,
  }) => {
    await withMobilePage(browser, async (page) => {
      await openHome(page)

      const startChapter = page.getByRole('button', { name: /^刷本章：/ }).first()
      await startChapter.scrollIntoViewIfNeeded()
      await startChapter.tap()
      await expect(page.locator('.questionCard')).toBeVisible()
      await page.locator('.questionCard .optBtn').first().tap()
      await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).tap()
      const summaryDialog = page.getByRole('dialog', { name: '确认本轮作答' })
      await summaryDialog.getByRole('button', { name: '确认交卷', exact: true }).tap()
      await expect(page.locator('.settledOverview')).toBeVisible()

      await page.locator('footer.mobileDock').getByRole('button', { name: '下一题', exact: true }).tap()
      await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')
      await expect(page.locator('.settledOverview')).toHaveClass(/mobileCollapsed/)

      await page.locator('.resultPanel').getByRole('button', { name: 'AI 讲解', exact: true }).tap()
      const aiDialog = page.getByRole('dialog', { name: 'AI 讲解与错因归纳' })
      await expect(aiDialog).toBeVisible()
      const notConfiguredAlert = aiDialog.getByRole('alert')
      await expect(notConfiguredAlert).toContainText('尚未配置 AI 助手')
      const scrollBeforeSettings = await page.evaluate(() => Math.round(window.scrollY))
      expect(scrollBeforeSettings).toBeGreaterThan(0)

      await notConfiguredAlert.getByRole('button', { name: '去设置配置', exact: true }).tap()
      await expect(page.getByRole('heading', { name: '学习偏好与设置', exact: true })).toBeVisible()
      const returnBanner = page.getByRole('region', { name: '返回来源练习' })
      await expect(returnBanner).toBeVisible()
      await returnBanner.getByRole('button', { name: '返回成绩报告', exact: true }).tap()

      await expect(page.locator('.settledOverview')).toBeVisible()
      await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')
      await expect(page.locator('.settledOverview')).toHaveClass(/mobileCollapsed/)
      await expect
        .poll(() => page.evaluate(() => Math.round(window.scrollY)))
        .toBeGreaterThanOrEqual(scrollBeforeSettings - 20)

      // Return used history.back() (no duplicate practice entry): another back reaches the home page.
      await page.goBack()
      await expect(page).toHaveURL(/#\/home/)
      await expectLectureTabReady(page)
    })
  })
})
