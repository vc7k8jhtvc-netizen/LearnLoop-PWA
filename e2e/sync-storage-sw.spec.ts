import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { createHttpsStaticServer } from '../scripts/e2e-https-server.mjs'
import { decryptProgress, type EncryptedProgressEnvelope } from '../src/lib/crypto'
import {
  clickMainNavigation,
  jumpToQuestion,
  expectLectureTabReady,
  expectNoAxeViolations,
  getPracticeNoteInput,
  openAnnualPapers,
  triggerHomeRenderError,
  waitForSwAndAllPacksCached,
} from './helpers'

test.describe('Sync, Storage, Recovery & Service Worker E2E Suite', () => {
  test('blocks app interaction when loaded inside a sandboxed frame', async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => {
      const frame = document.createElement('iframe')
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
      frame.src = new URL('./', window.location.href).href
      document.body.append(frame)
    })

    const embeddedApp = page.frameLocator('iframe')
    await expect(embeddedApp.locator('#frame-blocker')).toBeVisible()
    await expect(embeddedApp.locator('#app')).toBeHidden()
  })

  test('settings backup export/import quarantines inconsistent runs', async ({ page }) => {
    await page.goto('/')
    await expectLectureTabReady(page)

    // Navigate to settings
    await clickMainNavigation(page, '设置')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expect(page.locator('#settings-backup')).toContainText('导出的 JSON 与 Markdown 为未加密明文')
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

    await page.locator('#settings-backup input[type="file"]').setInputFiles({
      name: 'synthetic-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(syntheticBackup), 'utf-8'),
    })
    await expect(page.locator('.toast')).toContainText('1 条格式异常条目被自动隔离跳过')

    await clickMainNavigation(page, '记录')
    const firstSummaryTile = page.locator('.summaryTile').first()
    const accentSummaryTile = page.locator('.summaryTile.accent').first()
    await expect(accentSummaryTile).toBeVisible()
    const tileStyle = await firstSummaryTile.evaluate((el) => {
      const cs = getComputedStyle(el)
      const valueColor = getComputedStyle(el.querySelector('.summaryTileValue')!).color
      return { bg: cs.backgroundColor, bgImg: cs.backgroundImage, border: cs.borderTopColor, valueColor }
    })
    const accentStyle = await accentSummaryTile.evaluate((el) => {
      const cs = getComputedStyle(el)
      const valueColor = getComputedStyle(el.querySelector('.summaryTileValue')!).color
      return { bg: cs.backgroundColor, bgImg: cs.backgroundImage, border: cs.borderTopColor, valueColor }
    })
    expect(accentStyle.bgImg).toBe('none')
    expect(accentStyle.bg).toBe(tileStyle.bg)
    expect(accentStyle.border).toBe(tileStyle.border)
    expect(accentStyle.valueColor).not.toBe(tileStyle.valueColor)
    await expect(page.getByText('E2E 合法历史记录')).toBeVisible()
    await expect(page.getByText('E2E 畸形作弊记录')).toHaveCount(0)
  })

  test('falls back cleanly without IndexedDB and keeps secrets out of localStorage', async ({ browser }) => {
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
    await noIdbPage.locator('#settings-sync').getByRole('button', { name: '保存配置' }).click()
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
    await noIdbPage.locator('#settings-sync').getByRole('button', { name: '保存配置' }).click()
    await expect(noIdbPage.locator('.toast')).toContainText('IndexedDB')
    await expect(noIdbPage.locator('.statusPill').first()).toHaveText('仅本地存储')

    const lsDump = await noIdbPage.evaluate(() => JSON.stringify(localStorage))
    expect(lsDump).not.toContain('github_pat_e2e_secret')
    expect(lsDump).not.toContain('SecretPass#2026')

    await noIdbContext.close()
  })

  test('supports offline cold reload after Service Worker precache completes @webkit', async ({ page, context }) => {
    await page.goto('/')
    await expectLectureTabReady(page)
    await waitForSwAndAllPacksCached(page)

    await context.setOffline(true)
    await page.reload()

    await expectLectureTabReady(page)
    await openAnnualPapers(page)
    await expect(page.getByRole('heading', { name: '2026 年真题卷', exact: true })).toBeVisible()
    await clickMainNavigation(page, '设置')
    await expect(page.getByText('题库与讲义已缓存', { exact: true })).toBeVisible()
    await expect(page.getByText(/^离线图片缓存 \d+\/\d+$/)).toBeVisible()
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
    // Ensure exit timer flush settles before taking the pre-crash baseline snapshot
    await page.waitForFunction(() => {
      const raw = localStorage.getItem('learnloop:progress-v1')
      if (!raw) return false
      try {
        const parsed = JSON.parse(raw) as {
          data?: { activeRuns?: Record<string, { updatedAt?: number; drafts?: Record<string, unknown> }> }
          activeRuns?: Record<string, { updatedAt?: number; drafts?: Record<string, unknown> }>
        }
        const runs = Object.values((parsed.data ?? parsed).activeRuns ?? {})
        return runs.length > 0 && Object.keys(runs[0]?.drafts ?? {}).length > 0
      } catch {
        return false
      }
    })
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )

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

      const hostOffline = await page.evaluate(() => navigator.onLine === false)
      if (hostOffline) {
        await context.addInitScript(() => {
          Object.defineProperty(Navigator.prototype, 'onLine', {
            configurable: true,
            get() {
              return sessionStorage.getItem('__e2e_mock_offline') !== '1'
            },
          })
        })
      }
      const setNetworkOffline = async (offline: boolean) => {
        if (hostOffline) {
          await page.evaluate((off) => {
            sessionStorage.setItem('__e2e_mock_offline', off ? '1' : '0')
          }, offline)
        }
        await context.setOffline(offline)
        if (hostOffline) {
          await page.evaluate((off) => {
            window.dispatchEvent(new Event(off ? 'offline' : 'online'))
          }, offline)
        }
      }

      const passphrase = 'AutoSyncPass#2026'
      let cachedUploadedRaw = ''
      let cachedProgress: Awaited<ReturnType<typeof decryptProgress>> | null = null
      const readUploadedProgress = async () => {
        const raw = lastUploadedRaw
        if (!raw) return null
        if (raw === cachedUploadedRaw) return cachedProgress
        try {
          const envelope = JSON.parse(raw) as EncryptedProgressEnvelope
          if (envelope.format !== 'learnloop-encrypted-progress') return null
          const progress = await decryptProgress(envelope, passphrase)
          cachedUploadedRaw = raw
          cachedProgress = progress
          return progress
        } catch {
          return null
        }
      }
      const waitForRemoteRun = async (
        predicate: (snapshot: { currentIndex: number; answeredCount: number }) => boolean,
      ) => {
        await expect
          .poll(
            async () => {
              const progress = await readUploadedProgress()
              if (!progress) return false
              const run = Object.values(progress.activeRuns)[0]
              if (!run) return false
              const answeredCount = Object.values(run.drafts).filter(
                (draft) => Array.isArray(draft.selected) && draft.selected.length > 0,
              ).length
              return predicate({ currentIndex: run.currentIndex, answeredCount })
            },
            // Non-urgent edits respect the 20s min push interval after the startup push.
            { timeout: 30_000 },
          )
          .toBe(true)
      }

      await page.goto('/')
      await expectLectureTabReady(page)

      // 1. Configure sync credentials in Settings (auto-sync checkbox defaults to checked)
      await clickMainNavigation(page, '设置')
      await page.locator('#gh-token').fill('github_pat_e2e_autosync')
      await page.locator('#sync-passphrase').fill(passphrase)
      await page.locator('#settings-sync').getByRole('button', { name: '保存配置' }).click()
      await expect(page.locator('.statusPill').first()).toHaveText('已开启加密同步')
      await expect(page.locator('#settings-sync')).toContainText('导出进度备份与 Markdown 文件为明文，不加密')

      // Wait for startup auto-sync to settle before making edits so later assertions don't race it
      await expect(page.locator('.syncMetaFooter b')).not.toHaveText('尚未同步', { timeout: 15_000 })
      await expect(page.getByRole('button', { name: '立即同步' })).toBeEnabled()
      const putsAfterStartup = putCount

      // 2. Start unfinished exam run, answer Q1 without submitting -> debounced auto-sync uploads encrypted envelope
      await clickMainNavigation(page, '学习')
      await openAnnualPapers(page)
      await page.locator('.paperCard').first().getByRole('button', { name: '刷整卷' }).click()
      await page.locator('.optBtn').first().click()
      await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('header.practiceBar .syncIconBtn')).toBeVisible()

      await waitForRemoteRun((snap) => snap.currentIndex === 0 && snap.answeredCount >= 1)
      await expect.poll(() => putCount).toBeGreaterThan(putsAfterStartup)
      expect(lastUploadedRaw).not.toContain('2026 年真题卷')
      const uploadedEnv = JSON.parse(lastUploadedRaw) as { format?: string }
      expect(uploadedEnv.format).toBe('learnloop-encrypted-progress')

      // 3. Move to Q2, select option, and exit -> exit_practice flushes immediately (no 20s wait)
      await jumpToQuestion(page, 2)
      await expect(page.locator('.qOrdinalBadge')).toContainText('2')
      await page.locator('.optBtn').first().click()
      await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')
      await page.locator('button.practiceBackBtn').click()
      await waitForRemoteRun((snap) => snap.currentIndex === 1 && snap.answeredCount >= 2)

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
      await expect(page).toHaveURL(/#\/practice\//)
      await expect(page.locator('.qOrdinalBadge')).toContainText('2')
      await expect(page.locator('.optBtn').first()).toHaveAttribute('aria-pressed', 'true')

      // 5. Offline edit defers silently with explicit offline-dirty indicator, then online reconnect flushes
      await expect(page.locator('header.practiceBar .syncIconBtn.syncing')).toHaveCount(0)
      const putCountBeforeOffline = putCount
      await setNetworkOffline(true)
      await expect(page.locator('header.practiceBar .syncIconBtn.offline')).toBeVisible()
      await jumpToQuestion(page, 3)
      await page.locator('.optBtn').first().click()
      await expect(page.locator('header.practiceBar .syncIconBtn.offlineDirty')).toBeVisible()
      await expect(page.locator('.practiceBarTitle span')).toContainText('离线暂存')
      await page.waitForFunction(() => {
        const raw = localStorage.getItem('learnloop:progress-v1')
        if (!raw) return false
        try {
          const parsed = JSON.parse(raw) as {
            data?: { activeRuns?: Record<string, { drafts?: Record<string, { selected?: string[] }> }> }
            activeRuns?: Record<string, { drafts?: Record<string, { selected?: string[] }> }>
          }
          const drafts = Object.values((parsed.data ?? parsed).activeRuns ?? {})[0]?.drafts ?? {}
          return Object.values(drafts).filter((d) => Array.isArray(d.selected) && d.selected.length > 0).length >= 3
        } catch {
          return false
        }
      })
      expect(putCount).toBe(putCountBeforeOffline)
      await expect(page.locator('.toast.error')).toHaveCount(0)

      await setNetworkOffline(false)
      await waitForRemoteRun((snap) => snap.currentIndex === 2 && snap.answeredCount >= 3)
      await expect.poll(() => putCount).toBeGreaterThan(putCountBeforeOffline)
      await expect(page.locator('header.practiceBar .syncIconBtn.offlineDirty')).toHaveCount(0)
    })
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
    await page.locator('#settings-backup input[type="file"]').setInputFiles({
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

    await page.locator('#settings-backup input[type="file"]').setInputFiles({
      name: archiveDownload.suggestedFilename(),
      mimeType: 'application/json',
      buffer: Buffer.from(archiveRaw, 'utf-8'),
    })
    await expect(page.locator('.toast')).toContainText('历史归档已恢复 1 轮记录')
    await expect(page.locator('.dataStatChip', { hasText: '已结算轮次' }).locator('strong')).toHaveText('1')

    await clickMainNavigation(page, '记录')
    await expect(page.getByText('归档恢复回归卷').first()).toBeVisible()
  })

  test('settings AI card exposes only DeepSeek fields and saves the key locally without network access', async ({
    page,
  }) => {
    const aiRequests: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('api.deepseek.com')) aiRequests.push(request.url())
    })

    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: '学习偏好与设置' })).toBeVisible()
    await expect(page.locator('#ai-model')).toHaveValue('deepseek-flash')
    await expect(page.locator('#ai-reasoning-effort')).toHaveValue('high')
    await expect(page.locator('#ai-show-citations')).toBeChecked()
    await expect(page.locator('#ai-provider')).toHaveCount(0)
    await expect(page.locator('#ai-base-url')).toHaveCount(0)
    await expect(page.locator('#ai-web-search-enabled')).toHaveCount(0)
    await expect(page.locator('#ai-search-api-key')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '从 OpenCode 配置导入' })).toHaveCount(0)

    await page.locator('#ai-api-key').fill('sk-deepseek-e2e-key')
    await page.getByRole('button', { name: '保存 AI 配置', exact: true }).click()
    await expect(page.locator('.toast')).toContainText('AI 助手配置已保存')
    await page.reload()
    await expect(page.locator('#ai-api-key')).toHaveValue('sk-deepseek-e2e-key')
    await expect(page.locator('#ai-model')).toHaveValue('deepseek-flash')
    await expect(page.locator('#ai-reasoning-effort')).toHaveValue('high')
    await expect(page.locator('#ai-show-citations')).toBeChecked()
    await expectNoAxeViolations(page)
    expect(aiRequests).toEqual([])
  })

  test('14. Two-release Service Worker upgrade keeps shell and data consistent through update and offline cold start @webkit', async ({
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
    const fullSha = (content: string | Buffer) =>
      crypto
        .createHash('sha256')
        .update(typeof content === 'string' ? content.replace(/\r\n/g, '\n') : content)
        .digest('hex')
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
    const v2PackFullSha = fullSha(v2PackText)
    const v2PackSha = v2PackFullSha.slice(0, 12)

    const v1ManifestRaw = await fs.readFile(path.join(v1Dir, 'data', 'manifest.json'), 'utf-8')
    const v1DataStamp = fullSha(v1ManifestRaw).slice(0, 12)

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
    const v2ManifestFullSha = fullSha(v2ManifestText)
    const v2DataStamp = v2ManifestFullSha.slice(0, 12)

    const v1SwRaw = await fs.readFile(path.join(v1Dir, 'sw.js'), 'utf-8')
    const buildStampMatch = v1SwRaw.match(/const CACHE_NAME = `\$\{CACHE_PREFIX\}([a-f0-9]+)-[a-f0-9]+`/)
    expect(buildStampMatch?.[1]).toBeTruthy()
    const v1BuildStamp = buildStampMatch![1]
    const v2BuildStamp = crypto
      .createHash('sha256')
      .update(`${v1BuildStamp}:${v2Index}`, 'utf-8')
      .digest('hex')
      .slice(0, 12)
    const replaceShellHashes = (source: string, index: string, entry: string, newEntry: string, keepEntry: boolean) =>
      source.replace(/const SHELL_HASHES = (\{[^\n]+\})/, (_line, raw: string) => {
        const hashes = JSON.parse(raw) as Record<string, string>
        const entrySha = hashes[entry]
        if (!keepEntry) delete hashes[entry]
        hashes[newEntry] = keepEntry ? fullSha(gateSource) : entrySha
        hashes['./'] = hashes['./index.html'] = fullSha(index)
        return 'const SHELL_HASHES = ' + JSON.stringify(hashes)
      })
    const replaceDataHashes = (source: string, updates: Record<string, string>) =>
      source.replace(/const DATA_HASHES = (\{[^\n]+\})/, (_line, raw: string) => {
        const hashes = JSON.parse(raw) as Record<string, string>
        return 'const DATA_HASHES = ' + JSON.stringify({ ...hashes, ...updates })
      })
    const v1Sw = replaceShellHashes(v1SwRaw, v1Index, v1Entry, gateEntry, true).replace(
      /const BUILD_ASSETS = (\[[^\n]+\])/,
      (_line, raw: string) => 'const BUILD_ASSETS = ' + JSON.stringify([...(JSON.parse(raw) as string[]), gateEntry]),
    )
    await fs.writeFile(path.join(v1Dir, 'sw.js'), v1Sw, 'utf-8')
    const v2Sw = replaceDataHashes(
      replaceShellHashes(v1SwRaw, v2Index, v1Entry, v2Entry, false)
        .replace(/const BUILD_ASSETS = (\[[^\n]+\])/, (line) => line.replace(v1Entry, v2Entry))
        .replaceAll(v1BuildStamp, v2BuildStamp)
        .replaceAll(v1DataStamp, v2DataStamp),
      {
        './data/manifest.json': v2ManifestFullSha,
        './data/fire_technical.json': v2PackFullSha,
      },
    )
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
    await expect(page.locator('.archiveRetentionRow')).toContainText('历史归档占用：')
    await page.getByRole('button', { name: '历史轮次归档与保留' }).click()
    const archiveRegion = page.getByRole('region', { name: '历史轮次归档与保留' })
    await expect(archiveRegion).toBeVisible()
    await expect(archiveRegion.locator('#history-retention-policy')).toBeVisible()
    const clearTrigger = page.getByRole('button', { name: '清除学习记录…' })
    await expect(clearTrigger).toBeVisible()
    await expect(page.getByLabel(/同时清除全部题目笔记/)).toHaveCount(0)
    await expect(page.locator('.dataStatChip', { hasText: '进行中草稿' }).locator('strong')).toHaveText('1')
    await expect(page.locator('.dataStatChip', { hasText: '题目笔记' }).locator('strong')).toHaveText('1')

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

  test('16. GitHub Pages subpath (/LearnLoop-PWA/) loads relative assets, data packs, and SW offline cache without root-path 404s @webkit', async ({
    browser,
  }) => {
    const srv = await createHttpsStaticServer({ rootDir: 'dist', port: 0, basePath: '/LearnLoop-PWA/' })
    const isoContext = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await isoContext.newPage()
    const failedResponses: string[] = []
    page.on('response', (res) => {
      if (res.status() >= 400 && res.url().startsWith('https://127.0.0.1:')) {
        failedResponses.push(`${res.status()} ${res.url()}`)
      }
    })
    try {
      await page.goto(srv.url)
      await expectLectureTabReady(page)
      await waitForSwAndAllPacksCached(page)
      expect(failedResponses).toEqual([])
      expect(new URL(page.url()).pathname).toBe('/LearnLoop-PWA/')

      await isoContext.setOffline(true)
      await page.reload()
      await expectLectureTabReady(page)
      expect(new URL(page.url()).pathname).toBe('/LearnLoop-PWA/')
    } finally {
      await isoContext.close()
      await srv.close()
    }
  })
})
