import { expect, test, type Page, type Route } from '@playwright/test'
import { clickMainNavigation, expectLectureTabReady, openAnnualPapers, openHeroPracticePrefs } from './helpers'

const AI_KEY = 'sk-deepseek-e2e-browser-key'

interface ChatRequestBody {
  model?: string
  stream?: boolean
  messages?: Array<{ role?: string; content?: string; server_tool_calls?: unknown[] }>
  tools?: Array<{ type?: string }>
  thinking?: { type?: string }
  safety_check?: { level?: string }
  reasoning_effort?: string
}

interface RecordedChatRequest {
  url: string
  headers: Record<string, string>
  body: ChatRequestBody
}

type ChatPlan = { kind: 'reply'; status?: number; json: unknown } | { kind: 'hang'; gate: Promise<void> }
interface CitationAnnotation {
  type: 'url_citation'
  url_citation: { url: string; title: string }
}

function chatCompletion(
  content: string,
  opts?: {
    usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
    citations?: CitationAnnotation[]
    webSearch?: boolean
  },
): Record<string, unknown> {
  return {
    id: 'chatcmpl-e2e',
    object: 'chat.completion',
    model: 'deepseek-flash',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content,
          ...(opts?.citations ? { annotations: opts.citations } : {}),
          ...(opts?.webSearch ? { server_tool_calls: [{ type: 'deepseek_web_search' }] } : {}),
        },
        finish_reason: 'stop',
      },
    ],
    usage: opts?.usage ?? { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  }
}

function createGate() {
  let release: () => void = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function createAiMock() {
  const requests: RecordedChatRequest[] = []
  const plans: ChatPlan[] = []
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  }

  const fulfillJson = async (route: Route, status: number, json: unknown) => {
    await route.fulfill({
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(json),
    })
  }

  const handleRoute = async (route: Route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders })
      return
    }
    if (request.method() !== 'POST') {
      await fulfillJson(route, 404, {})
      return
    }
    const rawBody = request.postDataJSON()
    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as ChatRequestBody
    requests.push({ url: request.url(), headers: request.headers(), body })
    const plan = plans.shift()
    if (!plan) {
      await fulfillJson(route, 500, { error: { message: 'unexpected extra AI request' } })
      return
    }
    if (plan.kind === 'hang') {
      await plan.gate
      await route
        .fulfill({
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(chatCompletion('延迟后才返回的内容')),
        })
        .catch(() => {})
      return
    }
    await fulfillJson(route, plan.status ?? 200, plan.json)
  }

  return { requests, plans, handleRoute }
}

async function saveDeepSeekKey(page: Page, key = AI_KEY) {
  await page.goto('/#/settings?section=ai')
  await expect(page.getByRole('heading', { name: 'AI 助手（DeepSeek）', exact: true })).toBeVisible()
  await page.locator('#ai-api-key').fill(key)
  await page.getByRole('button', { name: '保存 AI 配置', exact: true }).click()
  await expect(page.locator('.toast')).toContainText('AI 助手配置已保存')
}

async function openStudyQuestion(page: Page) {
  await clickMainNavigation(page, '学习')
  await expectLectureTabReady(page)
  await openHeroPracticePrefs(page)
  await page.getByRole('button', { name: '逐题看', exact: true }).click()
  await expect(
    page.locator('#hero-practice-prefs').getByRole('button', { name: '逐题看', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await openAnnualPapers(page)
  await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷', exact: true }).click()
  await expect(page.locator('.questionCard')).toBeVisible()

  const stem = (await page.locator('.questionCard .stemText').first().innerText()).replace(/\s+/g, ' ').trim()
  const options = page.locator('.questionCard .optBtn')
  if ((await options.count()) > 1) {
    await options.nth(1).click({ button: 'right' })
    await expect(options.nth(1)).toContainText('已排除')
  }
  await options.first().click()
  await expect(options.first()).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.studyCheckWrap').getByRole('button', { name: '核对本题答案', exact: true }).click()
  await expect(page.locator('.resultPanel')).toBeVisible()
  await expect(page.locator('.resultVerdict[role="status"]')).toBeVisible()
  return stem
}

test.describe('AI assistant (DeepSeek) browser flows', () => {
  test.use({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' })

  test('explains with markdown/LaTeX, follows up with history, recovers from 500, and keeps the key out of localStorage @webkit', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000)
    const mock = createAiMock()
    await context.route('https://api.deepseek.com/**', mock.handleRoute)
    await saveDeepSeekKey(page)

    // Non-sensitive AI preference draft must never contain the API key.
    await page.locator('#ai-reasoning-effort').selectOption('low')
    await expect(page.locator('#settings-ai .settingsDirtyPill')).toBeVisible()
    // The draft is persisted from a post-render effect, so poll instead of reading
    // sessionStorage in the same tick the dirty pill appears.
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem('learnloop:ai-config-draft-v1') ?? ''))
      .toContain('"reasoningEffort":"low"')
    const aiDraft = await page.evaluate(() => sessionStorage.getItem('learnloop:ai-config-draft-v1'))
    expect(aiDraft).not.toContain(AI_KEY)
    await page.locator('#ai-reasoning-effort').selectOption('high')
    await expect(page.locator('#settings-ai .settingsDirtyPill')).toHaveCount(0)

    const stem = await openStudyQuestion(page)
    expect(stem.length).toBeGreaterThan(5)

    mock.plans.push({
      kind: 'reply',
      json: chatCompletion(
        '## 解析\n\n- 要点一：$x_1$ 与 $x_2$ 的关系\n- 要点二：**重点结论**\n\n| 项目 | 结果 |\n| --- | --- |\n| A | 正确 |\n\n因此选择 **A**。',
        {
          usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
          citations: [
            {
              type: 'url_citation',
              url_citation: { url: 'https://example.com/spec', title: '规范原文' },
            },
          ],
          webSearch: true,
        },
      ),
    })

    await page.locator('.resultPanel').getByRole('button', { name: 'AI 讲解', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'AI 讲解与错因归纳' })
    await expect(dialog).toBeVisible()
    await expect.poll(() => mock.requests.length).toBe(1)

    const initialRequest = mock.requests[0]!
    expect(initialRequest.url).toBe('https://api.deepseek.com/chat/completions')
    expect(initialRequest.headers.authorization).toBe(`Bearer ${AI_KEY}`)
    expect(initialRequest.body.stream).toBe(false)
    expect(initialRequest.body.model).toBe('deepseek-flash')
    expect(initialRequest.body.reasoning_effort).toBe('high')
    expect(initialRequest.body.tools).toEqual([{ type: 'deepseek_web_search' }])
    expect(initialRequest.body.thinking).toEqual({ type: 'enabled' })
    expect(initialRequest.body.safety_check).toEqual({ level: 'high' })
    const initialMessages = initialRequest.body.messages ?? []
    expect(initialMessages[0]?.role).toBe('system')
    expect(initialMessages.some((m) => m.role === 'user' && m.content?.includes(stem.slice(0, 24)))).toBe(true)

    const resultRegion = dialog.getByRole('region', { name: 'AI 初始回复' })
    await expect(resultRegion).toBeVisible()
    const resultText = resultRegion.locator('.aiAssistantResultText')
    await expect(resultText.locator('li')).toHaveCount(2)
    await expect(resultText.locator('table')).toBeVisible()
    await expect(resultText.locator('strong').filter({ hasText: '重点结论' })).toBeVisible()
    await expect(resultText.locator('.aiMarkdownMath[role="math"]').first()).toHaveAttribute('aria-label', 'x_1')
    await expect(resultRegion.getByText('已联网检索')).toBeVisible()
    await expect(resultRegion.locator('.aiAssistantUsage')).toContainText('165 tokens')
    await expect(resultRegion.locator('.aiAssistantSources a')).toHaveAttribute('href', 'https://example.com/spec')

    // Follow-up fails with HTTP 500 -> error + retry UI; retry succeeds with history.
    mock.plans.push({ kind: 'reply', status: 500, json: { error: { message: 'upstream failure' } } })
    const input = dialog.locator('#ai-assistant-follow-up-input')
    await expect(input).toBeEnabled()
    await input.fill('为什么')
    await dialog.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(() => mock.requests.length).toBe(2)

    const followUpRequest = mock.requests[1]!
    expect(followUpRequest.headers.authorization).toBe(`Bearer ${AI_KEY}`)
    const followUpMessages = followUpRequest.body.messages ?? []
    expect(followUpMessages.some((m) => m.role === 'user' && m.content?.includes(stem.slice(0, 24)))).toBe(true)
    expect(followUpMessages.some((m) => m.role === 'assistant' && m.content?.includes('重点结论'))).toBe(true)
    expect(followUpMessages.some((m) => m.role === 'user' && m.content?.includes('为什么'))).toBe(true)

    const followUpError = dialog.locator('.aiImportAlert.error')
    await expect(followUpError).toBeVisible()
    await expect(followUpError).toContainText('追问未完成')
    await expect(followUpError).toContainText('DeepSeek 服务暂时不可用')
    await expect(input).toHaveValue('为什么')

    mock.plans.push({
      kind: 'reply',
      json: chatCompletion('追问回答：因为 **规范要求**，且 $x_2 > 0$。', {
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      }),
    })
    await followUpError.getByRole('button', { name: '重试追问', exact: true }).click()
    await expect.poll(() => mock.requests.length).toBe(3)
    const retryMessages = mock.requests[2]!.body.messages ?? []
    expect(retryMessages.some((m) => m.role === 'assistant' && m.content?.includes('重点结论'))).toBe(true)
    expect(retryMessages.some((m) => m.role === 'user' && m.content?.includes('为什么'))).toBe(true)

    const followUpReply = dialog.getByRole('region', { name: 'AI 追问回复' })
    await expect(followUpReply).toBeVisible()
    await expect(followUpReply).toContainText('因为')
    await expect(followUpReply.locator('.aiMarkdownMath[role="math"]').first()).toHaveAttribute('aria-label', 'x_2 > 0')
    await expect(dialog.locator('.aiAssistantUserMessage').last()).toHaveText('为什么')
    await expect(followUpError).toHaveCount(0)

    const localDump = await page.evaluate(() => {
      const entries: Record<string, string | null> = {}
      for (const key of Object.keys(localStorage)) entries[key] = localStorage.getItem(key)
      return JSON.stringify(entries)
    })
    expect(localDump).not.toContain(AI_KEY)
    expect(localDump).not.toContain('重点结论')
    const sessionDump = await page.evaluate(() => JSON.stringify(sessionStorage))
    expect(sessionDump).not.toContain(AI_KEY)
  })

  test('cancels an in-flight AI explanation request and restores idle controls', async ({ context, page }) => {
    test.setTimeout(60_000)
    const mock = createAiMock()
    await context.route('https://api.deepseek.com/**', mock.handleRoute)
    await saveDeepSeekKey(page)
    await openStudyQuestion(page)

    const gate = createGate()
    mock.plans.push({ kind: 'hang', gate: gate.promise })
    await page.locator('.resultPanel').getByRole('button', { name: 'AI 讲解', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'AI 讲解与错因归纳' })
    await expect(dialog).toBeVisible()
    await expect.poll(() => mock.requests.length).toBe(1)

    const loading = dialog.locator('.aiAssistantLoading')
    await expect(loading).toContainText('可随时点击「取消请求」')
    const cancelBtn = dialog.getByRole('button', { name: '取消请求', exact: true })
    await expect(cancelBtn).toBeVisible()
    await cancelBtn.click()

    await expect(loading).toHaveCount(0)
    await expect(cancelBtn).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '开始生成', exact: true })).toBeVisible()
    await expect(dialog.locator('.aiAssistantIdleState')).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'AI 初始回复' })).toHaveCount(0)
    await expect(dialog.locator('.aiImportAlert.error')).toHaveCount(0)

    gate.release()
    await page.waitForTimeout(200)
    await expect(dialog.locator('.aiAssistantResultText')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '开始生成', exact: true })).toBeVisible()
  })

  test('shows not-configured guidance and navigates to AI settings when no key exists', async ({ page }) => {
    await page.goto('/')
    await openStudyQuestion(page)
    const requests: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('api.deepseek.com')) requests.push(request.url())
    })

    await page.locator('.resultPanel').getByRole('button', { name: 'AI 讲解', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'AI 讲解与错因归纳' })
    await expect(dialog).toBeVisible()
    const alert = dialog.getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('尚未配置 AI 助手')
    const goSettings = alert.getByRole('button', { name: '去设置配置', exact: true })
    await expect(goSettings).toBeVisible()
    await goSettings.click()

    await expect(page.getByRole('heading', { name: '学习偏好与设置', exact: true })).toBeVisible()
    await expect(page).toHaveURL(/section=ai/)
    await expect(page.getByRole('heading', { name: 'AI 助手（DeepSeek）', exact: true })).toBeVisible()
    expect(requests).toEqual([])
  })

  test('blank subjective submission hides AI grading entry, shows guidance, and sends no AI request', async ({
    context,
    page,
  }) => {
    test.setTimeout(60_000)
    const aiRequests: string[] = []
    await context.route('https://api.deepseek.com/**', async (route) => {
      aiRequests.push(route.request().url())
      await route.fulfill({
        status: 500,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: { message: 'should not be requested' } }),
      })
    })
    await saveDeepSeekKey(page)
    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await openAnnualPapers(page)

    const paperCard = page.locator('.paperCard').first()
    await paperCard.getByRole('button', { name: '展开 2026 年专项入口' }).click()
    await paperCard.getByRole('button', { name: /^主观案例 \(13\)$/ }).click()
    await expect(page.locator('.questionCard')).toBeVisible()

    await page.locator('header.practiceBar').getByRole('button', { name: '交卷', exact: true }).click()
    const summaryDialog = page.getByRole('dialog', { name: '确认本轮作答' })
    await expect(summaryDialog).toBeVisible()
    await summaryDialog.getByRole('button', { name: '确认交卷', exact: true }).click()
    await expect(page.locator('.settledOverview')).toBeVisible()

    await expect(page.locator('.settledAiHint')).toContainText('先作答主观题后再使用 AI 批改')
    await expect(page.getByRole('button', { name: 'AI 自动批改', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'AI 评分 JSON 回填', exact: true })).toHaveCount(0)

    const rubricPanel = page.locator('section.rubricPanel')
    await expect(rubricPanel).toBeVisible()
    await expect(rubricPanel.locator('.rubricAiHint')).toContainText('先作答主观题后再使用 AI 批改')
    const rubricIds = await rubricPanel.locator('.rubricItemId').allInnerTexts()
    expect(rubricIds.length).toBeGreaterThan(0)
    for (const idText of rubricIds) {
      expect(idText).toMatch(/^要点 \d+$/)
    }
    expect(aiRequests).toEqual([])
  })
})
