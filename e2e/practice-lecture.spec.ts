import { expect, test } from '@playwright/test'
import {
  expectLectureTabReady,
  expectNoAxeViolations,
  expectSubmitButtonContrast,
  openHeroPracticePrefs,
  openAnnualPapers,
  openKpLecture,
} from './helpers'

test.describe('Practice & Lecture Drawer E2E Suite', () => {
  test('retest hides previous notes until the next submission, including after reload', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
    const submit = async () => {
      await page.locator('header.practiceBar').getByRole('button', { name: '交卷' }).click()
      await page.getByRole('dialog', { name: '确认本轮作答' }).getByRole('button', { name: '确认交卷' }).click()
      await expect(page.locator('.settledOverview')).toBeVisible()
    }
    const note = '本题历史答案提示 D'
    const editor = page.locator('#note-input-mobile')
    await editor.fill(note)
    await submit()
    await expect(page.locator('.mobileNoteSection .originalNoteReadonly')).toContainText(note)
    await page.locator('.settledOverview').getByRole('button', { name: '重练错题' }).click()
    await expect(page.locator('.settledOverview')).toHaveCount(0)
    await expect(editor).toHaveValue('')
    await expect(page.locator('.prevNoteHint')).toHaveCount(0)
    await page.reload()
    await expect(editor).toHaveValue('')
    await expect(page.locator('.prevNoteHint')).toHaveCount(0)
    await submit()
    await expect(page.locator('.mobileNoteSection .prevNoteHint')).toContainText(note)
  })

  test('iPhone 17 Pro Max 440x956 practice active, drawer focus restore, settled collapse, and study revealed pass axe @webkit', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await openAnnualPapers(page)

    // Enter 2026 exam run
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()

    const dockGridBtn = page.locator('button.dockGridBtn')
    await expect(dockGridBtn).toBeInViewport({ ratio: 1 })
    await expect(dockGridBtn).toHaveAccessibleName(/打开答题卡.*1 \/ 38/)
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
    await expect(summary.locator('.summaryItem')).toHaveCount(38)
    await expectNoAxeViolations(page)

    // Both footer actions remain fully visible while the summary scrolls in landscape.
    await page.setViewportSize({ width: 956, height: 440 })
    await expect(summary.getByRole('button', { name: '确认交卷' })).toBeInViewport({ ratio: 1 })
    await expect(summary.getByRole('button', { name: '返回修改' })).toBeInViewport({ ratio: 1 })
    await summary.locator('.summaryItem').nth(1).click()
    await expect(summary).toBeHidden()
    await page.setViewportSize({ width: 440, height: 956 })
    await expect(dockGridBtn).toHaveAccessibleName(/2 \/ 38/)
    await page.locator('footer.mobileDock').getByRole('button', { name: '上一题', exact: true }).click()
    await expect(dockGridBtn).toHaveAccessibleName(/1 \/ 38/)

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
    // 已删除旧版 AI 复盘复制入口：顶部栏与底部 Dock 均不再显示复制按钮
    await expect(page.locator('header.practiceBar button.btn.ai')).toHaveCount(0)
    await expect(page.locator('footer.mobileDock button.btn.ai')).toHaveCount(0)

    // Moving to the next settled question collapses the long report and keeps the question in view.
    const settledOverview = page.locator('.settledOverview')
    await expect(settledOverview.getByRole('button', { name: '收起成绩报告' })).toBeVisible()
    await page.locator('footer.mobileDock').getByRole('button', { name: '下一题' }).click()
    await expect(settledOverview).toHaveClass(/mobileCollapsed/)
    await expect(settledOverview.getByRole('button', { name: '展开成绩报告' })).toBeVisible()
    await expect(page.locator('.questionCard')).toBeFocused()
    const collapsedQuestionBox = await page.locator('.questionCard').boundingBox()
    expect(collapsedQuestionBox?.y ?? 999).toBeLessThan(280)

    // Unanswered/skipped question -> missedCorrect pill visible with 正解/漏选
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

  test('16. 440px mock countdown header stays inside viewport', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await page.getByRole('button', { name: '仿真模考', exact: true }).click()
    await page.getByRole('dialog', { name: '跨年仿真模考' }).getByRole('button', { name: '开始仿真模考' }).click()
    await expect(page.locator('header.practiceBar')).toBeVisible()
    await expect(page.locator('.practiceTimerBtn')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })

  test('17. LectureDrawer hides numeric cloze on text-only tables, toggles examples, and passes axe', async ({
    page,
  }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    await openKpLecture(page, '第04讲 机械安全技术（四）')

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.lectureToolsBar')).toBeVisible()
    // 第04讲 has text-only comparison tables (0 maskable numeric cells), so the cloze button must stay hidden
    await expect(dialog.getByRole('button', { name: '数字挖空' })).toHaveCount(0)

    // Toggle an example card expand/collapse unconditionally once lecture content finishes loading
    const exBtn = dialog.locator('.lectureExampleToggle').first()
    await expect(exBtn).toBeVisible()
    const before = await exBtn.getAttribute('aria-expanded')
    await exBtn.click()
    await expect(exBtn).toHaveAttribute('aria-expanded', before === 'true' ? 'false' : 'true')
    await exBtn.click()
    await expect(exBtn).toHaveAttribute('aria-expanded', before ?? 'false')

    await expectNoAxeViolations(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('18. Lecture tables render merged cells and keep horizontal scrolling inside wide tables @webkit', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await expectLectureTabReady(page)

    const dialog = page.getByRole('dialog')
    // 第58讲 table has colspan header/body cells and must fit a 440px viewport without horizontal scroll
    await openKpLecture(page, '第58讲 特殊作业及特种作业相关要求（四）')
    const mergedRegion = dialog.getByRole('region', { name: /^讲义表格/ }).first()
    const mergedTable = mergedRegion.getByRole('table')
    const mergedHeader = mergedTable.getByRole('columnheader', { name: '有限空间名称：澄清池1#~5#', exact: true })
    await expect(mergedHeader).toHaveAttribute('colspan', '2')
    await expect(mergedHeader).toHaveCSS('vertical-align', 'middle')
    const mergedCell = mergedTable.getByRole('cell', { name: 'S企业澄清车间', exact: true })
    await expect(mergedCell).toHaveAttribute('colspan', '3')
    await expect(mergedCell).toHaveCSS('text-align', 'left')
    await expect(mergedCell).toHaveCSS('vertical-align', 'top')
    const firstColumnCell = mergedTable.getByRole('cell', { name: '作业单位', exact: true })
    await expect(firstColumnCell).toHaveCSS('text-align', 'center')
    await expect(firstColumnCell).toHaveCSS('vertical-align', 'middle')
    await expect.poll(() => mergedRegion.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect(dialog.getByRole('button', { name: '数字挖空', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // 第61讲 wide table scrolls horizontally inside its region and exposes numeric cloze values
    await openKpLecture(page, '第61讲 特殊作业及特种作业相关要求（七）')
    const wideRegion = dialog.getByRole('region', { name: /^讲义表格/ }).first()
    const voltageHeader = wideRegion.getByRole('columnheader', { name: '电压等级/kV', exact: true })
    await expect(voltageHeader).toHaveCSS('text-align', 'center')
    await expect(voltageHeader).toHaveCSS('vertical-align', 'middle')
    await expect(voltageHeader).toHaveCSS('white-space', 'pre-line')
    await expect.poll(() => wideRegion.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
    await wideRegion.press('ArrowRight')
    await expect.poll(() => wideRegion.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)

    await dialog.getByRole('button', { name: '数字挖空', exact: true }).click()
    const firstChip = wideRegion.getByRole('button', { name: '点击揭晓规范数值' }).first()
    await firstChip.click()
    await expect(wideRegion.getByRole('button', { name: /^隐藏规范数值：1\.7（第 2 行第 2 列「≤10」）$/ })).toHaveText(
      '1.7',
    )
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('19. A Markdown explanation fits at 440px and keeps its search highlight', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await expectLectureTabReady(page)
    await page.getByRole('tab', { name: '全库检索' }).click()
    const searchInput = page.getByRole('searchbox', { name: '全题库关键词检索' })
    await searchInput.fill('有限空间')
    await page.locator('[aria-label="检索范围"]').getByRole('button', { name: '仅解析', exact: true }).click()
    await page.getByRole('button', { name: '查看答案与解析', exact: true }).first().click()

    const panel = page.locator('.searchExpandPanel').first()
    await expect(panel.locator('mark.searchHitMark').first()).toHaveText('有限空间')
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  })

  test('24. 440x956 KP selection exposes 15/30 quick-cap buttons and in-practice LectureDrawer hides practice launchers', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.goto('/')
    await expectLectureTabReady(page)

    // Switch to study mode so we can immediately check answer and open linked lecture from PracticeView
    await openHeroPracticePrefs(page)
    await page.getByRole('button', { name: '逐题看' }).click()

    // Select enough KPs across chapters so selectedKpQuestions > 30 (revealing both 精练 15 题 and 精练 30 题)
    const selectVisibleEligible = async () => {
      const btns = page.locator('.kpSelectBtn:not(.lectureOnly)[aria-pressed="false"]')
      const count = await btns.count()
      for (let i = 0; i < count; i++) {
        if ((await page.getByRole('button', { name: '精练 30 题', exact: true }).count()) > 0) return true
        const nextBtn = btns.first()
        await nextBtn.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await nextBtn.click()
      }
      return (await page.getByRole('button', { name: '精练 30 题', exact: true }).count()) > 0
    }

    const chapterToggles = page.locator('.kpChapterToggle')
    const chapterCount = await chapterToggles.count()
    let reached30 = await selectVisibleEligible()
    for (let i = 0; i < chapterCount && !reached30; i++) {
      const toggle = chapterToggles.nth(i)
      if ((await toggle.getAttribute('aria-expanded')) === 'true') continue
      await toggle.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await toggle.click()
      reached30 = await selectVisibleEligible()
    }

    const selectionBar = page.locator('.stickySelectionBar')
    await expect(selectionBar).toBeVisible()
    const cap15Btn = selectionBar.getByRole('button', { name: '精练 15 题', exact: true })
    const cap30Btn = selectionBar.getByRole('button', { name: '精练 30 题', exact: true })
    await expect(cap15Btn).toBeVisible()
    await expect(cap30Btn).toBeVisible()

    // Launch 15-question quick session and verify count = 15
    await cap15Btn.click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await expect(page.locator('button.dockGridBtn')).toHaveAccessibleName(/1 \/ 15/)

    // Reveal answer in study mode and open LectureDrawer from inside PracticeView
    await page.locator('.optBtn').first().click()
    await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案' }).click()
    await expect(page.locator('.resultPanel')).toBeVisible()
    await page
      .locator('.resultPanel')
      .getByRole('button', { name: /翻看讲义|查看讲义内容/ })
      .first()
      .click()

    const lectureDialog = page.getByRole('dialog')
    await expect(lectureDialog).toBeVisible()
    await expect(lectureDialog.locator('.lectureToolsBar')).toBeVisible()
    // Practice launchers inside LectureDrawer must stay hidden while inside an active PracticeView session
    await expect(lectureDialog.getByRole('button', { name: /刷本讲真题/ })).toHaveCount(0)
    await expectNoAxeViolations(page)

    await page.keyboard.press('Escape')
    await expect(lectureDialog).toHaveCount(0)
  })
})
