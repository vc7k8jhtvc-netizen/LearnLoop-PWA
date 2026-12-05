import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { createHttpsStaticServer } from '../scripts/e2e-https-server.mjs'
import type { PackManifest } from '../src/types'

async function expectNoAxeViolations(page: Page) {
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
async function expectSubmitButtonContrast(page: Page) {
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

async function waitForSwAndAllPacksCached(page: Page, expectedDataStamp?: string) {
  const hasReadyCache = () =>
    page.evaluate(async (stamp) => {
      if (!navigator.serviceWorker?.controller || !('caches' in window)) return false
      const keys = await caches.keys()
      const dataKey = keys.find((key) =>
        stamp ? key === `learnloop-pwa-data-${stamp}` : key.startsWith('learnloop-pwa-data-'),
      )
      if (!dataKey) return false
      const cache = await caches.open(dataKey)
      const manifestResponse = await cache.match(new URL('data/manifest.json', document.baseURI), { ignoreVary: true })
      if (!manifestResponse) return false
      const { subjects } = (await manifestResponse.json()) as PackManifest
      const packs = subjects.flatMap(({ file, lectureFile }) => (lectureFile ? [file, lectureFile] : [file]))
      const responses = await Promise.all(
        packs.map((file) => cache.match(new URL(file, document.baseURI).href, { ignoreVary: true })),
      )
      return responses.length > 0 && responses.every(Boolean)
    }, expectedDataStamp)
  await expect.poll(hasReadyCache, { timeout: 20_000 }).toBe(true)
}

async function clickMainNavigation(page: Page, name: '学习' | '记录' | '设置') {
  const desktopButton = page.locator('nav.desktopNav').getByRole('button', { name, exact: true })
  if (await desktopButton.isVisible()) {
    await desktopButton.click()
    return
  }
  await page.locator('nav.bottomTabBar').getByRole('button', { name, exact: true }).click()
}

async function expectLectureTabReady(page: Page) {
  const lecturePanel = page.getByRole('tabpanel', { name: '按讲义出题', exact: true })
  await expect(lecturePanel.getByRole('searchbox', { name: '搜索讲次或考点关键词' })).toBeVisible()
}

async function openAnnualPapers(page: Page) {
  await page.getByRole('tab', { name: '历年真题', exact: true }).click()
  await expect(page.getByRole('heading', { name: '2026 年真题卷', exact: true })).toBeVisible()
}

async function triggerHomeRenderError(page: Page, message: string) {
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

async function openDesktopPracticeSidePane(page: Page) {
  const sidePane = page.getByRole('complementary', { name: '题卡与笔记栏' })
  const toggle = page.getByRole('button', { name: '展开答题卡与笔记', exact: true })
  if (await toggle.isVisible()) {
    await toggle.click()
    await expect(sidePane).toBeVisible()
  }
  return sidePane
}

async function getPracticeNoteInput(page: Page) {
  await openDesktopPracticeSidePane(page)
  return page.getByRole('textbox', { name: '思路与笔记', exact: true })
}

async function jumpToQuestion(page: Page, questionNumber: number) {
  const sidePane = await openDesktopPracticeSidePane(page)
  const name = `跳到第 ${questionNumber} 题`
  if (await sidePane.isVisible()) {
    await sidePane.getByRole('button', { name, exact: true }).click()
    return
  }
  await page.locator('footer.mobileDock .dockGridBtn').click()
  await page.getByRole('dialog').getByRole('button', { name, exact: true }).click()
}
async function clickPracticeNext(page: Page) {
  const desktopButton = page.locator('.desktopCardNav').getByRole('button', { name: '下一题', exact: true })
  if (await desktopButton.isVisible()) {
    await desktopButton.click()
    return
  }
  await page.locator('footer.mobileDock').getByRole('button', { name: '下一题', exact: true }).click()
}

async function openHeroPracticePrefs(page: Page) {
  const panel = page.locator('#hero-practice-prefs')
  if (!(await panel.isVisible())) {
    await page.locator('button.heroPrefsTrigger').click()
    await expect(panel).toBeVisible()
  }
}

test.describe('LearnLoop PWA E2E & Accessibility Regression Suite', () => {
  test('home loading, single-subject failure isolation, aria-controls stability, and keyboard tabs', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      ignoreHTTPSErrors: true,
    })
    const page = await context.newPage()
    let releaseTechnical: () => void = () => {}
    try {
      const technicalGate = new Promise<void>((resolve) => {
        releaseTechnical = resolve
      })
      let markTechnicalRequested: () => void = () => {}
      const technicalRequested = new Promise<void>((resolve) => {
        markTechnicalRequested = resolve
      })
      let failComprehensive = true

      await context.route('**/data/fire_technical.json', async (route) => {
        markTechnicalRequested()
        await technicalGate
        await route.continue()
      })
      await context.route('**/data/fire_comprehensive.json', async (route) => {
        if (failComprehensive) {
          await route.fulfill({ status: 500, body: 'Internal Server Error' })
          return
        }
        await route.continue()
      })

      await page.goto('/')

      const scopePanel = page.locator('#home-scope-panel')
      await expect(scopePanel).toHaveCount(1)
      await expect(scopePanel).toContainText('正在加载本地离线题库')
      await expectNoAxeViolations(page)

      await technicalRequested
      releaseTechnical()

      const annualTab = page.locator('#home-scope-tab-annual')
      const kpTab = page.locator('#home-scope-tab-kp')
      const bankTab = page.locator('#home-scope-tab-bank')
      await expect(kpTab).toHaveAttribute('aria-selected', 'true')
      await expectLectureTabReady(page)
      await expectNoAxeViolations(page)

      // Keyboard navigation follows the visual tab order (kp -> annual -> bank).
      await kpTab.focus()
      await page.keyboard.press('ArrowRight')
      await expect(annualTab).toBeFocused()
      await expect(annualTab).toHaveAttribute('aria-selected', 'true')
      await expect(annualTab).toHaveAttribute('tabindex', '0')
      await expect(kpTab).toHaveAttribute('tabindex', '-1')
      await expect(page.getByRole('heading', { name: '2026 年真题卷' })).toBeVisible({
        timeout: 15_000,
      })

      await page.keyboard.press('ArrowRight')
      await expect(bankTab).toBeFocused()
      await expect(bankTab).toHaveAttribute('aria-selected', 'true')

      await page.keyboard.press('ArrowLeft')
      await expect(annualTab).toBeFocused()
      await page.keyboard.press('Home')
      await expect(kpTab).toBeFocused()

      // Switch to comprehensive subject (currently mocked 500) -> isolated error state inside panel
      await page.locator('#subject-tab-fire_comprehensive').click()
      await expect(scopePanel.locator('.errorStateCard')).toBeVisible()
      await expect(scopePanel).toContainText('本地离线题库加载失败')
      await expectNoAxeViolations(page)

      // Recover failed subject independently
      failComprehensive = false
      await scopePanel.getByRole('button', { name: '重新加载题库' }).click()
      await annualTab.click()
      await expect(page.getByRole('heading', { name: '2026 年真题卷' })).toBeVisible({
        timeout: 15_000,
      })
    } finally {
      releaseTechnical()
      await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await context.close()
    }
  })

  test('cold start downloads each question pack at most once and stays quiet on SW success', async ({ page }) => {
    await page.request.post('/__e2e_metrics__/reset', { ignoreHTTPSErrors: true })

    await page.goto('/')
    await expectLectureTabReady(page)
    await waitForSwAndAllPacksCached(page)

    // Switching to comprehensive subject should use cache/preloaded pack without duplicate network fetch
    await page.locator('#subject-tab-fire_comprehensive').click()
    await expectLectureTabReady(page)

    const metricsRes = await page.request.get('/__e2e_metrics__', { ignoreHTTPSErrors: true })
    const metrics = (await metricsRes.json()) as { requestsByPath: Record<string, number> }
    expect(metrics.requestsByPath['/data/fire_technical.json']).toBe(1)
    expect(metrics.requestsByPath['/data/fire_comprehensive.json']).toBe(1)
    await expect(page.getByText('离线缓存不可用')).toHaveCount(0)
  })

  test('mobile 412x915 practice active, drawer focus restore, settled, and study revealed pass axe', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 915 })
    await page.goto('/')
    await openAnnualPapers(page)

    // Enter 2026 exam run
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()

    const dockGridBtn = page.locator('button.dockGridBtn')
    await expect(dockGridBtn).toBeInViewport({ ratio: 1 })
    await expect(dockGridBtn).toHaveAccessibleName(/打开答题卡.*1 \/ 100/)
    await expectSubmitButtonContrast(page)

    const firstOption = page.locator('.optBtn').first()
    const firstOptionContent = firstOption.locator('.optContent')
    const sizeBeforeSelect = await firstOptionContent.evaluate((el) => ({
      width: el.clientWidth,
      height: el.clientHeight,
    }))
    await firstOption.click()
    await expect(firstOption).toHaveAttribute('aria-pressed', 'true')
    await expect(firstOption.locator('.optEndMark')).toHaveCount(0)
    const sizeAfterSelect = await firstOptionContent.evaluate((el) => ({
      width: el.clientWidth,
      height: el.clientHeight,
    }))
    expect(sizeAfterSelect).toEqual(sizeBeforeSelect)
    await expect(page.getByRole('progressbar', { name: '本轮作答进度' })).toHaveAttribute('aria-valuenow', '1')
    await expectNoAxeViolations(page)

    // Open mobile question grid drawer and verify focus trap & restoration
    await dockGridBtn.click()
    const drawerDialog = page.getByRole('dialog')
    await expect(drawerDialog).toBeVisible()
    await expect(page.getByRole('button', { name: '关闭答题卡' })).toBeFocused()
    const currentAnswered = drawerDialog.locator('.qGridBtn.answered[aria-current="step"]')
    await expect(currentAnswered).toHaveCSS('color', 'rgb(255, 255, 255)')
    await expectNoAxeViolations(page)

    await page.keyboard.press('Escape')
    await expect(drawerDialog).toBeHidden()
    await expect(dockGridBtn).toBeFocused()

    // Submit through the editable pre-submit summary
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷' }).click()

    const summary = page.getByRole('dialog', { name: '确认本轮作答' })
    await expect(summary).toBeVisible()
    await expect(page.getByRole('button', { name: '关闭交卷摘要' })).toBeFocused()
    await expect(summary.locator('.summaryItem')).toHaveCount(100)
    await expectNoAxeViolations(page)

    // Both footer actions remain fully visible while the summary scrolls in landscape.
    await page.setViewportSize({ width: 667, height: 320 })
    await expect(summary.getByRole('button', { name: '确认交卷' })).toBeInViewport({ ratio: 1 })
    await expect(summary.getByRole('button', { name: '返回修改' })).toBeInViewport({ ratio: 1 })
    await summary.locator('.summaryItem').nth(1).click()
    await expect(summary).toBeHidden()
    await page.setViewportSize({ width: 412, height: 915 })
    await expect(dockGridBtn).toHaveAccessibleName(/2 \/ 100/)
    await page.locator('footer.mobileDock').getByRole('button', { name: '上一题', exact: true }).click()
    await expect(dockGridBtn).toHaveAccessibleName(/1 \/ 100/)

    await page.locator('header.practiceBar').getByRole('button', { name: '交卷' }).click()
    const reopenedSummary = page.getByRole('dialog', { name: '确认本轮作答' })
    await expect(reopenedSummary).toBeVisible()
    await reopenedSummary.getByRole('button', { name: '确认交卷' }).click()
    await expect(page.locator('.settledOverview')).toBeVisible()
    await expect(page.locator('.progressRingBg')).toHaveCSS('fill', 'none')
    const scoreRingBox = await page.locator('.settledRingWrap').boundingBox()
    const scoreRingCenterBox = await page.locator('.progressRingCenter').boundingBox()
    expect(scoreRingBox).not.toBeNull()
    expect(scoreRingCenterBox).not.toBeNull()
    expect(scoreRingCenterBox!.x).toBeGreaterThanOrEqual(scoreRingBox!.x)
    expect(scoreRingCenterBox!.y).toBeGreaterThanOrEqual(scoreRingBox!.y)
    expect(scoreRingCenterBox!.x + scoreRingCenterBox!.width).toBeLessThanOrEqual(scoreRingBox!.x + scoreRingBox!.width)
    expect(scoreRingCenterBox!.y + scoreRingCenterBox!.height).toBeLessThanOrEqual(
      scoreRingBox!.y + scoreRingBox!.height,
    )
    // Mobile topbar "错题复盘" button must retain accessible name even when visually hidden
    const topReviewBtn = page.locator('header.practiceBar button.btn.ai')
    await expect(topReviewBtn).toHaveAccessibleName('错题复盘')

    // Move to question 2 (unanswered/skipped -> missedCorrect pill visible with 正解/漏选)
    await page.locator('footer.mobileDock').getByRole('button', { name: '下一题' }).click()
    const missedOption = page.locator('.optBtn.missedCorrect').first()
    await expect(missedOption).toBeVisible()
    await expect(missedOption).toHaveAccessibleName(/正解|漏选/)

    // Post-settlement mistake annotations are persisted independently of the submitted note.
    const annotationPanel = page.locator('.mobileNoteSection .mistakeAnnotationPanel')
    await expect(annotationPanel).toBeVisible()
    const conceptReason = annotationPanel.getByRole('button', { name: '概念混淆' })
    await conceptReason.click()
    await expect(conceptReason).toHaveAttribute('aria-pressed', 'true')
    await expectNoAxeViolations(page)

    // Return home, switch to study mode, reveal answer & run axe
    await page.locator('button.practiceBackBtn').click()
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '逐题看' }).click()
    await openAnnualPapers(page)
    await page.locator('.paperCard').nth(1).getByRole('button', { name: '刷整卷' }).click()

    await page.locator('.optBtn').first().click()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.resultPanel')).toBeVisible()
    await expectNoAxeViolations(page)
  })

  test('settings backup export/import quarantines inconsistent runs and falls back cleanly without IndexedDB', async ({
    browser,
    page,
  }) => {
    await page.goto('/')
    await expectLectureTabReady(page)

    // Navigate to settings
    await clickMainNavigation(page, '设置')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expectNoAxeViolations(page)

    // Export backup and validate payload
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出进度备份' }).click(),
    ])
    const downloadPath = await download.path()
    expect(downloadPath).toBeTruthy()
    const exportedJson = JSON.parse(await fs.readFile(downloadPath!, 'utf-8')) as {
      schemaVersion: number
    }
    expect(exportedJson.schemaVersion).toBe(1)

    // Import backup containing 1 valid settled run + 1 inconsistent settled run
    const syntheticBackup = {
      schemaVersion: 1,
      updatedAt: 2000,
      activeRuns: {},
      settledRuns: {
        e2e_valid_run: {
          id: 'e2e_valid_run',
          subjectCode: 'fire_technical',
          title: 'E2E 合法历史记录',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [903662],
          items: [
            {
              questionId: 903662,
              canonicalId: 903662,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 1000,
          settledAt: 1500,
          updatedAt: 1500,
        },
        e2e_corrupt_run: {
          id: 'e2e_corrupt_run',
          subjectCode: 'fire_technical',
          title: 'E2E 畸形作弊记录',
          subtitle: '技术实务',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [903662],
          items: [
            {
              questionId: 903662,
              canonicalId: 903662,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
            {
              questionId: 903663,
              canonicalId: 903663,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 999,
          maxScore: 1,
          correctCount: 999,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: 1000,
          settledAt: 1600,
          updatedAt: 1600,
        },
      },
      deletedRunIds: {},
      questionNotes: {},
    }

    await page.locator('input[type="file"]').setInputFiles({
      name: 'synthetic-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(syntheticBackup), 'utf-8'),
    })
    await expect(page.locator('.toast')).toContainText('1 条格式异常条目被自动隔离跳过')

    await clickMainNavigation(page, '记录')
    const accentSummaryTile = page.locator('.summaryTile.accent').first()
    await expect(accentSummaryTile).toBeVisible()
    expect(await accentSummaryTile.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('linear-gradient')
    await expect(page.getByText('E2E 合法历史记录')).toBeVisible()
    await expect(page.getByText('E2E 畸形作弊记录')).toHaveCount(0)

    // Fresh context simulating private browsing where IndexedDB throws SecurityError
    const noIdbContext = await browser.newContext({ ignoreHTTPSErrors: true })
    await noIdbContext.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        get: () => ({
          open: () => {
            const req = {
              result: null,
              error: new DOMException('Access denied', 'SecurityError'),
              onupgradeneeded: null as (() => void) | null,
              onsuccess: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onblocked: null as (() => void) | null,
            }
            queueMicrotask(() => req.onerror?.())
            return req
          },
        }),
      })
    })

    const noIdbPage = await noIdbContext.newPage()
    await noIdbPage.goto('/')
    await clickMainNavigation(noIdbPage, '设置')

    await noIdbPage.getByRole('button', { name: /逐题即看/ }).click()
    await noIdbPage.getByRole('button', { name: '自定义同步仓库' }).click()
    await noIdbPage.locator('#gh-branch').fill('private-sync')
    await noIdbPage.getByRole('button', { name: '保存配置' }).click()
    await expect(noIdbPage.locator('.toast')).toContainText('仓库配置已保存到本机')

    // Reload with IDB still blocked: non-secret preferences & repo settings persist
    await noIdbPage.reload()
    await clickMainNavigation(noIdbPage, '设置')
    await expect(noIdbPage.getByRole('button', { name: /逐题即看/ })).toHaveAttribute('aria-pressed', 'true')
    await noIdbPage.getByRole('button', { name: '自定义同步仓库' }).click()
    await expect(noIdbPage.locator('#gh-branch')).toHaveValue('private-sync')

    // Attempt to save secret credentials when IDB is blocked -> explicit error, never stored in localStorage
    await noIdbPage.locator('#gh-token').fill('github_pat_e2e_secret')
    await noIdbPage.locator('#sync-passphrase').fill('SecretPass#2026')
    await noIdbPage.getByRole('button', { name: '保存配置' }).click()
    await expect(noIdbPage.locator('.toast')).toContainText('IndexedDB')
    await expect(noIdbPage.locator('.statusPill').first()).toHaveText('仅本地存储')

    const lsDump = await noIdbPage.evaluate(() => JSON.stringify(localStorage))
    expect(lsDump).not.toContain('github_pat_e2e_secret')
    expect(lsDump).not.toContain('SecretPass#2026')

    await noIdbContext.close()
  })

  test('supports offline cold reload after Service Worker precache completes', async ({ page, context }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    await waitForSwAndAllPacksCached(page)

    await context.setOffline(true)
    await page.reload()

    await expectLectureTabReady(page)
    await page.locator('#subject-tab-fire_comprehensive').click()
    await expectLectureTabReady(page)
    await clickMainNavigation(page, '设置')
    await expect(page.getByText('题库与讲义已缓存', { exact: true })).toBeVisible()
    await expect(page.getByText(/^离线题图 \d+\/\d+$/)).toBeVisible()
  })

  test('surfaces visible warning when Service Worker registration is rejected while preserving online study', async ({
    browser,
  }) => {
    const blockedSwContext = await browser.newContext({ ignoreHTTPSErrors: true })
    await blockedSwContext.addInitScript(() => {
      if ('serviceWorker' in navigator) {
        Object.defineProperty(navigator.serviceWorker, 'register', {
          configurable: true,
          value: () => Promise.reject(new Error('Blocked by policy')),
        })
      }
    })

    const page = await blockedSwContext.newPage()
    await page.goto('/')

    await expect(page.locator('.toast')).toContainText('离线缓存不可用')

    // Online practice continues to work normally
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await page.locator('button.practiceBackBtn').click()

    // Settings page also surfaces the offline-unavailable explanation
    await clickMainNavigation(page, '设置')
    await expect(page.getByText('离线缓存不可用：Blocked by policy')).toBeVisible()
    await expectNoAxeViolations(page)

    await blockedSwContext.close()
  })

  test('ErrorBoundary two-step recovery handles export failure, cancel, and confirmed reset', async ({ page }) => {
    await page.goto('/')
    await openAnnualPapers(page)

    // Seed genuine user progress in localStorage
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await page.locator('.optBtn').first().click()
    await page.waitForFunction(() => Boolean(localStorage.getItem('learnloop:progress-v1')))
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()
    // Ensure exit timer flush finishes before taking the pre-crash baseline snapshot
    await page.waitForTimeout(200)

    const savedBeforeCrash = await page.evaluate(() => localStorage.getItem('learnloop:progress-v1'))
    expect(savedBeforeCrash).toBeTruthy()

    await triggerHomeRenderError(page, 'E2E_SIMULATED_RENDER_CRASH')
    await expectNoAxeViolations(page)

    const confirmCheckbox = page.locator('#recovery-backup-confirmed')
    const resetBtn = page.getByRole('button', { name: /重置本地进度/ })
    await expect(confirmCheckbox).toBeDisabled()
    await expect(resetBtn).toBeDisabled()

    // Failure path: backup export fails -> reset aborted & local progress preserved
    await page.evaluate(() => {
      const w = window as unknown as { __origCreateObjectURL?: typeof URL.createObjectURL }
      w.__origCreateObjectURL = URL.createObjectURL.bind(URL)
      URL.createObjectURL = () => {
        throw new Error('Disk full')
      }
    })
    await page.getByRole('button', { name: /导出原始数据备份/ }).click()
    await expect(page.locator('.errorBoundaryStatus.error')).toContainText('Disk full')
    await expect(confirmCheckbox).toBeDisabled()
    await expect(resetBtn).toBeDisabled()
    expect(await page.evaluate(() => localStorage.getItem('learnloop:progress-v1'))).toBe(savedBeforeCrash)

    // Restore download + test export without confirmation, then cancel path
    await page.evaluate(() => {
      const w = window as unknown as { __origCreateObjectURL?: typeof URL.createObjectURL }
      if (w.__origCreateObjectURL) {
        URL.createObjectURL = w.__origCreateObjectURL
      }
    })

    const [backupDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /导出原始数据备份/ }).click(),
    ])
    expect(backupDownload.suggestedFilename()).toContain('learnloop-recovery-backup-')

    // Reset button remains disabled until user explicitly confirms download
    await expect(confirmCheckbox).toBeEnabled()
    await expect(resetBtn).toBeDisabled()

    await confirmCheckbox.check()
    await expect(resetBtn).toBeEnabled()
    await resetBtn.click()

    const warnRegion = page.getByRole('region', { name: '重置影响范围确认' })
    await expect(warnRegion).toBeVisible()
    await warnRegion.getByRole('button', { name: '取消重置' }).click()
    await expect(warnRegion).toBeHidden()
    expect(await page.evaluate(() => localStorage.getItem('learnloop:progress-v1'))).toBe(savedBeforeCrash)

    // Success path: confirm reset -> clears local progress and reloads cleanly
    await resetBtn.click()
    await warnRegion.getByRole('button', { name: '确认清空进度并刷新' }).click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('learnloop:progress-v1'))).toBeNull()
  })

  test.describe('Cloud auto-sync with mocked GitHub API', () => {
    test.use({ serviceWorkers: 'block' })

    test('auto-syncs unfinished practice drafts, flushes on exit, restores on startup, and recovers after offline', async ({
      page,
      context,
      browserName,
    }) => {
      let remoteContent = ''
      let remoteSha = ''
      let remoteEtag = ''
      let putCount = 0
      let lastUploadedRaw = ''

      await context.route('https://api.github.com/**', async (route) => {
        const req = route.request()
        const url = req.url()
        const method = req.method()
        const corsHeaders = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-GitHub-Api-Version, If-None-Match',
          'Access-Control-Expose-Headers': 'ETag',
        }

        if (method === 'OPTIONS') {
          await route.fulfill({ status: 204, headers: corsHeaders })
          return
        }

        if (method === 'GET' && url.includes('/git/ref/heads/')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: corsHeaders,
            body: JSON.stringify({ ref: 'refs/heads/sync' }),
          })
          return
        }

        if (method === 'GET' && url.includes('/contents/')) {
          if (!remoteContent) {
            await route.fulfill({
              status: 404,
              contentType: 'application/json',
              headers: corsHeaders,
              body: JSON.stringify({ message: 'Not Found' }),
            })
            return
          }
          if (browserName !== 'webkit' && remoteEtag && req.headers()['if-none-match'] === remoteEtag) {
            await route.fulfill({ status: 304, headers: corsHeaders })
            return
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: remoteEtag ? { ...corsHeaders, ETag: remoteEtag } : corsHeaders,
            body: JSON.stringify({
              type: 'file',
              sha: remoteSha,
              encoding: 'base64',
              content: Buffer.from(remoteContent, 'utf-8').toString('base64'),
            }),
          })
          return
        }

        if (method === 'PUT' && url.includes('/contents/')) {
          const body = JSON.parse(req.postData() ?? '{}') as { content?: string }
          lastUploadedRaw = Buffer.from(body.content ?? '', 'base64').toString('utf-8')
          remoteContent = lastUploadedRaw
          putCount += 1
          remoteSha = putCount.toString(16).padStart(40, '0')
          remoteEtag = `"e2e-etag-${putCount}"`
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: corsHeaders,
            body: JSON.stringify({ content: { sha: remoteSha } }),
          })
          return
        }

        await route.fulfill({ status: 404, headers: corsHeaders, body: '{}' })
      })

      await page.goto('/')
      await expectLectureTabReady(page)

      // 1. Configure sync credentials in Settings (auto-sync checkbox defaults to checked)
      await clickMainNavigation(page, '设置')
      await page.locator('#gh-token').fill('github_pat_e2e_autosync')
      await page.locator('#sync-passphrase').fill('AutoSyncPass#2026')
      await page.getByRole('button', { name: '保存配置' }).click()
      await expect(page.locator('.statusPill').first()).toHaveText('已开启加密同步')

      // 2. Start unfinished exam run, answer Q1 without submitting -> debounced auto-sync uploads encrypted envelope
      await clickMainNavigation(page, '学习')
      await openAnnualPapers(page)
      await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
      await page.locator('.optBtn').first().click()
      await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('header.practiceBar .syncIconBtn')).toBeVisible()
      await expectNoAxeViolations(page)

      await expect.poll(() => putCount, { timeout: 12_000 }).toBe(1)
      expect(lastUploadedRaw).not.toContain('2026 年真题卷')
      const uploadedEnv = JSON.parse(lastUploadedRaw) as { format?: string }
      expect(uploadedEnv.format).toBe('learnloop-encrypted-progress')

      // 3. Move to Q2, select option, and exit -> exit_practice flushes immediately (no 20s wait)
      await jumpToQuestion(page, 2)
      await page.locator('.optBtn').first().click()
      await page.locator('button.practiceBackBtn').click()
      await expect.poll(() => putCount, { timeout: 10_000 }).toBe(2)

      // 4. Clear local progress (preserving credentials) and reload -> startup auto-sync restores unfinished Q2
      await page.evaluate(async () => {
        localStorage.removeItem('learnloop:progress-v1')
        await new Promise<void>((resolve) => {
          const req = indexedDB.open('learnloop-pwa-db', 1)
          req.onsuccess = () => {
            const db = req.result
            const tx = db.transaction('kv', 'readwrite')
            tx.objectStore('kv').delete('progress-v1')
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onerror = () => {
              db.close()
              resolve()
            }
          }
          req.onerror = () => resolve()
        })
      })
      await page.reload()

      const resumeBtn = page.getByRole('button', { name: /继续/ }).first()
      await expect(resumeBtn).toBeVisible({ timeout: 10_000 })
      await resumeBtn.click()
      await expect(page.locator('.qOrdinalBadge')).toContainText('2')
      await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')

      // 5. Offline edit defers silently with explicit offline-dirty indicator, then online reconnect flushes
      await context.setOffline(true)
      await expect(page.locator('header.practiceBar .syncIconBtn.offline')).toBeVisible()
      await jumpToQuestion(page, 3)
      await page.locator('.optBtn').first().click()
      await expect(page.locator('header.practiceBar .syncIconBtn.offlineDirty')).toBeVisible()
      await expect(page.locator('.practiceBarTitle span')).toContainText('离线暂存')
      await page.waitForTimeout(300)
      expect(putCount).toBe(2)
      await expect(page.locator('.toast.error')).toHaveCount(0)

      await context.setOffline(false)
      await expect.poll(() => putCount, { timeout: 10_000 }).toBe(3)
      await expect(page.locator('header.practiceBar .syncIconBtn.offlineDirty')).toHaveCount(0)
    })
  })

  test('supports question/option shuffle, offline full-bank search drill, study auto-advance, and mobile swipe', async ({
    page,
  }) => {
    const packRaw = await fs.readFile('public/data/fire_technical.json', 'utf-8')
    const packData = JSON.parse(packRaw) as {
      questions: Array<{
        stem: string
        correctOptionIds: string[]
        options: Array<{ id: string; text: string }>
      }>
    }
    const answerByStem = new Map<string, string[]>(packData.questions.map((q) => [q.stem.trim(), q.correctOptionIds]))
    const optionTextMapByStem = new Map<string, Map<string, string>>(
      packData.questions.map((q) => [q.stem.trim(), new Map(q.options.map((o) => [o.id, o.text]))]),
    )

    await page.goto('/')
    await openAnnualPapers(page)

    // 1. Enable shuffleQuestions + shuffleOptions and study mode, start paper & verify original tag mapping
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '乱序出题' }).click()
    await page.getByRole('button', { name: '选项洗牌' }).click()
    await page.getByRole('button', { name: '逐题看' }).click()
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()

    const optionCount = await page.locator('.optBtn').count()
    expect(optionCount).toBeGreaterThanOrEqual(4)
    expect(optionCount).toBeLessThanOrEqual(5)
    await expect(page.locator('.optLetter')).toHaveText(
      Array.from({ length: optionCount }, (_, index) => String.fromCharCode(65 + index)),
    )
    await page.locator('.optBtn').first().click()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.optOrigTag')).toHaveCount(optionCount)
    await expect(page.locator('.origAnsHint').first()).toContainText('原卷')
    await expectNoAxeViolations(page)

    // Exit back to home and disable shuffle toggles for predictable search drill assertions
    await page.locator('button.practiceBackBtn').click()
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '乱序出题' }).click()
    await page.getByRole('button', { name: '选项洗牌' }).click()

    // 2. Switch to 全库检索 tab, search, expand answer, and launch a search drill
    await page.locator('#home-scope-tab-search').click()
    await expectNoAxeViolations(page)

    const searchInput = page.getByRole('searchbox', { name: '全题库关键词检索' })
    await searchInput.fill('防火间距')
    await expect(page.locator('mark.searchHitMark').first()).toContainText('防火间距')

    const firstExpandBtn = page.getByRole('button', { name: '查看答案与解析' }).first()
    await firstExpandBtn.click()
    await expect(page.locator('.searchExpandPanel').first()).toContainText('参考答案')

    await page.getByRole('button', { name: /组卷刷全部/ }).click()
    await expect(page.locator('.practiceBarTitle strong')).toContainText('检索「防火间距」')
    const firstSearchOption = page.locator('.optBtn').first()
    await page.keyboard.press('Shift+A')
    await expect(firstSearchOption).toHaveClass(/\bexcluded\b/)
    await expect(firstSearchOption).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('Shift+A')
    await expect(firstSearchOption).not.toHaveClass(/\bexcluded\b/)
    await expectNoAxeViolations(page)

    // 3. Enable study-mode auto-advance on correct: test cancel ("留在本题") then automatic advance
    await page.getByRole('button', { name: '答对自动跳题' }).click()

    const selectCorrectForCurrent = async () => {
      const stem = (await page.locator('.stemText').innerText()).trim()
      const correctIds = answerByStem.get(stem) ?? []
      const textMap = optionTextMapByStem.get(stem) ?? new Map<string, string>()
      expect(correctIds.length).toBeGreaterThan(0)
      for (const id of correctIds) {
        const byLetter = page
          .locator('.optBtn')
          .filter({ has: page.locator('.optLetter', { hasText: new RegExp(`^${id}$`) }) })
        if ((await byLetter.count()) === 1) {
          await byLetter.click()
        } else {
          const expectedText = textMap.get(id)
          if (expectedText) {
            await page.locator('.optBtn').filter({ hasText: expectedText }).first().click()
          }
        }
      }
    }

    await selectCorrectForCurrent()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    const notice = page.locator('.autoAdvanceNotice')
    await expect(notice).toBeVisible()
    await notice.getByRole('button', { name: '留在本题' }).click()
    await expect(notice).toBeHidden()
    await page.waitForTimeout(1_050)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('1')

    await clickPracticeNext(page)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')

    await selectCorrectForCurrent()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('3', { timeout: 3_000 })

    // 4. Mobile 412x915 horizontal touch swipe navigation & vertical-scroll immunity
    await page.setViewportSize({ width: 412, height: 915 })
    await expectNoAxeViolations(page)

    const swipeOnReadingPane = async (dx: number, dy: number) => {
      await page.evaluate(
        ({ dx: deltaX, dy: deltaY }) => {
          const pane = document.querySelector('main.readingPane')
          if (!pane) throw new Error('Missing readingPane')
          const startX = 240
          const startY = 300
          const mkTouch = (x: number, y: number) => {
            try {
              return new Touch({ identifier: 1, target: pane, clientX: x, clientY: y })
            } catch {
              return { identifier: 1, target: pane, clientX: x, clientY: y }
            }
          }
          const dispatchTouch = (type: string, touches: unknown[], changedTouches: unknown[]) => {
            try {
              pane.dispatchEvent(
                new TouchEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  touches: touches as Touch[],
                  changedTouches: changedTouches as Touch[],
                }),
              )
            } catch {
              const ev = new Event(type, { bubbles: true, cancelable: true })
              Object.defineProperty(ev, 'touches', { value: touches })
              Object.defineProperty(ev, 'changedTouches', { value: changedTouches })
              pane.dispatchEvent(ev)
            }
          }

          dispatchTouch('touchstart', [mkTouch(startX, startY)], [mkTouch(startX, startY)])
          dispatchTouch(
            'touchmove',
            [mkTouch(startX + deltaX / 2, startY + deltaY / 2)],
            [mkTouch(startX + deltaX / 2, startY + deltaY / 2)],
          )
          dispatchTouch('touchend', [], [mkTouch(startX + deltaX, startY + deltaY)])
        },
        { dx, dy },
      )
    }

    // Vertical scroll gesture must NOT switch questions
    await swipeOnReadingPane(6, -150)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('3')

    // Swipe right -> previous question (2)
    await swipeOnReadingPane(180, 10)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')

    // Swipe left -> next question (3)
    await swipeOnReadingPane(-180, 10)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('3')

    // Verify mobile 4-tab bar passes axe at 412px
    await page.locator('button.practiceBackBtn').click()
    await expectNoAxeViolations(page)
  })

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
    const kpLayout = await page.evaluate(() => {
      const vw = window.innerWidth
      const rows = Array.from(document.querySelectorAll('.kpRow'))
      const maxRowRight = rows.reduce((max, el) => Math.max(max, el.getBoundingClientRect().right), 0)
      const firstStartBtn = document.querySelector('.kpRow .kpStartBtn')
      const firstTrack = document.querySelector('.kpRow .kpMiniTrack')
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

  test('11. v1.3 + v1.4 workflows: mock exam timer, flag/star, KP drill, diagnostics, cross-subject search, presets, font scale, and hash back', async ({
    page,
  }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    await expect.poll(() => new URL(page.url()).pathname).toBe('/')

    // 1. Launch 120-pt random mock exam, verify timer, Flag via F key, and Star toggle
    const mockTrigger = page.getByRole('button', { name: '仿真模考', exact: true })
    await mockTrigger.click()
    const mockDialog = page.getByRole('dialog', { name: '跨年仿真模考' })
    await expect(mockDialog.getByRole('button', { name: '均衡随机' })).toHaveAttribute('aria-pressed', 'true')
    await mockDialog.getByRole('button', { name: '薄弱/未做优先' }).click()
    await page.keyboard.press('Escape')
    await expect(mockDialog).toHaveCount(0)
    await expect(mockTrigger).toBeFocused()
    await mockTrigger.click()
    await mockDialog.getByRole('button', { name: '薄弱/未做优先' }).click()
    await mockDialog.getByRole('button', { name: '开始仿真模考' }).click()

    await expect(page.locator('.practiceTimerBtn')).toBeVisible()
    expect(new URL(page.url()).hash).toMatch(/^#\/practice\//)
    expect(new URL(page.url()).pathname).toBe('/')

    await page.locator('.optBtn').first().click()
    await page.keyboard.press('f')
    const flagBtn = page.locator('button.qActionBtn', { hasText: '已标疑' })
    await expect(flagBtn).toHaveAttribute('aria-pressed', 'true')

    const starBtn = page.locator('button.qActionBtn[title="加入收藏夹"]')
    await starBtn.click()
    await expect(page.locator('button.qActionBtn.starred')).toHaveAttribute('aria-pressed', 'true')

    await clickPracticeNext(page)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')

    // 2. Grid flagged filter works on both desktop split pane and mobile drawer
    const sidePane = await openDesktopPracticeSidePane(page)
    const desktopGrid = sidePane.locator('.sidePaneGridBox')
    if (await desktopGrid.isVisible()) {
      await desktopGrid.getByRole('button', { name: '疑', exact: true }).click()
      await expect(desktopGrid.locator('button.qGridBtn.flagged')).toHaveCount(1)
      await desktopGrid.getByRole('button', { name: '全', exact: true }).click()
    } else {
      await page.locator('footer.mobileDock .dockGridBtn').click()
      const drawer = page.getByRole('dialog')
      await drawer.getByRole('button', { name: '存疑', exact: true }).click()
      await expect(drawer.locator('button.qGridBtn.flagged')).toHaveCount(1)
      await drawer.getByRole('button', { name: '全部', exact: true }).click()
      await drawer.getByRole('button', { name: '关闭答题卡' }).click()
    }

    // 3. Submit summary modal: verify 4 stats & flagged filter, then submit
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).click()
    const summaryDialog = page.getByRole('dialog')
    await expect(summaryDialog.locator('.summaryStat')).toHaveCount(4)
    await summaryDialog.getByRole('button', { name: '仅存疑 (1)' }).click()
    await expect(summaryDialog.locator('.summaryItem')).toHaveCount(1)
    await summaryDialog.getByRole('button', { name: '确认交卷' }).click()

    // 4. Settled overview: check flagged meta, interactive KP chip panel, axe, and Browser Back
    await expect(page.locator('[aria-label="本轮成绩报告"]')).toBeVisible()
    await expect(page.locator('.settledTimeMeta')).toContainText('标疑 1 题')
    await expectNoAxeViolations(page)

    let foundKpChip = false
    for (let step = 0; step < 5; step++) {
      const kpChip = page.locator('.kpTagChip.interactive').first()
      if ((await kpChip.count()) > 0) {
        await kpChip.click()
        await expect(page.locator('.kpQuickPanel')).toBeVisible()
        foundKpChip = true
        break
      }
      await clickPracticeNext(page)
    }
    expect(foundKpChip).toBe(true)

    // Jump to skipped Q2 and record a structured mistake reason for History diagnostics verification
    await jumpToQuestion(page, 2)
    const desktopAnnotationPanel = page.locator('.sidePane .mistakeAnnotationPanel')
    const visibleAnnotationPanel = (await desktopAnnotationPanel.isVisible())
      ? desktopAnnotationPanel
      : page.locator('.mobileNoteSection .mistakeAnnotationPanel')
    await expect(visibleAnnotationPanel).toBeVisible()
    await visibleAnnotationPanel.getByRole('button', { name: '概念混淆' }).click()
    await expect(visibleAnnotationPanel.getByRole('button', { name: '概念混淆' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await page.goBack()
    await expect(page.locator('.learningHeroCard')).toBeVisible()
    expect(new URL(page.url()).pathname).toBe('/')
    expect(new URL(page.url()).hash).toBe('#/home')

    // 5. Home tabs: Annual paper sub-actions toggle, KP sort select, WrongBank 3-way tabs & sub-filters, Cross-subject search
    await openAnnualPapers(page)
    const firstPaperRow = page.locator('.paperCard').first()
    await firstPaperRow.getByRole('button', { name: '展开 2026 年专项入口' }).click()
    await expect(firstPaperRow.getByRole('button', { name: /仅多选/ })).toBeVisible()
    await firstPaperRow.getByRole('button', { name: '展开 2026 年专项入口' }).click()

    const scopeTabs = page.getByRole('tablist', { name: '学习方式' })
    const lectureTab = scopeTabs.getByRole('tab', { name: '按讲义出题', exact: true })
    await expect(scopeTabs.getByRole('tab').first()).toHaveText('按讲义出题')
    await scopeTabs.getByRole('tab', { name: '历年真题' }).focus()
    await page.keyboard.press('ArrowLeft')
    await expect(lectureTab).toBeFocused()
    await expect(lectureTab).toHaveAttribute('aria-selected', 'true')
    const sortSelect = page.locator('select[aria-label="讲义考点排序方式"]')
    await expect(sortSelect).toHaveValue('order')
    await expect(page.locator('.kpRow').first()).toContainText('第01讲')
    await page.locator('.modeSegment.compact button').last().focus()
    await page.keyboard.press('Tab')
    await expect(sortSelect).toBeFocused()
    const sortFocusStyles = await sortSelect.evaluate((el) => {
      const selectStyle = getComputedStyle(el)
      const wrap = el.closest('.kpSortSelectWrap')
      const wrapStyle = wrap ? getComputedStyle(wrap) : null
      return {
        outlineStyle: selectStyle.outlineStyle,
        wrapShadow: wrapStyle?.boxShadow ?? 'none',
      }
    })
    expect(sortFocusStyles.outlineStyle !== 'none' || sortFocusStyles.wrapShadow !== 'none').toBe(true)
    await sortSelect.selectOption('wrong_desc')
    await expect(sortSelect).toHaveValue('wrong_desc')
    // Verify textbook part pill filter and exposed zero-question offline lecture row
    await page.locator('[aria-label="考点课程分类"]').getByRole('button', { name: '第一篇 消防基础知识' }).click()
    await expect(page.locator('.kpRow.lectureOnlyRow').first()).toContainText('暂无近6年真题')
    await expectNoAxeViolations(page)

    await page.locator('#home-scope-tab-bank').click()
    await expect(page.locator('[aria-label="错题细分筛选"]')).toBeVisible()
    const starredTab = page.locator('[aria-label="错题与笔记筛选"]').getByRole('button', { name: /收藏夹 \(1\)/ })
    await starredTab.click()
    await expect(starredTab).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[aria-label="错题细分筛选"]')).toHaveCount(0)
    await expect(page.locator('.bankItem')).toHaveCount(1)

    await page.locator('#home-scope-tab-search').click()
    const crossBtn = page.getByRole('button', { name: /两科联查/ })
    await expect(crossBtn).toBeVisible({ timeout: 10_000 })
    await crossBtn.click()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('防火间距')
    await expect(page.locator('.bankSubjectTag').first()).toBeVisible()

    // Switch to 2026 offline lecture search, filter tables, and open LectureDrawer
    await page
      .locator('[aria-label="检索目标"]')
      .getByRole('button', { name: /2026 讲义/ })
      .click()
    await expect(page.locator('.lectureHitCard').first()).toBeVisible({ timeout: 10_000 })
    await page.locator('[aria-label="讲义检索范围"]').getByRole('button', { name: '仅规范表格' }).click()
    await expect(page.locator('.lectureHitCard').first()).toBeVisible()
    await page
      .locator('.lectureHitCard')
      .first()
      .getByRole('button', { name: /翻看讲义/ })
      .click()
    const lectureDialog = page.locator('.lectureSheet[role="dialog"]')
    await expect(lectureDialog).toBeVisible()
    await expect(lectureDialog.locator('.lectureSearchInput')).toHaveValue('防火间距')
    await lectureDialog.getByRole('button', { name: '显示本讲全文' }).click()
    // Toggle table numeric cloze mode & verify tap-to-reveal chip
    const clozeBtn = lectureDialog.getByRole('button', { name: '数字挖空' })
    await expect(clozeBtn).toBeVisible()
    await clozeBtn.click()
    const firstClozeChip = lectureDialog.locator('.tableClozeChip').first()
    await expect(firstClozeChip).toHaveText('···')
    await firstClozeChip.click()
    await expect(firstClozeChip).toHaveClass(/revealed/)
    await expect(firstClozeChip).not.toHaveText('···')
    await expectNoAxeViolations(page)
    await lectureDialog.getByRole('button', { name: '显示数字' }).click()
    const firstExampleToggle = lectureDialog.locator('.lectureExampleToggle').first()
    if ((await firstExampleToggle.count()) > 0) {
      await firstExampleToggle.click()
      const showAnsBtn = lectureDialog.locator('.lectureExampleAnsBtn').first()
      if ((await showAnsBtn.count()) > 0) {
        await expect(lectureDialog.locator('.lectureExampleAnswerBox')).toHaveCount(0)
        await showAnsBtn.click()
        await expect(lectureDialog.locator('.lectureExampleAnswerBox').first()).toBeVisible()
      }
    }
    await expectNoAxeViolations(page)
    await page.keyboard.press('Escape')
    await expect(lectureDialog).toBeHidden()

    // 6. History diagnostics SVG + mistake reason profile + axe
    await clickMainNavigation(page, '记录')
    await expect(page.locator('[aria-label="做题诊断看板"]')).toBeVisible()
    await expect(page.locator('svg.trendChartSvg')).toBeVisible()
    const mistakeDiag = page.locator('[aria-label="错因画像统计"]')
    await expect(mistakeDiag).toBeVisible()
    await expect(mistakeDiag).toContainText('概念混淆')
    await expectNoAxeViolations(page)

    // 7. Settings: font scale, AI presets, Markdown export buttons + axe
    await clickMainNavigation(page, '设置')
    await page.locator('[aria-label="阅读字号"]').getByRole('button', { name: /较大/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', 'large')

    await page.locator('[aria-label="AI 复盘模板预设"]').getByRole('button', { name: '规范数值对比表' }).click()
    await expect(page.getByRole('textbox', { name: 'AI 复盘提示词模板' })).toHaveValue(/横向对比分析/)
    await expect(page.getByRole('button', { name: '导出复习手册 (.md)' })).toBeVisible()
    await expectNoAxeViolations(page)
  })

  test.describe('Dual-tab concurrent storage merge', () => {
    test.use({ serviceWorkers: 'block' })

    test('12. Dual-tab concurrent note edits preserve notes from both tabs', async ({ page, context }) => {
      await page.goto('/')
      await openAnnualPapers(page)

      // Tab A starts the 2026 exam run
      await page.locator('.paperCard').nth(0).getByRole('button', { name: '刷整卷' }).click()
      await expect(page.locator('.questionCard')).toBeVisible()

      // Tab B opens and starts a distinct active run (2025 exam run) so cursors do not conflict
      const tabB = await context.newPage()
      await tabB.goto('/')
      await openAnnualPapers(tabB)
      await tabB.locator('.paperCard').nth(1).getByRole('button', { name: '刷整卷' }).click()
      await expect(tabB.locator('.questionCard')).toBeVisible()

      const noteA = await getPracticeNoteInput(page)
      const noteB = await getPracticeNoteInput(tabB)

      // Write and blur concurrent notes in both tabs at the same time
      await Promise.all([
        (async () => {
          await noteA.fill('标签页A并发笔记-2026Q1')
          await noteA.blur()
        })(),
        (async () => {
          await noteB.fill('标签页B并发笔记-2025Q1')
          await noteB.blur()
        })(),
      ])
      await expect(noteA).toHaveValue('标签页A并发笔记-2026Q1')
      await expect(noteB).toHaveValue('标签页B并发笔记-2025Q1')

      // Wait until persisted storage reflects BOTH notes
      const hasBothPersistedNotes = () =>
        page.evaluate(async () => {
          const localRaw = localStorage.getItem('learnloop:progress-v1') ?? ''
          if (localRaw.includes('标签页A并发笔记-2026Q1') && localRaw.includes('标签页B并发笔记-2025Q1')) {
            return true
          }
          return await new Promise<boolean>((resolve) => {
            const req = indexedDB.open('learnloop-pwa-db', 1)
            req.onsuccess = () => {
              const db = req.result
              if (!db.objectStoreNames.contains('kv')) {
                db.close()
                resolve(false)
                return
              }
              const tx = db.transaction('kv', 'readonly')
              const getReq = tx.objectStore('kv').get('progress-v1')
              getReq.onsuccess = () => {
                const raw = JSON.stringify(getReq.result ?? '')
                db.close()
                resolve(raw.includes('标签页A并发笔记-2026Q1') && raw.includes('标签页B并发笔记-2025Q1'))
              }
              getReq.onerror = () => {
                db.close()
                resolve(false)
              }
            }
            req.onerror = () => resolve(false)
          })
        })
      await expect.poll(hasBothPersistedNotes).toBe(true)

      await tabB.close()
      await page.reload()
      await expect(page.locator('.questionCard')).toBeVisible()
      await expect(await getPracticeNoteInput(page)).toHaveValue('标签页A并发笔记-2026Q1')

      // Return home and open Tab B's 2025 run to verify its note survived concurrent merge as well
      await page.locator('button.practiceBackBtn').click()
      await expect(page.locator('.learningHeroCard')).toBeVisible()
      const extraToggle = page.locator('button.extraResumeToggle')
      if (await extraToggle.isVisible()) {
        await extraToggle.click()
      }
      const primaryResume2025 = page
        .getByRole('region', { name: '学习进度概览' })
        .filter({ has: page.getByRole('heading', { name: '2025年真题整卷', exact: true }) })
        .getByRole('button', { name: '继续刷题', exact: true })
      const extraResume2025 = page
        .locator('.resumeCard', { hasText: '2025年真题整卷' })
        .getByRole('button', { name: '继续', exact: true })
      const resume2025 = primaryResume2025.or(extraResume2025)
      await expect(resume2025).toBeVisible()
      await resume2025.click()
      await expect(page.locator('.questionCard')).toBeVisible()
      await expect(await getPracticeNoteInput(page)).toHaveValue('标签页B并发笔记-2025Q1')
    })
  })

  test('13. ErrorBoundary recovery backup can be exported, reset, and imported back in Settings', async ({ page }) => {
    await page.goto('/')
    await openAnnualPapers(page)

    // Seed note + option selection in an active run
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await page.locator('.optBtn').first().click()
    const noteInput = await getPracticeNoteInput(page)
    await noteInput.fill('崩溃恢复备份验证笔记')
    await noteInput.blur()
    await page.waitForFunction(() =>
      (localStorage.getItem('learnloop:progress-v1') ?? '').includes('崩溃恢复备份验证笔记'),
    )
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()

    await triggerHomeRenderError(page, 'E2E_RECOVERY_IMPORT_CRASH')

    // Export recovery snapshot and verify format
    const [backupDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /导出原始数据备份/ }).click(),
    ])
    const downloadPath = await backupDownload.path()
    expect(downloadPath).toBeTruthy()
    const exportedRaw = await fs.readFile(downloadPath!, 'utf-8')
    const exportedJson = JSON.parse(exportedRaw) as { format?: string }
    expect(exportedJson.format).toBe('learnloop-recovery-snapshot')

    // Confirm two-step reset
    await page.locator('#recovery-backup-confirmed').check()
    await page.getByRole('button', { name: /重置本地进度/ }).click()
    const warnRegion = page.getByRole('region', { name: '重置影响范围确认' })
    await warnRegion.getByRole('button', { name: '确认清空进度并刷新' }).click()

    await expect(page.locator('.learningHeroCard')).toBeVisible()
    await expect(page.getByRole('button', { name: /继续/ })).toHaveCount(0)

    // Import recovery snapshot directly in Settings
    await clickMainNavigation(page, '设置')
    await page.locator('input[type="file"]').setInputFiles({
      name: backupDownload.suggestedFilename(),
      mimeType: 'application/json',
      buffer: Buffer.from(exportedRaw, 'utf-8'),
    })
    await expect(page.locator('.toast')).toContainText('备份恢复完成：恢复 2 条有效内容，跳过 0 条重复或无效记录。')

    // Verify note & active draft are fully restored
    await clickMainNavigation(page, '学习')
    const resumeBtn = page.getByRole('button', { name: /继续/ }).first()
    await expect(resumeBtn).toBeVisible()
    await resumeBtn.click()
    await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')
    await expect(await getPracticeNoteInput(page)).toHaveValue('崩溃恢复备份验证笔记')
  })

  test('13b. History archive export, prune, and re-import restores tombstoned settled runs', async ({ page }) => {
    const oldSettledAt = Date.UTC(2020, 0, 1)
    const seededProgress = {
      schemaVersion: 1,
      updatedAt: oldSettledAt,
      activeRuns: {},
      settledRuns: {
        archive_restore_e2e: {
          id: 'archive_restore_e2e',
          subjectCode: 'fire_technical',
          title: '归档恢复回归卷',
          subtitle: '技术实务 · 共 1 题',
          scopeKind: 'annual',
          mode: 'exam',
          questionIds: [903662],
          items: [
            {
              questionId: 903662,
              canonicalId: 903662,
              selected: ['A'],
              correctOptionIds: ['A'],
              outcome: 'correct',
              earnedScore: 1,
              maxScore: 1,
              note: '',
              noteUpdatedAt: 0,
            },
          ],
          totalScore: 1,
          maxScore: 1,
          correctCount: 1,
          omissionCount: 0,
          wrongCount: 0,
          skippedCount: 0,
          startedAt: oldSettledAt - 60_000,
          settledAt: oldSettledAt,
          updatedAt: oldSettledAt,
        },
      },
      deletedRunIds: {},
      questionNotes: {},
    }
    await page.addInitScript((progress) => {
      localStorage.setItem(
        'learnloop:progress-v1',
        JSON.stringify({ __v: 1, revision: 1, savedAt: Date.now(), data: progress }),
      )
    }, seededProgress)

    await page.goto('/')
    await expectLectureTabReady(page)
    await clickMainNavigation(page, '设置')
    await page.getByRole('button', { name: '历史轮次归档与保留' }).click()
    const archiveRegion = page.getByRole('region', { name: '历史轮次归档与保留' })
    await archiveRegion.locator('#history-retention-policy').selectOption('days_90')
    await expect(archiveRegion).toContainText('将导出并归档 1 轮早期记录')

    const [archiveDownload] = await Promise.all([
      page.waitForEvent('download'),
      archiveRegion.getByRole('button', { name: '第一步：导出归档文件' }).click(),
    ])
    const confirmArchiveRegion = page.getByRole('region', { name: '归档精简二次确认' })
    await expect(confirmArchiveRegion).toBeVisible()
    await confirmArchiveRegion.getByRole('checkbox').check()
    await confirmArchiveRegion.getByRole('button', { name: '第二步：确认精简本地记录' }).click()
    const archivePath = await archiveDownload.path()
    expect(archivePath).toBeTruthy()
    const archiveRaw = await fs.readFile(archivePath!, 'utf-8')
    expect(JSON.parse(archiveRaw).format).toBe('learnloop-history-archive')

    await expect(page.locator('.dataStatChip', { hasText: '已结算轮次' }).locator('strong')).toHaveText('0')

    await page.locator('input[type="file"]').setInputFiles({
      name: archiveDownload.suggestedFilename(),
      mimeType: 'application/json',
      buffer: Buffer.from(archiveRaw, 'utf-8'),
    })
    await expect(page.locator('.toast')).toContainText('历史归档已恢复 1 轮记录')
    await expect(page.locator('.dataStatChip', { hasText: '已结算轮次' }).locator('strong')).toHaveText('1')

    await clickMainNavigation(page, '记录')
    await expect(page.getByText('归档恢复回归卷').first()).toBeVisible()
  })

  test('14. Two-release Service Worker upgrade keeps shell and data consistent through update and offline cold start', async ({
    browser,
  }) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'learnloop-sw-upgrade-'))
    const v1Dir = path.join(tmpDir, 'v1')
    const v2Dir = path.join(tmpDir, 'v2')
    await fs.cp('dist', v1Dir, { recursive: true })
    await fs.cp('dist', v2Dir, { recursive: true })

    const sourceIndex = await fs.readFile(path.join(v1Dir, 'index.html'), 'utf-8')
    const v1Entry = sourceIndex.match(/<script\b[^>]*type="module"[^>]*src="(\.\/assets\/[^"]+)"/)?.[1]
    if (!v1Entry) throw new Error('Production fixture is missing its module entry')
    const shortSha = (content: string | Buffer) =>
      crypto.createHash('sha256').update(content).digest('hex').slice(0, 12)
    const v2Entry = './assets/index-v2Test01.js'
    const gateEntry = './assets/e2e-boot-v1Test01.js'
    const gateSource = [
      'const boot = () => import(' + JSON.stringify('./' + path.basename(v1Entry)) + ');',
      'if (location.hash === "#/e2e-hold-old-entry") {',
      '  document.documentElement.dataset.entryPaused = "true";',
      '  addEventListener("e2e-enter-old-app", () => { history.replaceState(null, "", "#/home"); void boot(); }, { once: true });',
      '} else { void boot(); }',
    ].join('\n')
    const v1Index = sourceIndex.replace(v1Entry, gateEntry)
    await fs.writeFile(path.join(v1Dir, gateEntry), gateSource, 'utf-8')
    await fs.writeFile(path.join(v1Dir, 'index.html'), v1Index, 'utf-8')

    await fs.rename(path.join(v2Dir, v1Entry), path.join(v2Dir, v2Entry))
    const v2Index = sourceIndex
      .replace(v1Entry, v2Entry)
      .replace('</head>', '  <meta name="x-e2e-release" content="v2" />\n  </head>')
    await fs.writeFile(path.join(v2Dir, 'index.html'), v2Index, 'utf-8')

    const v2PackPath = path.join(v2Dir, 'data', 'fire_technical.json')
    const v2Pack = JSON.parse(await fs.readFile(v2PackPath, 'utf-8')) as Record<string, unknown>
    v2Pack.baseline = 'v2-upgrade-e2e'
    const v2PackText = JSON.stringify(v2Pack, null, 2) + '\n'
    await fs.writeFile(v2PackPath, v2PackText, 'utf-8')
    const v2PackSha = crypto
      .createHash('sha256')
      .update(v2PackText.replace(/\r\n/g, '\n'), 'utf-8')
      .digest('hex')
      .slice(0, 12)

    const v1ManifestRaw = await fs.readFile(path.join(v1Dir, 'data', 'manifest.json'), 'utf-8')
    const v1DataStamp = crypto
      .createHash('sha256')
      .update(v1ManifestRaw.replace(/\r\n/g, '\n'), 'utf-8')
      .digest('hex')
      .slice(0, 12)

    const v2Manifest = JSON.parse(v1ManifestRaw) as {
      updatedAt: string
      subjects: Array<{ code: string; sha: string }>
    }
    v2Manifest.updatedAt = '2026-12-01T14:00:00Z'
    for (const sub of v2Manifest.subjects) {
      if (sub.code === 'fire_technical') sub.sha = v2PackSha
    }
    const v2ManifestText = JSON.stringify(v2Manifest, null, 2) + '\n'
    await fs.writeFile(path.join(v2Dir, 'data', 'manifest.json'), v2ManifestText, 'utf-8')
    const v2DataStamp = crypto
      .createHash('sha256')
      .update(v2ManifestText.replace(/\r\n/g, '\n'), 'utf-8')
      .digest('hex')
      .slice(0, 12)

    const v1SwRaw = await fs.readFile(path.join(v1Dir, 'sw.js'), 'utf-8')
    const buildStampMatch = v1SwRaw.match(/learnloop-pwa-([a-f0-9]+)-[a-f0-9]+/)
    expect(buildStampMatch?.[1]).toBeTruthy()
    const v1BuildStamp = buildStampMatch![1]
    const v2BuildStamp = crypto
      .createHash('sha256')
      .update(`${v1BuildStamp}:${v2Index}`, 'utf-8')
      .digest('hex')
      .slice(0, 12)
    const v1PackSha = (JSON.parse(v1ManifestRaw) as typeof v2Manifest).subjects.find(
      (sub) => sub.code === 'fire_technical',
    )!.sha
    const replaceShellHashes = (source: string, index: string, entry: string, newEntry: string, keepEntry: boolean) =>
      source.replace(/const SHELL_HASHES = (\{[^\n]+\})/, (_line, raw: string) => {
        const hashes = JSON.parse(raw) as Record<string, string>
        const entrySha = hashes[entry]
        if (!keepEntry) delete hashes[entry]
        hashes[newEntry] = keepEntry ? shortSha(gateSource) : entrySha
        hashes['./'] = hashes['./index.html'] = shortSha(index)
        return 'const SHELL_HASHES = ' + JSON.stringify(hashes)
      })
    const v1Sw = replaceShellHashes(v1SwRaw, v1Index, v1Entry, gateEntry, true).replace(
      /const BUILD_ASSETS = (\[[^\n]+\])/,
      (_line, raw: string) => 'const BUILD_ASSETS = ' + JSON.stringify([...(JSON.parse(raw) as string[]), gateEntry]),
    )
    await fs.writeFile(path.join(v1Dir, 'sw.js'), v1Sw, 'utf-8')
    const v2Sw = replaceShellHashes(v1SwRaw, v2Index, v1Entry, v2Entry, false)
      .replace(/const BUILD_ASSETS = (\[[^\n]+\])/, (line) => line.replace(v1Entry, v2Entry))
      .replaceAll(v1BuildStamp, v2BuildStamp)
      .replaceAll(v1DataStamp, v2DataStamp)
      .replaceAll(v1PackSha, v2PackSha)
    await fs.writeFile(path.join(v2Dir, 'sw.js'), v2Sw, 'utf-8')

    const srv = await createHttpsStaticServer({ rootDir: v1Dir, port: 0 })
    const isoContext = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await isoContext.newPage()

    try {
      // 1. Install v1 and verify v1 shell + v1 caches
      await page.goto(srv.url)
      await expectLectureTabReady(page)
      await waitForSwAndAllPacksCached(page, v1DataStamp)
      expect(await page.locator('meta[name="x-e2e-release"]').count()).toBe(0)

      // 2. Deploy v2 on server, trigger update check, verify v1 stays atomic before activating v2
      srv.setRootDir(v2Dir)
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration()
        await reg?.update()
      })
      await expect(page.locator('.updateBanner')).toBeVisible({ timeout: 10_000 })

      // Reloading before clicking update keeps v1 HTML + v1 data consistent (never mixes v2 HTML with v1 data)
      await page.reload()
      await expectLectureTabReady(page)
      expect(await page.locator('meta[name="x-e2e-release"]').count()).toBe(0)
      await expect(page.locator('.updateBanner')).toBeVisible({ timeout: 10_000 })

      const oldPage = await isoContext.newPage()
      await oldPage.goto(srv.url + '#/e2e-hold-old-entry')
      await expect(oldPage.locator('html')).toHaveAttribute('data-entry-paused', 'true')

      // 3. Activate v2 via "立即更新并刷新" -> reloads into v2 shell + v2 data
      await page.getByRole('button', { name: '立即更新并刷新' }).click()
      await expect(page.locator('meta[name="x-e2e-release"]')).toHaveAttribute('content', 'v2', {
        timeout: 10_000,
      })
      await waitForSwAndAllPacksCached(page, v2DataStamp)

      // 4. Go offline and reload -> v2 HTML + v2 data, with v1 retained for older tabs still booting.
      await isoContext.setOffline(true)
      await oldPage.evaluate(() => window.dispatchEvent(new Event('e2e-enter-old-app')))
      await expectLectureTabReady(oldPage)
      await page.reload()
      await expect(page.locator('meta[name="x-e2e-release"]')).toHaveAttribute('content', 'v2')
      await expectLectureTabReady(page)

      const cacheKeys = await page.evaluate(() => caches.keys())
      expect(cacheKeys).toContain(`learnloop-pwa-${v2BuildStamp}-${v2DataStamp}`)
      expect(cacheKeys).toContain(`learnloop-pwa-data-${v2DataStamp}`)
      expect(cacheKeys).toContain(`learnloop-pwa-${v1BuildStamp}-${v1DataStamp}`)
      expect(cacheKeys).toContain(`learnloop-pwa-data-${v1DataStamp}`)
    } finally {
      await isoContext.close()
      await srv.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('15. Settings high-risk clear learning records enforces two-step confirmation, preserves or wipes notes as selected, and passes axe', async ({
    page,
  }) => {
    await page.goto('/')
    await openAnnualPapers(page)

    // Seed an active run and a note
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    await page.locator('.optBtn').first().click()
    const noteInput = await getPracticeNoteInput(page)
    await noteInput.fill('待高危清除验证笔记')
    await noteInput.blur()
    await page.waitForFunction(() =>
      (localStorage.getItem('learnloop:progress-v1') ?? '').includes('待高危清除验证笔记'),
    )
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()
    await expect(page.getByRole('button', { name: /继续/ }).first()).toBeVisible()

    // Open Settings and verify payload health / history archive retention + high-risk clear warning & baseline stats
    await clickMainNavigation(page, '设置')
    await expect(page.locator('.archiveRetentionRow')).toContainText('同步载荷：')
    await page.getByRole('button', { name: '历史轮次归档与保留' }).click()
    const archiveRegion = page.getByRole('region', { name: '历史轮次归档与保留' })
    await expect(archiveRegion).toBeVisible()
    await expect(archiveRegion.locator('#history-retention-policy')).toBeVisible()
    const clearTrigger = page.getByRole('button', { name: '清除学习记录…' })
    await expect(clearTrigger).toBeVisible()
    await expect(page.getByLabel(/同时清除全部题目笔记/)).toHaveCount(0)
    await expect(page.locator('.dataStatChip', { hasText: '进行中草稿' }).locator('strong')).toHaveText('1')
    await expect(page.locator('.dataStatChip', { hasText: '题目笔记' }).locator('strong')).toHaveText('1')
    await expectNoAxeViolations(page)

    // First click opens two-step confirmation; confirm button stays disabled until checkbox is checked
    await clearTrigger.click()
    const clearDialog = page.getByRole('dialog', { name: '清除学习记录' })
    await expect(clearDialog.getByText('此操作无法撤销。')).toBeVisible()
    await expect(clearDialog.getByRole('button', { name: '取消' })).toBeFocused()
    await clearDialog.getByLabel(/同时清除全部题目笔记/).check()
    await page.keyboard.press('Escape')
    await expect(clearDialog).toHaveCount(0)
    await expect(clearTrigger).toBeFocused()
    await clearTrigger.click()
    await expect(clearDialog.getByLabel(/同时清除全部题目笔记/)).not.toBeChecked()
    const confirmBtn = clearDialog.getByRole('button', { name: '确认永久清除' })
    await expect(confirmBtn).toBeDisabled()
    await expectNoAxeViolations(page)

    // Clear runs only (default keeps notes)
    const confirmCheckbox = clearDialog.getByRole('checkbox', { name: /我确认永久清除所选记录/ })
    await confirmCheckbox.check()
    await expect(confirmBtn).toBeEnabled()
    await confirmBtn.click()
    await expect(page.locator('.toast')).toContainText('已永久清除本机学习记录')
    await expect(page.locator('.dataStatChip', { hasText: '进行中草稿' }).locator('strong')).toHaveText('0')
    await expect(page.locator('.dataStatChip', { hasText: '题目笔记' }).locator('strong')).toHaveText('1')

    await clickMainNavigation(page, '学习')
    await expect(page.getByRole('button', { name: /继续/ })).toHaveCount(0)

    // Return to Settings and clear notes explicitly
    await clickMainNavigation(page, '设置')
    await clearTrigger.click()
    await expect(confirmCheckbox).toBeDisabled()
    await clearDialog.getByLabel(/同时清除全部题目笔记/).check()
    await confirmCheckbox.check()
    await confirmBtn.click()
    await expect(page.locator('.dataStatChip', { hasText: '题目笔记' }).locator('strong')).toHaveText('0')
  })

  test('16. 375px mock countdown header stays inside viewport and passes moderate axe', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/')
    await page.getByRole('button', { name: '仿真模考', exact: true }).click()
    await page.getByRole('dialog', { name: '跨年仿真模考' }).getByRole('button', { name: '开始仿真模考' }).click()
    await expect(page.locator('header.practiceBar')).toBeVisible()
    await expect(page.locator('.practiceTimerBtn')).toBeVisible()
    await expectNoAxeViolations(page)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })

  test('17. LectureDrawer hides numeric cloze on text-only tables, toggles examples, and passes axe', async ({
    page,
  }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    const lec01Btn = page.getByRole('button', { name: /查看 第01讲 燃烧的本质与条件/ }).first()
    await expect(lec01Btn).toBeVisible()
    await lec01Btn.click()

    const dialog = page.locator('[role="dialog"]')
    await expect(dialog).toBeVisible()
    // 第01讲 has text-only comparison tables (0 maskable numeric cells), so the cloze button must stay hidden
    await expect(dialog.getByRole('button', { name: '数字挖空' })).toHaveCount(0)

    // Toggle an example card expand/collapse if present
    const exBtn = dialog.locator('button[aria-expanded]').first()
    if (await exBtn.count()) {
      const before = await exBtn.getAttribute('aria-expanded')
      await exBtn.click()
      await expect(exBtn).toHaveAttribute('aria-expanded', before === 'true' ? 'false' : 'true')
      await exBtn.click()
      await expect(exBtn).toHaveAttribute('aria-expanded', before ?? 'false')
    }

    await expectNoAxeViolations(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('18. Lecture tables align merged labels and keep horizontal scrolling inside wide tables', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/')
    await expectLectureTabReady(page)

    const dialog = page.getByRole('dialog')
    await page.getByRole('button', { name: '查看 第13讲 建筑分类（三） 讲义', exact: true }).click()
    const narrowRegion = dialog.getByRole('region', { name: '讲义表格', exact: true }).filter({
      has: page.getByRole('rowheader', { name: '建筑高度计算步骤', exact: true }),
    })
    const stepsTable = narrowRegion.getByRole('table')
    const label = stepsTable.getByRole('rowheader', { name: '建筑高度计算步骤', exact: true })
    const continuation = stepsTable.getByRole('cell', { name: /3、处理头脚/ })
    await expect(label).toHaveAttribute('rowspan', '4')
    await expect(label).toHaveCSS('text-align', 'center')
    await expect(label).toHaveCSS('vertical-align', 'middle')
    await expect(continuation).toHaveCSS('text-align', 'left')
    await expect(continuation).toHaveCSS('vertical-align', 'top')
    await expect.poll(() => narrowRegion.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

    await dialog.getByRole('button', { name: '数字挖空', exact: true }).click()
    await continuation.getByRole('button', { name: '点击揭晓规范数值' }).first().click()
    await expect(continuation.getByRole('button', { name: '隐藏规范数值：≤1/4', exact: true })).toHaveText('≤1/4')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '查看 第34讲 安全出口与疏散门（一） 讲义', exact: true }).click()
    const note = dialog.getByRole('cell', { name: /仅设置1部疏散楼梯时/ }).first()
    await expect(note).toHaveAttribute('colspan', '4')
    await expect(note).toHaveCSS('text-align', 'left')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '查看 第74讲 自动喷水灭火系统设计及主要组件的设置（四） 讲义' }).click()
    const wideRegion = dialog.getByRole('region', { name: '表3-3-15 洒水喷头类型和场所净空高度', exact: true }).first()
    await expect(wideRegion.getByRole('columnheader', { name: '设置场所', exact: true })).toHaveAttribute(
      'colspan',
      '2',
    )
    await expect(wideRegion.getByRole('columnheader', { name: '设置场所', exact: true })).toHaveCSS(
      'white-space',
      'pre-line',
    )
    await expect.poll(() => wideRegion.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
    await wideRegion.press('ArrowRight')
    await expect.poll(() => wideRegion.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  })

  test('19. A two-column Markdown explanation fits at 320px and keeps its search highlight', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 812 })
    await page.goto('/')
    await expectLectureTabReady(page)
    await page.getByRole('tab', { name: '全库检索' }).click()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('电气火灾隐患情形')
    await page.getByRole('button', { name: '查看答案与解析', exact: true }).click()

    const header = page.getByRole('columnheader', { name: '敷设项目', exact: true })
    const table = page.getByRole('table').filter({ has: header })
    const firstBodyCell = table.getByRole('row').nth(1).getByRole('cell').first()
    await expect(header).toHaveCSS('text-align', 'center')
    await expect(firstBodyCell).toHaveCSS('text-align', 'center')
    await expect(firstBodyCell).toHaveCSS('vertical-align', 'middle')
    await expect(table.locator('mark')).toHaveText('电气火灾隐患情形')
    const region = page.getByRole('region', { name: /^解析表格/ }).filter({ has: table })
    await expect.poll(() => region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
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
})
