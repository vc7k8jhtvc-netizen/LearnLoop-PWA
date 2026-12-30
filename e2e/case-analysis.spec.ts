import { expect, test, type Page } from '@playwright/test'
import { computeAnswerDigest } from '../src/lib/aiGradeBinding'
import {
  clickPracticeNext,
  expectNoAxeViolations,
  jumpToQuestion,
  openAnnualPapers,
  openHeroPracticePrefs,
} from './helpers'

const FOCUS_SUBJECT_HEADING = '安全生产专业实务（其他安全）'

async function openHome(page: Page) {
  await page.goto('./')
  await expect(page.getByRole('tab', { name: '跟随讲义', exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('heading', { name: FOCUS_SUBJECT_HEADING, exact: true })).toBeVisible({ timeout: 15_000 })
  // 默认展示全部四个科目（含一消三科），首页仍默认聚焦注安《其他安全》
  await expect(page.locator('.subjectSegBtn')).toHaveCount(4)
}

async function selectPracticeMode(page: Page, target: 'study' | 'exam') {
  await openHeroPracticePrefs(page)
  const panel = page.locator('#hero-practice-prefs')
  const btn = panel.getByRole('button', { name: target === 'study' ? /刷题|逐题|练习/ : /模考|考试/ }).first()
  await expect(btn).toBeVisible()
  await btn.click()
}

async function openCaseSubset(page: Page, paperLabel: string, kind: 'objective' | 'subjective') {
  await openAnnualPapers(page)
  const numericYear = /^\d{4}$/.test(paperLabel)
  const heading = numericYear ? `${paperLabel} 年真题卷` : `${paperLabel}真题卷`
  const expandLabel = numericYear ? `展开 ${paperLabel} 年专项入口` : `展开 ${paperLabel}专项入口`
  const card = page.locator('.paperCard').filter({
    has: page.getByRole('heading', { name: heading, exact: true }),
  })
  const expandBtn = card.getByRole('button', { name: expandLabel })
  await expect(expandBtn).toBeVisible()
  await expandBtn.click()
  const pattern = kind === 'objective' ? /^客观案例 \(/ : /^主观案例 \(/
  const btn = card.getByRole('button', { name: pattern }).first()
  await expect(btn).toBeVisible()
  await btn.click()
}

async function switchToDarkAndAudit(page: Page) {
  const themeToggle = page
    .locator(
      'header.practiceBar button[aria-label*="主题"], header.practiceBar button[aria-label*="夜间"], header.practiceBar button[aria-label*="外观"]',
    )
    .first()
  if (await themeToggle.isVisible()) {
    await themeToggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      await Promise.all(
        document
          .getAnimations()
          .map((a) =>
            Promise.race([
              a.finished.catch(() => undefined),
              new Promise<void>((resolve) => setTimeout(resolve, 2000)),
            ]),
          ),
      )
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    await expectNoAxeViolations(page)
  }
}

test.describe('other safety case analysis workflow', () => {
  test('desktop split-pane preserves scrollTop within same case and resets on next case + axe-core WCAG 2.2 AA', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openHome(page)
    // 分卷后的 2022 年 10 月卷含 4 个案例（C1 客观、C2-C4 主观），可验证同案例保持滚动位置、跨案例重置
    await openAnnualPapers(page)
    await expect(page.getByRole('heading', { name: '2022年10月真题卷', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '2022年11月真题卷', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '2022 年真题卷', exact: true })).toHaveCount(0)
    const paperCard = page
      .locator('.paperCard')
      .filter({ has: page.getByRole('heading', { name: '2022年10月真题卷', exact: true }) })
    await paperCard.getByRole('button', { name: '刷整卷', exact: true }).click()

    const casePane = page.locator('aside.casePane')
    await jumpToQuestion(page, 21)
    await expect(casePane).toBeVisible()
    expect(await casePane.getAttribute('data-case-id')).toBe('2022-10-C1')

    const scrollBox = casePane.locator('.casePaneScroll')
    await scrollBox.evaluate((el) => {
      el.scrollTop = 180
    })
    const scrolled = await scrollBox.evaluate((el) => el.scrollTop)

    // Move to Q22 (same caseId) -> scrollTop should stay preserved
    await clickPracticeNext(page)
    await expect(casePane).toHaveAttribute('data-case-id', '2022-10-C1')
    if (scrolled > 0) {
      const afterSameCase = await scrollBox.evaluate((el) => el.scrollTop)
      expect(afterSameCase).toBeGreaterThanOrEqual(scrolled - 4)
    }

    // Wait for Q21->Q22 button enabled opacity transition to settle before axe scan
    await expect(page.locator('.desktopCardNav button').first()).toHaveCSS('opacity', '1')
    // Check WCAG 2.2 AA in light mode on split-pane case material
    await expectNoAxeViolations(page)

    // Jump to Q26 (belongs to the next case 2022-10-C2) -> caseId changes & scrollTop resets to 0
    await jumpToQuestion(page, 26)
    await expect(casePane).toHaveAttribute('data-case-id', '2022-10-C2')
    const resetTop = await scrollBox.evaluate((el) => el.scrollTop)
    expect(resetTop).toBe(0)
  })

  test('subjective study mode: textarea shortcut isolation, Ctrl/Cmd+Enter reveal, 3-state rubric self-grade & reload persistence', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openHome(page)
    await selectPracticeMode(page, 'study')
    await openCaseSubset(page, '2026', 'subjective')

    const textarea = page.locator('textarea[data-subjective-answer="true"]')
    await expect(textarea).toBeVisible()
    await textarea.click()
    // Typing A/1/F inside textarea must insert text without triggering flag shortcut
    await textarea.type('A1F 有限空间清淤')
    await expect(textarea).toHaveValue('A1F 有限空间清淤')

    const flagBtn = page
      .locator('.questionCard')
      .getByRole('button', { name: /^(存疑|已标疑)$/ })
      .first()
    await expect(flagBtn).toBeVisible()
    await expect(flagBtn).toHaveAttribute('aria-pressed', 'false')

    // Reveal via Ctrl+Enter
    await textarea.press('Control+Enter')
    const rubricPanel = page.locator('section.rubricPanel')
    await expect(rubricPanel).toBeVisible()

    // Grade first rubric point full (1 命中)
    const firstFullBtn = rubricPanel.locator('.rubricHitBtn.full').first()
    await firstFullBtn.click()
    await expect(firstFullBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(rubricPanel.locator('.rubricStatusBadge')).toHaveText('已自评')

    // Check WCAG 2.2 AA with rubric panel visible (light & dark)
    await expectNoAxeViolations(page)
    await switchToDarkAndAudit(page)

    // Reload and verify answer + self-grade persist
    await page.reload()
    const reloadedRubric = page.locator('section.rubricPanel')
    await expect(reloadedRubric).toBeVisible({ timeout: 15_000 })
    await expect(reloadedRubric.locator('.rubricHitBtn.full').first()).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.subjectiveReadonlyText')).toContainText('A1F 有限空间清淤')
  })

  test('subjective exam mode: submit pending banner + AI JSON backfill modal & focus trap @webkit', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openHome(page)
    await selectPracticeMode(page, 'exam')
    await openCaseSubset(page, '2026', 'subjective')

    const textarea = page.locator('textarea[data-subjective-answer="true"]')
    await expect(textarea).toBeVisible()
    await textarea.fill('1. 粉尘除尘系统未设置隔爆装置。2. 有限空间作业未通风检测。')

    // Submit exam run
    await page.locator('header.practiceBar').getByRole('button', { name: '交卷' }).click()
    const confirmSubmit = page.getByRole('dialog').getByRole('button', { name: /确认交卷/ })
    await expect(confirmSubmit).toBeVisible()
    await confirmSubmit.click()

    // Pending banner should appear
    await expect(page.locator('.rubricPendingBanner')).toBeVisible({ timeout: 10_000 })

    type RunBindingRaw = { runId: string; answerText: string }
    const runBindingRaw: RunBindingRaw = { runId: '', answerText: '' }
    await expect
      .poll(async () => {
        const next = await page.evaluate(() => {
          const raw = localStorage.getItem('learnloop:progress-v1')
          if (!raw) return null
          try {
            const parsed = JSON.parse(raw) as {
              data?: {
                settledRuns?: Record<
                  string,
                  { id?: string; items?: Array<{ questionId?: number; textAnswer?: string }> }
                >
              }
              settledRuns?: Record<string, { id?: string; items?: Array<{ questionId?: number; textAnswer?: string }> }>
            }
            const data = parsed.data ?? parsed
            const run = Object.values(data.settledRuns ?? {})[0]
            if (!run?.id) return null
            const item = run.items?.find((row) => row.questionId === 911026)
            return { runId: run.id, answerText: item?.textAnswer ?? '' }
          } catch {
            return null
          }
        })
        if (next) {
          runBindingRaw.runId = next.runId
          runBindingRaw.answerText = next.answerText
        }
        return next !== null
      })
      .toBe(true)
    if (!runBindingRaw.runId) throw new Error('未读取到本轮已结算记录')
    const runBinding = {
      runId: runBindingRaw.runId,
      answerDigest: computeAnswerDigest(runBindingRaw.answerText),
    }

    // Open AI Grade JSON import modal
    const openAiBtn = page.locator('.rubricPanel').getByRole('button', { name: 'AI 评分 JSON 回填' })
    await openAiBtn.click()
    const dialog = page.getByRole('dialog', { name: '导入 AI 主观题评分 JSON' })
    await expect(dialog).toBeVisible()

    // Check WCAG 2.2 AA on open modal
    await expectNoAxeViolations(page)

    const jsonInput = dialog.locator('#ai-grade-json-input')

    // Stale receipt without runId/answerDigest binding must be blocked
    await jsonInput.fill(
      'AI 判分如下：\n```json\n{"grades":[{"questionId":911026,"rubricScores":{"r1":1},"comment":"要点1表述准确"}]}\n```',
    )
    await expect(dialog.locator('.aiImportAlert.error')).toContainText('runId')
    await expect(dialog.getByRole('button', { name: /确认回填/ })).toBeDisabled()

    // Paste fenced JSON bound to the current run and answer digest
    await jsonInput.fill(
      `AI 判分如下：\n\`\`\`json\n${JSON.stringify({
        runId: runBinding.runId,
        grades: [
          {
            questionId: 911026,
            answerDigest: runBinding.answerDigest,
            rubricScores: { r1: 1 },
            comment: '要点1表述准确',
          },
        ],
      })}\n\`\`\``,
    )
    await expect(dialog.locator('.aiImportPreviewWrap')).toBeVisible()

    const confirmBtn = dialog.getByRole('button', { name: /确认回填（1 题）/ })
    await expect(confirmBtn).toBeEnabled()
    await confirmBtn.click()

    await expect(dialog).toBeHidden()
    await expect(page.locator('.rubricStatusBadge')).toHaveText('AI 辅助已评')
    await expect(page.locator('.rubricAiCommentText')).toContainText('要点1表述准确')
  })

  test('mobile (<960px) case background drawer opens, traps Esc, restores focus, and meets 44px touch targets @webkit', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 440, height: 956 })
    await openHome(page)
    await selectPracticeMode(page, 'study')
    await openCaseSubset(page, '2026', 'subjective')

    // Desktop split-pane must not appear; mobile bar must appear
    await expect(page.locator('aside.casePane')).toHaveCount(0)
    const mobileBar = page.locator('section.caseMobileBar')
    await expect(mobileBar).toBeVisible()

    const drawerBtn = mobileBar.getByRole('button', { name: '背景材料' })
    await drawerBtn.click()
    const drawer = page.getByRole('dialog')
    await expect(drawer).toBeVisible()

    await expectNoAxeViolations(page)

    // Escape closes drawer and returns focus to trigger button
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(drawerBtn).toBeFocused()

    // Empty-answer direct reveal in study mode on mobile + verify >= 44px rubric button height
    await page.getByRole('button', { name: '查看参考答案与自评' }).click()
    const hitBtn = page.locator('.rubricHitBtn').first()
    await expect(hitBtn).toBeVisible()
    const box = await hitBtn.boundingBox()
    expect(await hitBtn.evaluate((el) => getComputedStyle(el).minHeight)).toBe('44px')
    // Chromium can report 43.99994 for an exact 44px CSS box at fractional layout scale.
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5)
  })

  test('other_safety lecture tab exposes table drill and opens LectureDrawer with 0 axe violations', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openHome(page)

    const drillBtn = page.getByRole('button', { name: /规范表抽背/ })
    await expect(drillBtn).toBeVisible()
    await page.getByLabel('搜索讲次或考点关键词').fill('第04讲')
    const lec04Btn = page.getByRole('button', { name: /查看 第04讲 机械安全技术（四）/ }).first()
    await expect(lec04Btn).toBeVisible()
    await lec04Btn.click()

    const dialog = page.locator('.lectureSheet[role="dialog"]')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.lectureSectionTitle').first()).toBeVisible({ timeout: 15_000 })
    const nextLectureBtn = dialog.locator('.lectureSheetFooter').getByRole('button', { name: '下一讲' })
    await expect(nextLectureBtn).toBeEnabled()
    await expect(nextLectureBtn).toHaveCSS('opacity', '1')
    await expectNoAxeViolations(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })
})
