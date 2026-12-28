import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'
import { isSubjectEntryVisible } from '../src/lib/examFocus'
import type { PackManifest } from '../src/types'

async function waitForSettledTransitions(page: Page) {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const finiteAnimations = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
    // WebKit can leave transitions inside hidden subtrees pending forever, so cap each wait
    // well above the longest app transition/spring (440ms) instead of hanging the whole test.
    await Promise.all(
      finiteAnimations.map((animation) =>
        Promise.race([
          animation.finished.catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]),
      ),
    )
  })
}

export async function expectNoAxeViolations(page: Page) {
  // Axe's target-size rule can mis-report sticky-header overlap when the page is left scrolled
  // (WebKit especially). Scan from the top deterministically before waiting for animations.
  await page.evaluate(() => window.scrollTo(0, 0))
  await waitForSettledTransitions(page)
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  const violations = results.violations

  expect(
    violations,
    violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.html).join(' | ')}`).join('\n'),
  ).toEqual([])
}

// Axe cannot determine text contrast over gradients.
export async function expectSubmitButtonContrast(page: Page) {
  const ratios = await page
    .locator('header.practiceBar')
    .getByRole('button', { name: '交卷' })
    .evaluate((button) => {
      function luminance(rgb: string) {
        const [r, g, b] = rgb
          .slice(4, -1)
          .split(',')
          .map((channel) => {
            const value = Number(channel) / 255
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
          })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }

      const { color, backgroundColor, backgroundImage } = getComputedStyle(button)
      const backgrounds =
        backgroundImage === 'none' ? [backgroundColor] : (backgroundImage.match(/rgb\([^)]+\)/g) ?? [])
      const foreground = luminance(color)
      return backgrounds.map((background) => {
        const surface = luminance(background)
        return (Math.max(foreground, surface) + 0.05) / (Math.min(foreground, surface) + 0.05)
      })
    })
  expect(ratios.length).toBeGreaterThan(0)
  expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5)
}

export async function waitForSwAndAllPacksCached(page: Page, expectedDataStamp?: string) {
  const hasReadyCache = async () => {
    const snapshot = await page.evaluate(async (stamp) => {
      if (!navigator.serviceWorker?.controller || !('caches' in window)) return null
      const keys = await caches.keys()
      const dataKey = keys.find((key) =>
        stamp ? key === `learnloop-pwa-data-${stamp}` : key.startsWith('learnloop-pwa-data-'),
      )
      if (!dataKey) return null
      const cache = await caches.open(dataKey)
      const manifestResponse = await cache.match(new URL('data/manifest.json', document.baseURI), { ignoreVary: true })
      if (!manifestResponse) return null
      const { subjects } = (await manifestResponse.json()) as PackManifest
      return { dataKey, subjects }
    }, expectedDataStamp)
    if (!snapshot) return false
    // Hidden fire subjects keep their packs for on-demand history/practice loading
    // and are intentionally excluded from background SW precache.
    const packs = snapshot.subjects
      .filter((subject) => isSubjectEntryVisible(subject.code))
      .flatMap(({ file, lectureFile }) => (lectureFile ? [file, lectureFile] : [file]))
    return page.evaluate(
      async ({ dataKey, files }) => {
        const cache = await caches.open(dataKey)
        const responses = await Promise.all(
          files.map((file) => cache.match(new URL(file, document.baseURI).href, { ignoreVary: true })),
        )
        return files.length > 0 && responses.every(Boolean)
      },
      { dataKey: snapshot.dataKey, files: packs },
    )
  }
  await expect.poll(hasReadyCache, { timeout: 20_000 }).toBe(true)
}

export async function clickMainNavigation(page: Page, name: '学习' | '记录' | '设置') {
  const desktopButton = page.locator('nav.desktopNav').getByRole('button', { name, exact: true })
  if (await desktopButton.isVisible()) {
    await desktopButton.click()
    return
  }
  await page.locator('nav.bottomTabBar').getByRole('button', { name, exact: true }).click()
}

export async function expectLectureTabReady(page: Page) {
  const lecturePanel = page.getByRole('tabpanel', { name: '跟随讲义', exact: true })
  await expect(lecturePanel.getByRole('searchbox', { name: '搜索讲次或考点关键词' })).toBeVisible()
}

export async function openAnnualPapers(page: Page) {
  await page.getByRole('tab', { name: '历年真题', exact: true }).click()
  await expect(page.getByRole('heading', { name: '2026 年真题卷', exact: true })).toBeVisible()
}

export async function triggerHomeRenderError(page: Page, message: string) {
  const kpTab = page.getByRole('tab', { name: '跟随讲义', exact: true })
  if ((await kpTab.getAttribute('aria-selected')) !== 'true') {
    await kpTab.click()
  }
  await expectLectureTabReady(page)
  const annualTab = page.getByRole('tab', { name: '历年真题', exact: true })
  await annualTab.evaluate(async (tab, crashMessage) => {
    const button = tab as HTMLButtonElement
    const round = Math.round
    Math.round = () => {
      Math.round = round
      throw new Error(crashMessage)
    }
    try {
      // Keep the fault and the tab change in the same browser task.
      button.click()
      await Promise.resolve()
    } finally {
      Math.round = round
    }
  }, message)
  const recovery = page.getByRole('region', { name: '页面渲染遇到意外异常' })
  await expect(recovery.getByRole('heading')).toBeVisible()
  await expect(recovery.getByRole('alert')).toHaveText(message)
}

export async function openDesktopPracticeSidePane(page: Page) {
  const sidePane = page.getByRole('complementary', { name: '题卡与笔记栏' })
  const toggle = page.getByRole('button', { name: '展开答题卡与笔记', exact: true })
  // PracticeView mounts asynchronously after starting a run; wait for its header before
  // deciding whether the desktop side pane is already open or needs a toggle click.
  await expect(page.locator('header.practiceBar')).toBeVisible()
  const viewport = page.viewportSize()
  if (viewport && viewport.width >= 960) {
    await expect(toggle.or(sidePane)).toBeVisible()
  }
  if (await toggle.isVisible()) {
    await toggle.click()
    await expect(sidePane).toBeVisible()
  }
  return sidePane
}

export async function getPracticeNoteInput(page: Page) {
  await openDesktopPracticeSidePane(page)
  return page.getByRole('textbox', { name: '思路与笔记', exact: true })
}

export async function jumpToQuestion(page: Page, questionNumber: number) {
  const sidePane = await openDesktopPracticeSidePane(page)
  const name = new RegExp(`^第 ${questionNumber} 题，`)
  if (await sidePane.isVisible()) {
    await sidePane.getByRole('button', { name }).click()
    return
  }
  await page.locator('footer.mobileDock .dockGridBtn').click()
  await page.getByRole('dialog').getByRole('button', { name }).click()
}
export async function clickPracticeNext(page: Page) {
  const desktopButton = page.locator('.desktopCardNav').getByRole('button', { name: '下一题', exact: true })
  if (await desktopButton.isVisible()) {
    await desktopButton.click()
    return
  }
  await page.locator('footer.mobileDock').getByRole('button', { name: '下一题', exact: true }).click()
}

export async function openHeroPracticePrefs(page: Page) {
  const panel = page.locator('#hero-practice-prefs')
  if (await panel.isVisible()) return

  const prefsTrigger = page.locator('button.heroPrefsTrigger')
  if (!(await prefsTrigger.isVisible())) {
    const overviewToggle = page.locator('.heroOverviewToggle')
    if ((await overviewToggle.isVisible()) && (await overviewToggle.getAttribute('aria-expanded')) !== 'true') {
      await overviewToggle.click()
      await expect(overviewToggle).toHaveAttribute('aria-expanded', 'true')
    }
  }

  await prefsTrigger.click()
  await expect(panel).toBeVisible()
}

export async function openKpLecture(page: Page, kpTitle: string) {
  await expect(page.locator('.lectureOverlay')).toHaveCount(0)
  const search = page.getByLabel('搜索讲次或考点关键词')
  await search.fill(kpTitle)
  const lectureButton = page.getByRole('button', { name: `查看 ${kpTitle} 讲义`, exact: true })
  await expect(lectureButton).toBeVisible()
  await lectureButton.click()
  await expect(page.locator('.lectureOverlay')).toBeVisible()
}
