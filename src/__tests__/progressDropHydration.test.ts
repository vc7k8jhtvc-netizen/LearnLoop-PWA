import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storageSettings'
import type { SyncableProgress } from '../types'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'

const storageMocks = vi.hoisted(() => ({
  requestPersistentStorage: vi.fn(),
  loadSettings: vi.fn(),
  loadProgress: vi.fn(),
  loadSyncCredentials: vi.fn(),
  loadCloudClearOperations: vi.fn(),
  saveProgress: vi.fn(),
  saveSettings: vi.fn(),
}))

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>()
  return {
    ...actual,
    requestPersistentStorage: storageMocks.requestPersistentStorage,
    loadSettings: storageMocks.loadSettings,
    loadProgress: storageMocks.loadProgress,
    loadSyncCredentials: storageMocks.loadSyncCredentials,
    loadCloudClearOperations: storageMocks.loadCloudClearOperations,
    saveProgress: storageMocks.saveProgress,
    saveSettings: storageMocks.saveSettings,
  }
})

const dropMocks = vi.hoisted(() => ({
  takeProgressDropNotice: vi.fn(),
}))

vi.mock('../lib/progressDropQuarantine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/progressDropQuarantine')>()
  return {
    ...actual,
    takeProgressDropNotice: dropMocks.takeProgressDropNotice,
  }
})

import { useAppHydration } from '../components/app/useAppHydration'

describe('progress drop notification on hydration', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    storageMocks.requestPersistentStorage.mockReset()
    storageMocks.loadSettings.mockReset().mockResolvedValue({ ...DEFAULT_LOCAL_SETTINGS })
    storageMocks.loadProgress.mockReset().mockResolvedValue(createEmptyProgress())
    storageMocks.loadSyncCredentials.mockReset().mockResolvedValue({ githubToken: '', syncPassphrase: '' })
    storageMocks.loadCloudClearOperations.mockReset().mockResolvedValue([])
    storageMocks.saveProgress.mockReset()
    storageMocks.saveSettings.mockReset()
    dropMocks.takeProgressDropNotice.mockReset().mockReturnValue(null)
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
  })

  it('notifies the user with the preserved-record hint after local records are quarantined', async () => {
    dropMocks.takeProgressDropNotice.mockReturnValue({
      droppedActiveRuns: 1,
      droppedSettledRuns: 2,
      droppedTotal: 3,
      savedAt: 1000,
      savedTo: 'indexedDB',
    })
    const notify = vi.fn()
    const progressRef = { current: createEmptyProgress() }
    const setProgress = vi.fn((next: SyncableProgress) => {
      progressRef.current = next
    })
    const hook = renderHook(
      () =>
        useAppHydration({
          externalSyncSeqRef: { current: 0 },
          progressRef,
          settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
          syncCredsRef: { current: { githubToken: '', syncPassphrase: '' } },
          setProgress,
          setSettings: vi.fn(),
          setSyncCreds: vi.fn(),
          hydratePendingCloudClear: vi.fn(),
          setHydrated: vi.fn(),
          notify,
        }),
      {},
      dom,
    )
    await flushMicrotasks()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('检测到 3 条本地记录校验异常'), 'error', 8000)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已隔离保留原始数据'), 'error', 8000)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('原记录未被静默覆盖'), 'error', 8000)
    hook.unmount()
  })
})
