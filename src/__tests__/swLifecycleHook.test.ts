import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SwStatus } from '../lib/swRegister'
import { MiniEvent, type MiniDomHandle, installMiniDom, renderHook } from './helpers/miniDom'

const swMocks = vi.hoisted(() => ({
  getStatus: vi.fn<() => SwStatus>(),
  subscribe: vi.fn<(listener: (status: SwStatus) => void) => () => void>(),
  register: vi.fn<(options?: unknown) => Promise<SwStatus>>(),
  apply: vi.fn<() => boolean>(),
  check: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('../lib/swRegister', () => ({
  getSwStatus: swMocks.getStatus,
  subscribeSwStatus: swMocks.subscribe,
  registerAppServiceWorker: swMocks.register,
  applyServiceWorkerUpdate: swMocks.apply,
  checkForServiceWorkerUpdate: swMocks.check,
}))

import { useSwLifecycle } from '../components/app/useSwLifecycle'

describe('useSwLifecycle production branches', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    swMocks.getStatus.mockReturnValue({ state: 'idle' })
    swMocks.subscribe.mockReturnValue(() => {})
    swMocks.check.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('checks for updates on foreground resume and reports retry outcomes', async () => {
    const listeners: Array<(status: SwStatus) => void> = []
    swMocks.subscribe.mockImplementation((listener) => {
      listeners.push(listener)
      return () => {}
    })
    const notify = vi.fn()
    const hook = renderHook((props) => useSwLifecycle(props), { notify, isProd: true }, dom)

    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange'))
    expect(swMocks.check).not.toHaveBeenCalled()
    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange'))
    expect(swMocks.check).toHaveBeenCalledTimes(1)

    listeners[0]?.({ state: 'failed', reason: '探测失败' })
    expect(notify).toHaveBeenCalledWith(
      '离线缓存不可用：当前仍可在线刷题，但断网后无法离线使用（详情见设置）',
      'error',
      6000,
    )
    listeners[0]?.({ state: 'failed', reason: '探测失败' })
    expect(notify).toHaveBeenCalledTimes(1)
    hook.result.current.dismissSwUpdate()
    listeners[0]?.({ state: 'update_available' })
    expect(hook.result.current.swStatus).toEqual({ state: 'update_available' })
    expect(hook.result.current.swUpdateDismissed).toBe(false)
    listeners[0]?.({ state: 'registered' })
    expect(hook.result.current.swStatus).toEqual({ state: 'registered' })
    listeners[0]?.({ state: 'failed', reason: '探测失败' })
    expect(notify).toHaveBeenCalledTimes(2)

    swMocks.register.mockResolvedValueOnce({ state: 'registered', updateError: '更新失败' })
    await hook.result.current.handleRetrySw()
    expect(notify).toHaveBeenCalledWith('离线缓存已启用，但检查更新失败：更新失败', 'error', 5000)

    swMocks.register.mockResolvedValueOnce({ state: 'update_available' })
    await hook.result.current.handleRetrySw()
    expect(notify).toHaveBeenCalledWith('发现新版本，请点击「立即更新」切换至最新版本', 'info')

    swMocks.register.mockResolvedValueOnce({ state: 'registered' })
    await hook.result.current.handleRetrySw()
    expect(notify).toHaveBeenCalledWith('离线缓存已就绪，当前已是最新版本', 'success')

    swMocks.apply.mockReturnValueOnce(true)
    hook.result.current.handleApplySwUpdate()
    expect(notify).toHaveBeenCalledWith('正在切换至新版本并刷新…', 'info')
    swMocks.apply.mockReturnValueOnce(false)
    const reload = vi.fn()
    dom.window.location = { reload }
    hook.result.current.handleApplySwUpdate()
    expect(reload).toHaveBeenCalledTimes(1)
    hook.unmount()
  })
})
