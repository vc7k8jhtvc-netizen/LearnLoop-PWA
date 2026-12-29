import { expect, test } from '@playwright/test'
import { decryptProgress, encryptProgress, type EncryptedProgressEnvelope } from '../src/lib/crypto'
import type { SyncableProgress } from '../src/types'
import { clickMainNavigation, expectLectureTabReady, openAnnualPapers, waitForSwAndAllPacksCached } from './helpers'

const PASS_PHRASE = 'ConflictPass#2026'
const TOKEN = 'github_pat_e2e_conflict'

function shaFor(n: number): string {
  return n.toString(16).padStart(40, '0')
}

test.describe('Cloud sync conflict recovery with live Service Worker', () => {
  test('retries a 409 upload, re-fetches and merges the concurrent remote note, and keeps sync green @webkit', async ({
    page,
    context,
    browserName,
  }) => {
    test.setTimeout(90_000)
    // Playwright WebKit does not intercept cross-origin context.route mocks while a Service Worker
    // controls the page, so on WebKit we disable SW registration and still exercise the 409 flow.
    const swControlled = browserName !== 'webkit'
    if (!swControlled) {
      await context.addInitScript(() => {
        if (!navigator.serviceWorker) return
        Object.defineProperty(navigator.serviceWorker, 'register', {
          configurable: true,
          value: () => Promise.reject(new Error('Service Worker disabled for WebKit conflict interception test')),
        })
      })
    }

    let remoteContent = ''
    let remoteSha = ''
    let remoteEtag = ''
    let lastUploadedRaw = ''
    let conflictArmed = false
    let conflictTriggered = false
    const putStatuses: number[] = []
    const seenAuthHeaders = new Set<string>()

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-GitHub-Api-Version, If-None-Match, Accept',
      'Access-Control-Expose-Headers': 'ETag',
    }
    const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' }

    await context.route('https://api.github.com/**', async (route) => {
      const req = route.request()
      const url = req.url()
      const method = req.method()

      if (method === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: corsHeaders })
        return
      }
      if (method !== 'GET' && method !== 'PUT') {
        await route.fulfill({ status: 404, headers: jsonHeaders, body: '{}' })
        return
      }
      const auth = req.headers().authorization
      if (auth) seenAuthHeaders.add(auth)

      if (method === 'GET' && url.includes('/git/ref/heads/')) {
        await route.fulfill({
          status: 200,
          headers: jsonHeaders,
          body: JSON.stringify({ ref: 'refs/heads/sync' }),
        })
        return
      }

      if (method === 'GET' && url.includes('/contents/')) {
        if (!remoteContent) {
          await route.fulfill({
            status: 404,
            headers: jsonHeaders,
            body: JSON.stringify({ message: 'Not Found' }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          headers: remoteEtag ? { ...jsonHeaders, ETag: remoteEtag } : jsonHeaders,
          body: JSON.stringify({
            type: 'file',
            sha: remoteSha,
            encoding: 'base64',
            size: Buffer.byteLength(remoteContent, 'utf-8'),
            content: Buffer.from(remoteContent, 'utf-8').toString('base64'),
          }),
        })
        return
      }

      if (method === 'PUT' && url.includes('/contents/')) {
        if (conflictArmed) {
          conflictArmed = false
          conflictTriggered = true
          putStatuses.push(409)
          const currentEnvelope = JSON.parse(remoteContent) as EncryptedProgressEnvelope
          const currentProgress = await decryptProgress(currentEnvelope, PASS_PHRASE)
          const remoteUpdatedAt = Date.now()
          const concurrentRemote: SyncableProgress = {
            ...currentProgress,
            updatedAt: remoteUpdatedAt,
            questionNotes: {
              ...currentProgress.questionNotes,
              '911001': { canonicalId: 911001, text: '对端并发新笔记', updatedAt: remoteUpdatedAt },
            },
          }
          remoteContent = JSON.stringify(await encryptProgress(concurrentRemote, PASS_PHRASE, 10_000), null, 2) + '\n'
          remoteSha = shaFor(9001)
          remoteEtag = '"e2e-conflict-v2"'
          await route.fulfill({
            status: 409,
            headers: jsonHeaders,
            body: JSON.stringify({ message: 'progress.json does not match the current sha' }),
          })
          return
        }
        const body = JSON.parse(req.postData() ?? '{}') as { content?: string }
        lastUploadedRaw = Buffer.from(body.content ?? '', 'base64').toString('utf-8')
        remoteContent = lastUploadedRaw
        putStatuses.push(200)
        remoteSha = shaFor(1000 + putStatuses.length)
        remoteEtag = `"e2e-put-${putStatuses.length}"`
        await route.fulfill({
          status: 200,
          headers: jsonHeaders,
          body: JSON.stringify({ content: { sha: remoteSha } }),
        })
        return
      }

      await route.fulfill({ status: 404, headers: jsonHeaders, body: '{}' })
    })

    await page.goto('/')
    await expectLectureTabReady(page)
    if (swControlled) {
      await waitForSwAndAllPacksCached(page)
      expect(await page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)
    }

    // 1. Configure sync credentials -> startup auto-sync creates the encrypted remote file.
    await clickMainNavigation(page, '设置')
    await page.locator('#gh-token').fill(TOKEN)
    await page.locator('#sync-passphrase').fill(PASS_PHRASE)
    await page.locator('#settings-sync').getByRole('button', { name: '保存配置' }).click()
    await expect(page.locator('#settings-sync .statusPill')).toHaveText('已开启加密同步')
    await expect(page.locator('.syncMetaFooter b')).not.toHaveText('尚未同步', { timeout: 20_000 })
    await expect(page.getByRole('button', { name: '立即同步' })).toBeEnabled()
    expect(remoteContent).not.toBe('')
    expect(putStatuses.length).toBeGreaterThanOrEqual(1)
    expect(putStatuses.every((status) => status === 200)).toBe(true)
    const initialEnvelope = JSON.parse(remoteContent) as EncryptedProgressEnvelope
    expect(initialEnvelope.format).toBe('learnloop-encrypted-progress')

    // 2. Create a local unfinished-practice draft, then arm a 409 conflict before exiting.
    await clickMainNavigation(page, '学习')
    await expectLectureTabReady(page)
    await openAnnualPapers(page)
    await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷', exact: true }).click()
    await expect(page.locator('.questionCard')).toBeVisible()
    await page.locator('.questionCard .optBtn').first().click()
    await expect(page.locator('.questionCard .optBtn').first()).toHaveAttribute('aria-pressed', 'true')
    await page.waitForFunction(() => {
      const raw = localStorage.getItem('learnloop:progress-v1')
      if (!raw) return false
      try {
        const parsed = JSON.parse(raw) as {
          data?: { activeRuns?: Record<string, { drafts?: Record<string, { selected?: string[] }> }> }
          activeRuns?: Record<string, { drafts?: Record<string, { selected?: string[] }> }>
        }
        const runs = Object.values((parsed.data ?? parsed).activeRuns ?? {})
        return runs.some((run) =>
          Object.values(run.drafts ?? {}).some((draft) => Array.isArray(draft.selected) && draft.selected.length > 0),
        )
      } catch {
        return false
      }
    })

    const putsBeforeConflict = putStatuses.length
    conflictArmed = true
    await page.locator('button.practiceBackBtn').click()
    await expect(page.locator('.learningHeroCard')).toBeVisible()

    // 3. First PUT gets 409 -> client re-fetches updated remote, merges, and retries PUT successfully.
    await expect.poll(() => putStatuses.slice(putsBeforeConflict), { timeout: 20_000 }).toEqual([409, 200])
    expect(conflictTriggered).toBe(true)
    await expect(page.locator('.toast.error')).toHaveCount(0)

    const finalEnvelope = JSON.parse(lastUploadedRaw) as EncryptedProgressEnvelope
    expect(finalEnvelope.format).toBe('learnloop-encrypted-progress')
    const finalProgress = await decryptProgress(finalEnvelope, PASS_PHRASE)
    const activeRuns = Object.values(finalProgress.activeRuns)
    expect(activeRuns.length).toBeGreaterThan(0)
    const hasLocalDraft = activeRuns.some((run) =>
      Object.values(run.drafts ?? {}).some((draft) => Array.isArray(draft.selected) && draft.selected.length > 0),
    )
    expect(hasLocalDraft).toBe(true)
    expect(finalProgress.questionNotes['911001']?.text).toBe('对端并发新笔记')
    expect([...seenAuthHeaders]).toEqual([`Bearer ${TOKEN}`])

    // 4. Sync UI reports healthy state and the real Service Worker still controls the page.
    await clickMainNavigation(page, '设置')
    await expect(page.locator('#settings-sync .statusPill')).toHaveText('已开启加密同步')
    await expect(page.locator('.syncMetaFooter b')).not.toHaveText('尚未同步')
    await expect(page.locator('.syncMetaFooter')).not.toContainText('上次同步未完成')
    if (swControlled) {
      expect(await page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)
    }
  })

  test('blocks saving an invalid sync target with a role=alert error and keeps secrets out of web storage @webkit', async ({
    page,
  }) => {
    await page.goto('/#/settings?section=sync')
    await expect(page.getByRole('heading', { name: '学习偏好与设置', exact: true })).toBeVisible()

    await page.getByRole('button', { name: '自定义同步仓库' }).click()
    await page.locator('#gh-owner').fill('invalid owner')
    await page.locator('#gh-token').fill('github_pat_invalid_target')
    await page.locator('#sync-passphrase').fill('InvalidTargetPass#2026')
    await expect(page.locator('#settings-sync .settingsDirtyPill')).toBeVisible()
    const draftRaw = await page.evaluate(() => sessionStorage.getItem('learnloop:cloud-sync-draft-v1'))
    expect(draftRaw).toContain('invalid owner')
    expect(draftRaw).not.toContain('github_pat_invalid_target')
    expect(draftRaw).not.toContain('InvalidTargetPass#2026')

    await page.locator('#settings-sync').getByRole('button', { name: '保存配置' }).click()
    const alert = page.locator('#settings-sync').getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('无法保存')
    await expect(alert).toContainText('同步目标配置无效')
    await expect(page.locator('#settings-sync .statusPill')).toHaveText('仅本地存储')

    const storageDump = await page.evaluate(() =>
      JSON.stringify({
        local: Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])),
        session: Object.fromEntries(Object.keys(sessionStorage).map((key) => [key, sessionStorage.getItem(key)])),
      }),
    )
    expect(storageDump).not.toContain('github_pat_invalid_target')
    expect(storageDump).not.toContain('InvalidTargetPass#2026')
  })

  test('confirms before leaving settings with unsaved non-sensitive drafts', async ({ page }) => {
    await page.goto('/#/settings?section=sync')
    await expect(page.getByRole('heading', { name: '学习偏好与设置', exact: true })).toBeVisible()

    await page.getByRole('button', { name: '自定义同步仓库' }).click()
    await page.locator('#gh-branch').fill('draft-branch')
    await page.locator('#gh-token').fill('github_pat_unsaved_draft')
    await page.locator('#sync-passphrase').fill('UnsavedDraftPass#2026')
    await expect(page.locator('#settings-sync .settingsDirtyPill')).toBeVisible()
    const draftRaw = await page.evaluate(() => sessionStorage.getItem('learnloop:cloud-sync-draft-v1'))
    expect(draftRaw).toContain('draft-branch')
    expect(draftRaw).not.toContain('github_pat_unsaved_draft')
    expect(draftRaw).not.toContain('UnsavedDraftPass#2026')

    const confirmMessages: string[] = []
    page.once('dialog', async (dialog) => {
      confirmMessages.push(dialog.message())
      await dialog.dismiss()
    })
    await page.locator('nav.desktopNav').getByRole('button', { name: '学习', exact: true }).click()
    await expect.poll(() => confirmMessages.length).toBe(1)
    expect(confirmMessages[0]).toContain('未保存')
    await expect(page.getByRole('heading', { name: '学习偏好与设置', exact: true })).toBeVisible()
    await expect(page).toHaveURL(/settings/)

    page.once('dialog', async (dialog) => {
      confirmMessages.push(dialog.message())
      await dialog.accept()
    })
    await page.locator('nav.desktopNav').getByRole('button', { name: '学习', exact: true }).click()
    await expectLectureTabReady(page)
    await expect(page).toHaveURL(/#\/home/)
    expect(confirmMessages[1]).toContain('未保存')
  })
})
