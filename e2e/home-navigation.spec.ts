import fs from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { createHttpsStaticServer } from '../scripts/e2e-https-server.mjs'
import {
  clickMainNavigation,
  clickPracticeNext,
  expectLectureTabReady,
  expectNoAxeViolations,
  jumpToQuestion,
  openAnnualPapers,
  openDesktopPracticeSidePane,
  openHeroPracticePrefs,
  waitForSwAndAllPacksCached,
} from './helpers'

test.describe('Home, Navigation & Search E2E Suite', () => {
  test('home loading, pack failure recovery, aria-controls stability, and keyboard tabs', async ({ browser }) => {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      ignoreHTTPSErrors: true,
    })
    const page = await context.newPage()
    let releaseOtherSafety: () => void = () => {}
    try {
      const packGate = new Promise<void>((resolve) => {
        releaseOtherSafety = resolve
      })
      let markGatedRequest: () => void = () => {}
      const gatedRequest = new Promise<void>((resolve) => {
        markGatedRequest = resolve
      })
      let phase: 'fail' | 'gated' | 'pass' = 'fail'

      await context.route('**/data/other_safety.json', async (route) => {
        if (phase === 'fail') {
          await route.fulfill({ status: 500, body: 'Internal Server Error' })
          return
        }
        if (phase === 'gated') {
          markGatedRequest()
          await packGate
          await route.continue()
          return
        }
        await route.continue()
      })

      await page.goto('/')

      await expect(page.locator('.topbar')).not.toContainText('一级注册消防工程师')
      // 默认展示全部四个科目（含一消三科），一消与注安均可自由切换
      await expect(page.locator('.subjectSegBtn')).toHaveCount(4)
      const scopePanel = page.locator('#home-scope-panel')
      await expect(scopePanel).toHaveCount(1)
      await expect(scopePanel.locator('.errorStateCard')).toBeVisible()
      await expect(scopePanel).toContainText('本地离线题库加载失败')
      await expectNoAxeViolations(page)

      // Retry while the pack request is held -> loading skeleton stays accessible
      phase = 'gated'
      await scopePanel.getByRole('button', { name: '重新加载题库' }).click()
      await gatedRequest
      await expect(scopePanel).toContainText('正在加载本地离线题库')
      await expectNoAxeViolations(page)
      phase = 'pass'
      releaseOtherSafety()

      const annualTab = page.locator('#home-scope-tab-annual')
      const kpTab = page.locator('#home-scope-tab-kp')
      const bankTab = page.locator('#home-scope-tab-bank')
      await expect(kpTab).toHaveAttribute('aria-selected', 'true')
      await expectLectureTabReady(page)
      const examCountdown = page.getByRole('complementary', { name: /考试倒计时/ })
      await expect(examCountdown).toBeVisible()
      await expect(examCountdown).toContainText('中级注册安全工程师考试')
      await expect(examCountdown).toContainText('2027 年 10 月 24 日')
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
    } finally {
      releaseOtherSafety()
      await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await context.close()
    }
  })

  test('cold start downloads each question pack at most once and stays quiet on SW success @webkit', async ({
    browser,
  }) => {
    const srv = await createHttpsStaticServer({ rootDir: 'dist', port: 0 })
    const isoContext = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await isoContext.newPage()
    try {
      srv.resetMetrics()

      await page.goto(srv.url)
      await expectLectureTabReady(page)
      await waitForSwAndAllPacksCached(page)

      // Single visible subject: switching tabs and searching reuse the cached pack without duplicate fetches
      await openAnnualPapers(page)
      await page.locator('#home-scope-tab-search').click()
      await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('特种设备')
      await expect(page.locator('.bankItem').first()).toBeVisible()

      const metrics = srv.getMetrics()
      expect(metrics.requestsByPath['/data/other_safety.json']).toBe(1)
      expect(metrics.requestsByPath['/data/other_safety_lectures.json']).toBe(1)
      await expect(page.getByText('离线缓存不可用')).toHaveCount(0)
    } finally {
      await isoContext.close()
      await srv.close()
    }
  })

  test('supports question/option shuffle and keeps original answer tags', async ({ page }) => {
    const packRaw = await fs.readFile('public/data/other_safety.json', 'utf-8')
    const packData = JSON.parse(packRaw) as {
      questions: Array<{
        year: string | number
        type: string
        caseId?: string
        stem: string
        correctOptionIds: string[]
        options: Array<{ id: string; text: string }>
      }>
    }

    await page.goto('/')
    await openAnnualPapers(page)
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '乱序出题' }).click()
    await page.getByRole('button', { name: '选项洗牌' }).click()
    await page.getByRole('button', { name: '逐题看' }).click()
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()

    // Shuffling preserves case groups, so a paper can legitimately open on a subjective case.
    // Advance to a standalone single-choice question before asserting option shuffle/tag mapping.
    const standaloneSingleStems = new Set(
      packData.questions
        .filter((question) => String(question.year) === '2026' && question.type === 'single_choice' && !question.caseId)
        .map((question) => question.stem.trim()),
    )
    expect(standaloneSingleStems.size).toBeGreaterThan(0)
    const paperQuestionCount = packData.questions.filter((question) => String(question.year) === '2026').length
    const visibleStem = page.locator('.stemText')
    const ordinalBadge = page.locator('.qOrdinalBadge b')
    await expect(ordinalBadge).toBeVisible()
    for (let step = 0; step < paperQuestionCount; step += 1) {
      const currentOrdinal = Number((await ordinalBadge.innerText()).trim())
      const currentStem = (await visibleStem.count()) > 0 ? (await visibleStem.first().innerText()).trim() : ''
      if (standaloneSingleStems.has(currentStem)) break
      await clickPracticeNext(page)
      await expect(ordinalBadge).toHaveText(String(currentOrdinal + 1))
    }
    await expect(visibleStem.first()).toBeVisible()
    expect(standaloneSingleStems.has((await visibleStem.first().innerText()).trim())).toBe(true)

    const optionButtons = page.locator('.optBtn')
    await expect(optionButtons.first()).toBeVisible()
    const optionCount = await optionButtons.count()
    expect(optionCount).toBeGreaterThanOrEqual(4)
    expect(optionCount).toBeLessThanOrEqual(5)
    await expect(page.locator('.optLetter')).toHaveText(
      Array.from({ length: optionCount }, (_, index) => String.fromCharCode(65 + index)),
    )
    await page.locator('.optBtn').first().click()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.optOrigTag')).toHaveCount(optionCount)
    await expect(page.locator('.origAnsHint').first()).toContainText('原卷')
  })

  test('supports full-bank search drill and study auto-advance', async ({ page }) => {
    const packRaw = await fs.readFile('public/data/other_safety.json', 'utf-8')
    const packData = JSON.parse(packRaw) as {
      questions: Array<{
        stem: string
        correctOptionIds: string[]
        options: Array<{ id: string; text: string }>
      }>
    }
    const answerByStem = new Map(packData.questions.map((q) => [q.stem.trim(), q.correctOptionIds]))
    const optionTextMapByStem = new Map<string, Map<string, string>>(
      packData.questions.map((q) => [q.stem.trim(), new Map(q.options.map((o) => [o.id, o.text]))]),
    )

    await page.goto('/')
    await expectLectureTabReady(page)
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '逐题看' }).click()
    await page.locator('#home-scope-tab-search').click()

    const searchInput = page.getByRole('searchbox', { name: '全题库关键词检索' })
    await expect(searchInput).toBeVisible()
    await searchInput.fill('危险化学品')
    // 先筛出单选题，保证后续自动跳题与键盘排除用例都落在有选项的题目上
    await page.locator('[aria-label="按题型筛选"]').getByRole('button', { name: '单选', exact: true }).click()
    await expect(page.locator('mark.searchHitMark').first()).toContainText('危险化学品')

    await page.getByRole('button', { name: '查看答案与解析' }).first().click()
    await expect(page.locator('.searchExpandPanel').first()).toContainText('参考答案')
    await page.evaluate(() => window.scrollTo(0, 0))
    await expectNoAxeViolations(page)

    await page.getByRole('button', { name: /组卷刷全部/ }).click()
    await expect(page.locator('.practiceBarTitle strong')).toContainText('检索「危险化学品」')
    const firstSearchOption = page.locator('.optBtn').first()
    await page.keyboard.press('Shift+A')
    await expect(firstSearchOption).toHaveClass(/\bexcluded\b/)
    await expect(firstSearchOption).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('Shift+A')
    await expect(firstSearchOption).not.toHaveClass(/\bexcluded\b/)

    await page.getByRole('button', { name: '答对自动跳题' }).click()
    const selectCorrectForCurrent = async () => {
      const stem = (await page.locator('.stemText').innerText()).trim()
      const correctIds = answerByStem.get(stem) ?? []
      const textMap = optionTextMapByStem.get(stem) ?? new Map<string, string>()
      expect(correctIds.length).toBeGreaterThan(0)
      for (const id of correctIds) {
        const byLetter = page
          .locator('.optBtn')
          .filter({ has: page.locator('.optLetter', { hasText: new RegExp('^' + id + '$') }) })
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
    const unexpectedlyAdvanced = await page
      .locator('.qOrdinalBadge b')
      .filter({ hasText: /^2$/ })
      .waitFor({ state: 'visible', timeout: 1_100 })
      .then(
        () => true,
        () => false,
      )
    expect(unexpectedlyAdvanced).toBe(false)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('1')

    await clickPracticeNext(page)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')

    await selectCorrectForCurrent()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('3', { timeout: 3_000 })
  })

  test('supports 440x956 horizontal swipe navigation with vertical-scroll immunity @webkit', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await expectLectureTabReady(page)
    await page.getByRole('tab', { name: '全库检索', exact: true }).click()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('危险化学品')
    await page.locator('[aria-label="按题型筛选"]').getByRole('button', { name: '单选', exact: true }).click()
    await expect(page.locator('.bankItem').first()).toBeVisible()
    await page.getByRole('button', { name: /组卷刷全部/ }).click()
    await expect(page.locator('.questionCard')).toBeVisible()

    await clickPracticeNext(page)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('2')
    await clickPracticeNext(page)
    await expect(page.locator('.qOrdinalBadge b')).toHaveText('3')

    const swipeOnReadingPane = async (dx: number, dy: number) => {
      await page.evaluate(
        ({ dx: deltaX, dy: deltaY }) => {
          const pane = document.querySelector('main.readingPane')
          if (!pane) throw new Error('Missing readingPane')
          const startX = 220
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

    await page.locator('button.practiceBackBtn').click()
    await expect(page.getByRole('tab', { name: '全库检索', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expectNoAxeViolations(page)
  })

  test('11a. mock exam timer, flag/star, settled report, and history diagnostics', async ({ page }) => {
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
      await desktopGrid.getByRole('button', { name: '存疑', exact: true }).click()
      await expect(desktopGrid.locator('button.qGridBtn.flagged')).toHaveCount(1)
      await desktopGrid.getByRole('button', { name: '全部', exact: true }).click()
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

    // 4. Settled overview: check flagged meta, interactive KP chip panel, and Browser Back
    await expect(page.locator('[aria-label="本轮成绩报告"]')).toBeVisible()
    await expect(page.locator('.settledTimeMeta')).toContainText('标疑 1 题')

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

    // Move the starred-question check into this stateful test so both flows share the same persisted run.
    await page.locator('#home-scope-tab-bank').click()
    await page.getByRole('button', { name: '更多细分筛选' }).click()
    await expect(page.locator('[aria-label="错题细分筛选"]')).toBeVisible()
    const starredTab = page.locator('[aria-label="错题与笔记筛选"]').getByRole('button', { name: /收藏夹 \(1\)/ })
    await starredTab.click()
    await expect(starredTab).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[aria-label="错题细分筛选"]')).toHaveCount(0)
    await expect(page.locator('.bankItem')).toHaveCount(1)

    // The pending subjective mock exam cannot feed the score trend; settle an objective drill as well.
    await page.locator('#home-scope-tab-search').click()
    await page
      .locator('[aria-label="检索目标"]')
      .getByRole('button', { name: /真题题库/ })
      .click()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('安全')
    await page.locator('[aria-label="按题型筛选"]').getByRole('button', { name: '单选', exact: true }).click()
    await page.getByRole('button', { name: '刷前 20 题', exact: true }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '确认交卷' }).click()
    await expect(page.locator('.settledOverview')).toBeVisible()
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()

    // 5. History diagnostics SVG + mistake reason profile + axe
    await clickMainNavigation(page, '记录')
    await expect(page.locator('[aria-label="做题诊断看板"]')).toBeVisible()
    await expect(page.locator('svg.trendChartSvg, .trendSingleSummary').first()).toBeVisible()
    const mistakeDiag = page.locator('[aria-label="错因画像统计"]')
    await expect(mistakeDiag).toBeVisible()
    await expect(mistakeDiag).toContainText('概念混淆')
    await expectNoAxeViolations(page)
  })

  test('11b. home tabs, lecture search drawer, and settings controls', async ({ page }) => {
    await page.goto('/')
    await expectLectureTabReady(page)

    // 1. Annual paper sub-actions toggle, KP sort select, and WrongBank sub-filters
    await openAnnualPapers(page)
    const firstPaperRow = page.locator('.paperCard').first()
    await firstPaperRow.getByRole('button', { name: '展开 2026 年专项入口' }).click()
    await expect(firstPaperRow.getByRole('button', { name: /^客观案例 \(5\)$/ })).toBeVisible()
    await expect(firstPaperRow.getByRole('button', { name: /^主观案例 \(13\)$/ })).toBeVisible()
    await expect(firstPaperRow.getByRole('button', { name: /仅多选/ })).toHaveCount(0)
    await firstPaperRow.getByRole('button', { name: '收起 2026 年专项入口' }).click()

    const scopeTabs = page.getByRole('tablist', { name: '学习方式' })
    const lectureTab = scopeTabs.getByRole('tab', { name: '跟随讲义', exact: true })
    await expect(scopeTabs.getByRole('tab').first()).toHaveText('跟随讲义')
    await scopeTabs.getByRole('tab', { name: '历年真题' }).focus()
    await page.keyboard.press('ArrowLeft')
    await expect(lectureTab).toBeFocused()
    await expect(lectureTab).toHaveAttribute('aria-selected', 'true')
    const sortSelect = page.locator('select[aria-label="讲义考点排序方式"]')
    await expect(sortSelect).toHaveValue('order')
    await expect(page.locator('.kpRow').first()).toContainText('第0-2讲')
    await page.getByLabel('搜索讲次或考点关键词').focus()
    await page.keyboard.press('Tab')
    await expect(page.locator('.kpTableDrillBtn')).toBeFocused()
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
    // Verify textbook part pill filter and exposed zero-question offline lecture rows
    await page.locator('[aria-label="考点课程分类"]').getByRole('button', { name: '导学', exact: true }).click()
    await expect(page.locator('.kpRow.lectureOnlyRow')).toHaveCount(3)
    await expect(page.locator('.kpRow.lectureOnlyRow')).toHaveText([
      /第0-2讲 科目导学（三）/,
      /第0-3讲 科目导学（二）/,
      /第0-4讲 科目导学（一）/,
    ])
    await expect(page.locator('.kpRow.lectureOnlyRow').first()).toContainText('暂无近6年真题')

    await page.locator('#home-scope-tab-bank').click()
    await page.getByRole('button', { name: '更多细分筛选' }).click()
    await expect(page.locator('[aria-label="错题细分筛选"]')).toBeVisible()

    // 2. Single-subject search and 2026 lecture search -> LectureDrawer
    await page.locator('#home-scope-tab-search').click()
    // 默认四个科目全部可见，全库检索提供跨科联查开关
    await expect(page.locator('[aria-label="检索科目范围"]')).toBeVisible()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('有限空间')
    await expect(page.locator('.bankItem').first()).toContainText('有限空间')

    await page
      .locator('[aria-label="检索目标"]')
      .getByRole('button', { name: /2026 讲义/ })
      .click()
    await page.getByRole('searchbox', { name: '全题库关键词检索' }).fill('电压等级')
    await expect(page.locator('.lectureHitCard').first()).toContainText('第61讲', { timeout: 10_000 })
    await page.locator('[aria-label="讲义检索范围"]').getByRole('button', { name: '仅规范表格' }).click()
    await expect(page.locator('.lectureHitCard')).toHaveCount(1)
    await expect(page.locator('.lectureHitCard').first()).toContainText('第61讲')
    await page
      .locator('.lectureHitCard')
      .first()
      .getByRole('button', { name: /翻看讲义/ })
      .click()
    const lectureDialog = page.locator('.lectureSheet[role="dialog"]')
    await expect(lectureDialog).toBeVisible()
    await expect(lectureDialog.locator('.lectureSearchInput')).toHaveValue('电压等级')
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
    await page.keyboard.press('Escape')
    await expect(lectureDialog).toBeHidden()

    // 3. Settings: font scale, AI assistant config, Markdown export buttons
    await clickMainNavigation(page, '设置')
    await page.locator('[aria-label="阅读字号"]').getByRole('button', { name: /较大/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', 'large')

    await expect(page.getByRole('textbox', { name: 'AI 复盘提示词模板' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'AI 助手（DeepSeek）' })).toBeVisible()
    await expect(page.getByRole('button', { name: '导出复习手册 (.md)' })).toBeVisible()
  })

  test('settings subject visibility toggles hide subjects on home and persist across reload', async ({ page }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    await expect(page.locator('.subjectSegBtn')).toHaveCount(4)
    await expect(page.locator('.subjectSegBtn', { hasText: '技术实务' })).toBeVisible()

    await clickMainNavigation(page, '设置')
    const fireToggle = page.locator('input[data-subject-toggle="fire_technical"]')
    await expect(fireToggle).toBeChecked()
    await fireToggle.uncheck()
    await expect(fireToggle).not.toBeChecked()

    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await expect(page.locator('.subjectSegBtn')).toHaveCount(3)
    await expect(page.locator('.subjectSegBtn', { hasText: '技术实务' })).toHaveCount(0)

    await page.reload()
    await expectLectureTabReady(page)
    await expect(page.locator('.subjectSegBtn')).toHaveCount(3)

    await clickMainNavigation(page, '设置')
    const fireToggleAfterReload = page.locator('input[data-subject-toggle="fire_technical"]')
    await expect(fireToggleAfterReload).not.toBeChecked()
    await fireToggleAfterReload.check()
    await expect(fireToggleAfterReload).toBeChecked()

    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await expect(page.locator('.subjectSegBtn')).toHaveCount(4)
  })

  test('21. PWA shortcut tab routing, lecture-only filter, TableDrillDrawer cloze/star/jump, and History part mastery pass axe', async ({
    page,
  }) => {
    // 1. Direct hash shortcut to WrongBank tab (#/home?tab=bank)
    await page.goto('/#/home?tab=bank')
    await expect(page.getByRole('tab', { name: '错题笔记' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.bankHeaderCard')).toBeVisible()

    // Switch back to lecture KP tab and verify hash cleans back to #/home
    await page.getByRole('tab', { name: '跟随讲义', exact: true }).click()
    await expectLectureTabReady(page)
    await expect.poll(() => new URL(page.url()).hash).toBe('#/home')

    // 2. Lecture-only isolated KP filter (other_safety has 8 pure-lecture KPs)
    const lectureOnlyBtn = page.getByRole('button', { name: /纯讲义 \(8\)/ })
    await expect(lectureOnlyBtn).toBeVisible()
    await lectureOnlyBtn.click()
    await expect(lectureOnlyBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.kpRow.lectureOnlyRow')).toHaveCount(8)
    await expect(page.locator('.kpRow.lectureOnlyRow').first()).toContainText('纯讲义 · 暂无近6年真题')
    await page.locator('.kpFilterSeg').getByRole('button', { name: '全部', exact: true }).click()

    // 3. Dedicated norm-table numeric cloze drill drawer (lazy-loaded)
    const drillTrigger = page.getByRole('button', { name: /规范表抽背/ })
    await drillTrigger.click()
    const drillDialog = page.getByRole('dialog', { name: /高频规范表格/ })
    await expect(drillDialog).toBeVisible()
    await expect(drillDialog.locator('.tableDrillCard')).toBeVisible({ timeout: 15_000 })

    // Verify numeric cloze chips are masked and reveal on click
    const firstChip = drillDialog.locator('.tableClozeChip').first()
    await expect(firstChip).toBeVisible()
    await firstChip.click()
    await expect(firstChip).toHaveClass(/revealed/)

    // Reset masks
    await drillDialog.getByRole('button', { name: '重盖', exact: true }).click()
    await expect(drillDialog.locator('.tableClozeChip.revealed')).toHaveCount(0)

    // Star the current table and verify favorites-only filter
    const initialTitle = (await drillDialog.locator('.tableDrillTitle').textContent())?.trim() ?? ''
    const starBtn = drillDialog.locator('.tableDrillStarBtn')
    await starBtn.click()
    await expect(starBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(drillDialog.locator('.tableDrillStarToggle')).toContainText('仅收藏 (1)')

    // Random pick jumps to another table
    await drillDialog.getByRole('button', { name: '随机抽一表' }).click()
    await expect(drillDialog.locator('.tableDrillCard')).toBeVisible()

    // Filter to favorites only -> returns the starred table
    await drillDialog.locator('.tableDrillStarToggle').click()
    await expect(drillDialog.locator('.tableDrillPagerCount')).toHaveText('1 / 1')
    if (initialTitle) {
      await expect(drillDialog.locator('.tableDrillTitle')).toHaveText(initialTitle)
    }

    // Axe accessibility scan on TableDrillDrawer (light mode)
    await expectNoAxeViolations(page)

    // Jump straight to original lecture from TableDrillDrawer
    await drillDialog.getByRole('button', { name: /查看原讲义/ }).click()
    await expect(drillDialog).toHaveCount(0)
    await expect(page.locator('.lectureSheet:not(.tableDrillSheet)')).toBeVisible()
    await page.keyboard.press('Escape')

    // Reload and verify starred table persisted in LocalSettings
    await page.reload()
    await expectLectureTabReady(page)
    await expect(page.getByRole('button', { name: /规范表抽背/ })).toContainText('★1')

    // 4. Complete a short KP run with 1 answer and verify History part mastery breakdown card
    await page.getByLabel('搜索讲次或考点关键词').fill('第01讲 机械安全技术（一）')
    await page
      .locator('.kpRow:not(.lectureOnlyRow)')
      .first()
      .getByRole('button', { name: /刷本讲/ })
      .click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await page.locator('.optBtn').first().click()
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '确认交卷' }).click()
    await expect(page.locator('.settledOverview')).toBeVisible()

    await page
      .locator('header.practiceBar')
      .getByRole('button', { name: /返回|退出|主页/ })
      .first()
      .click()
    await clickMainNavigation(page, '记录')
    const partCard = page.locator('section[aria-label="教材分篇掌握度"]')
    await expect(partCard).toBeVisible()
    await expect(partCard.locator('.partBreakdownRow').first()).toBeVisible()
  })
})
