import { h, type ComponentProps } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalBackupCacheCard, summarizeHandbookSubjectLoad } from '../components/settings/LocalBackupCacheCard'
import { MediaCacheControls } from '../components/settings/SwMediaCacheSection'
import { SettingsView } from '../components/SettingsView'
import { createEmptyProgress } from '../lib/progressSanitize'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { ManifestSubject, SubjectPack } from '../types'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderComponent } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const cacheMocks = vi.hoisted(() => ({
  getMediaCacheStatus: vi.fn(),
  requestMediaPrecache: vi.fn(),
  requestOfflineDataPrecache: vi.fn(),
}))

const downloadMocks = vi.hoisted(() => ({
  downloadTextFile: vi.fn(),
  downloadBlobFile: vi.fn(),
}))

vi.mock('../lib/mediaCacheStatus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/mediaCacheStatus')>()
  return {
    ...actual,
    getMediaCacheStatus: cacheMocks.getMediaCacheStatus,
    requestMediaPrecache: cacheMocks.requestMediaPrecache,
  }
})

vi.mock('../lib/swRegister', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/swRegister')>()
  return {
    ...actual,
    requestOfflineDataPrecache: cacheMocks.requestOfflineDataPrecache,
  }
})

vi.mock('../lib/download', () => downloadMocks)

function makeManifestSubject(code: string, shortName: string): ManifestSubject {
  return {
    code,
    name: shortName,
    shortName,
    exam: '一级注册消防工程师',
    file: `data/${code}.json`,
    sha: 'abcdef123456',
    questionCount: 4,
    eligibleCount: 3,
    kpCount: 2,
    years: ['2025'],
  }
}

describe('offline cache scope and handbook export progress', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    cacheMocks.getMediaCacheStatus.mockReset()
    cacheMocks.requestMediaPrecache.mockReset()
    cacheMocks.requestOfflineDataPrecache.mockReset()
    downloadMocks.downloadTextFile.mockReset()
    downloadMocks.downloadBlobFile.mockReset()
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('refreshes media status and renews data+media when hidden subjects change', async () => {
    cacheMocks.getMediaCacheStatus.mockImplementation(async (hidden: readonly string[] = []) => ({
      cached: hidden.length > 0 ? 1 : 2,
      total: 2,
      caching: false,
    }))
    cacheMocks.requestMediaPrecache.mockImplementation(async (hidden: readonly string[] = []) => ({
      cached: hidden.length > 0 ? 1 : 2,
      total: 2,
      caching: false,
    }))
    cacheMocks.requestOfflineDataPrecache.mockResolvedValue(true)

    const renderControls = (hiddenSubjectCodes: readonly string[]) =>
      renderComponent(
        h(MediaCacheControls, {
          offlineReady: true,
          dataDeferred: false,
          hiddenSubjectCodes,
          isOnline: true,
          onNotify: vi.fn(),
        }),
        dom.container,
      )

    renderControls(['fire_case'])
    await flushMicrotasks()
    expect(cacheMocks.getMediaCacheStatus).toHaveBeenLastCalledWith(['fire_case'])
    expect(dom.container.textContent).toContain('离线图片缓存 1/2')
    expect(cacheMocks.requestOfflineDataPrecache).not.toHaveBeenCalled()
    expect(cacheMocks.requestMediaPrecache).not.toHaveBeenCalled()

    renderControls([])
    await flushMicrotasks()
    await flushMicrotasks()

    expect(cacheMocks.requestOfflineDataPrecache).toHaveBeenCalledWith([])
    expect(cacheMocks.requestMediaPrecache).toHaveBeenCalledWith([])
    expect(cacheMocks.getMediaCacheStatus).toHaveBeenCalledWith([])
    expect(dom.container.textContent).toContain('离线图片缓存 2/2')
  })

  it('refreshes status on hidden-scope changes without bypassing deferred bulk policy', async () => {
    cacheMocks.getMediaCacheStatus.mockResolvedValue({ cached: 1, total: 2, caching: false })
    cacheMocks.requestOfflineDataPrecache.mockResolvedValue(true)
    cacheMocks.requestMediaPrecache.mockResolvedValue({ cached: 2, total: 2, caching: false })
    const renderControls = (hiddenSubjectCodes: readonly string[]) =>
      renderComponent(
        h(MediaCacheControls, {
          offlineReady: true,
          dataDeferred: true,
          hiddenSubjectCodes,
          isOnline: true,
          onNotify: vi.fn(),
        }),
        dom.container,
      )

    renderControls(['fire_case'])
    await flushMicrotasks()
    renderControls([])
    await flushMicrotasks()

    expect(cacheMocks.getMediaCacheStatus).toHaveBeenLastCalledWith([])
    expect(cacheMocks.requestOfflineDataPrecache).not.toHaveBeenCalled()
    expect(cacheMocks.requestMediaPrecache).not.toHaveBeenCalled()
    expect(
      Array.from(dom.container.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('一键准备全量离线'),
      ),
    ).toBe(true)
  })

  it('always validates the current data scope during full offline preparation when dataDeferred is false', async () => {
    cacheMocks.getMediaCacheStatus.mockResolvedValue({ cached: 1, total: 2, caching: false })
    cacheMocks.requestMediaPrecache.mockResolvedValue({ cached: 2, total: 2, caching: false })
    cacheMocks.requestOfflineDataPrecache.mockResolvedValue(true)
    const onNotify = vi.fn()

    renderComponent(
      h(MediaCacheControls, {
        offlineReady: true,
        dataDeferred: false,
        hiddenSubjectCodes: ['fire_case'],
        isOnline: true,
        onNotify,
      }),
      dom.container,
    )
    await flushMicrotasks()

    const prepareBtn = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('一键准备全量离线'),
    )!
    prepareBtn.click()
    await flushMicrotasks()
    await flushMicrotasks()

    expect(cacheMocks.requestOfflineDataPrecache).toHaveBeenCalledWith(['fire_case'])
    expect(cacheMocks.requestMediaPrecache).toHaveBeenCalledWith(['fire_case'])
    expect(onNotify).toHaveBeenCalledWith('已完成全部题库、讲义与题图离线缓存', 'success')
  })

  it('forwards SettingsView hidden subject codes into the media cache scope', async () => {
    cacheMocks.getMediaCacheStatus.mockResolvedValue({ cached: 1, total: 2, caching: false })

    renderComponent(
      h(SettingsView, {
        initialSection: 'backup',
        settings: { ...DEFAULT_LOCAL_SETTINGS, hiddenSubjectCodes: ['fire_case'] },
        syncCredentials: { githubToken: '', syncPassphrase: '' },
        progress: createEmptyProgress(),
        subjects: [],
        packs: {},
        syncing: false,
        swStatus: { state: 'registered' },
        commitProgress: vi.fn(),
        onUpdateSettings: vi.fn(async () => true),
        onUpdateCredentials: vi.fn(async () => true),
        onUpdateSyncConfig: vi.fn(async () => true),
        onSyncNow: vi.fn(),
        onClearProgress: vi.fn(async () => {}),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()

    expect(cacheMocks.getMediaCacheStatus).toHaveBeenCalledWith(['fire_case'])
  })

  it('keeps exporting after a failed subject recovers while other subject packs are still missing', async () => {
    const pack = makeSampleSubjectPack()
    const casePack: SubjectPack = {
      ...pack,
      subject: { ...pack.subject, code: 'fire_case', name: '消防安全案例分析', shortName: '案例分析' },
    }
    const otherPack: SubjectPack = {
      ...pack,
      subject: { ...pack.subject, code: 'other_safety', name: '其他安全', shortName: '其他安全' },
    }
    const subjects = [
      makeManifestSubject('fire_technical', '技术实务'),
      makeManifestSubject('fire_case', '案例分析'),
      makeManifestSubject('other_safety', '其他安全'),
    ]
    const progress = {
      ...createEmptyProgress(),
      questionNotes: {
        '1': { canonicalId: 1, text: '防火分区笔记', updatedAt: 100 },
      },
    }
    const onLoadSubjects = vi.fn()
    const onRetrySubjects = vi.fn()
    const onNotify = vi.fn()
    const renderCard = (overrides: Partial<ComponentProps<typeof LocalBackupCacheCard>>) =>
      renderComponent(
        h(LocalBackupCacheCard, {
          progress,
          subjects,
          packs: { fire_technical: pack },
          loadingSubjects: {},
          packErrors: { fire_case: 'HTTP 500' },
          hiddenSubjectCodes: [],
          swStatus: { state: 'idle' },
          onImportProgress: vi.fn(),
          onRestoreHistoryArchive: vi.fn(),
          onClearProgress: vi.fn(async () => {}),
          onArchiveSettledRuns: vi.fn(),
          onNotify,
          onLoadSubjects,
          onRetrySubjects,
          ...overrides,
        }),
        dom.container,
      )

    renderCard({})
    await flushMicrotasks()
    expect(
      summarizeHandbookSubjectLoad({
        subjects,
        packs: { fire_technical: pack },
        packErrors: { fire_case: 'HTTP 500' },
      }).allLoaded,
    ).toBe(false)

    const exportBtn = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('导出复习手册'),
    )!
    exportBtn.click()
    await flushMicrotasks()
    expect(onRetrySubjects).toHaveBeenCalledWith(['fire_case'])
    expect(onLoadSubjects).toHaveBeenCalledWith(['other_safety'])

    // Recover the failed pack while leaving the other missing subject unloaded. The export
    // state must keep advancing instead of leaving the pending scope and buttons stuck.
    onLoadSubjects.mockClear()
    renderCard({
      packs: { fire_technical: pack, fire_case: casePack },
      packErrors: {},
      loadingSubjects: {},
    })
    await flushMicrotasks()
    expect(onLoadSubjects).toHaveBeenCalledWith(['other_safety'])
    expect(downloadMocks.downloadTextFile).not.toHaveBeenCalled()

    renderCard({
      packs: { fire_technical: pack, fire_case: casePack },
      packErrors: {},
      loadingSubjects: { other_safety: true },
    })
    await flushMicrotasks()
    expect(downloadMocks.downloadTextFile).not.toHaveBeenCalled()

    renderCard({
      packs: { fire_technical: pack, fire_case: casePack, other_safety: otherPack },
      packErrors: {},
      loadingSubjects: {},
    })
    await flushMicrotasks()
    await flushMicrotasks()

    expect(downloadMocks.downloadTextFile).toHaveBeenCalledTimes(1)
    expect(downloadMocks.downloadTextFile.mock.calls[0][1]).toContain('防火分区笔记')
    const exportBtnAfter = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('导出复习手册'),
    )!
    expect(exportBtnAfter.disabled).toBe(false)
    expect(dom.container.textContent).not.toContain('正在等待科目题库加载完成')
  })

  it('aborts a pending handbook export only when a subject pack actually fails', async () => {
    const pack = makeSampleSubjectPack()
    const otherPack: SubjectPack = {
      ...pack,
      subject: { ...pack.subject, code: 'other_safety', name: '其他安全', shortName: '其他安全' },
    }
    const subjects = [
      makeManifestSubject('fire_technical', '技术实务'),
      makeManifestSubject('fire_case', '案例分析'),
      makeManifestSubject('other_safety', '其他安全'),
    ]
    const progress = {
      ...createEmptyProgress(),
      questionNotes: {
        '1': { canonicalId: 1, text: '防火分区笔记', updatedAt: 100 },
      },
    }
    const onNotify = vi.fn()
    const renderCard = (overrides: Partial<ComponentProps<typeof LocalBackupCacheCard>>) =>
      renderComponent(
        h(LocalBackupCacheCard, {
          progress,
          subjects,
          packs: { fire_technical: pack },
          loadingSubjects: {},
          packErrors: { fire_case: 'HTTP 500' },
          hiddenSubjectCodes: [],
          swStatus: { state: 'idle' },
          onImportProgress: vi.fn(),
          onRestoreHistoryArchive: vi.fn(),
          onClearProgress: vi.fn(async () => {}),
          onArchiveSettledRuns: vi.fn(),
          onNotify,
          onLoadSubjects: vi.fn(),
          onRetrySubjects: vi.fn(),
          ...overrides,
        }),
        dom.container,
      )

    renderCard({})
    await flushMicrotasks()
    const exportBtn = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('导出复习手册'),
    )!
    exportBtn.click()
    await flushMicrotasks()

    renderCard({
      packs: { fire_technical: pack, other_safety: otherPack },
      packErrors: { fire_case: 'HTTP 500 again' },
      loadingSubjects: {},
    })
    await flushMicrotasks()

    expect(downloadMocks.downloadTextFile).not.toHaveBeenCalled()
    expect(onNotify).toHaveBeenLastCalledWith(expect.stringContaining('仍有 1 科题库加载失败'), 'error')
    const exportBtnAfter = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('导出复习手册'),
    )!
    expect(exportBtnAfter.disabled).toBe(false)
  })
})
