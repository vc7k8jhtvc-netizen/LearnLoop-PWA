import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import {
  applyServiceWorkerUpdate,
  checkForServiceWorkerUpdate,
  getSwStatus,
  registerAppServiceWorker,
  subscribeSwStatus,
  type SwStatus,
} from '../../lib/swRegister'

interface UseSwLifecycleParams {
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
  /** Defaults to the production build flag; overridable for tests. */
  isProd?: boolean
}

/**
 * Tracks Service Worker registration/update state, triggers foreground update checks,
 * and exposes non-intrusive retry/apply actions for the app shell and settings page.
 */
export function useSwLifecycle({ notify, isProd = Boolean(import.meta.env.PROD) }: UseSwLifecycleParams) {
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())
  const [swUpdateDismissed, setSwUpdateDismissed] = useState(false)
  const notifiedSwFailureRef = useRef<string | null>(null)

  // Periodically check for Service Worker updates when returning to foreground (e.g. iOS Standalone PWA)
  useEffect(() => {
    if (!isProd || typeof document === 'undefined') return
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkForServiceWorkerUpdate()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [isProd])

  useEffect(() => {
    return subscribeSwStatus((next) => {
      setSwStatus(next)
      if (next.state === 'update_available') {
        setSwUpdateDismissed(false)
      } else if (next.state === 'failed' && notifiedSwFailureRef.current !== next.reason) {
        notifiedSwFailureRef.current = next.reason
        notify('离线缓存不可用：当前仍可在线刷题，但断网后无法离线使用（详情见设置）', 'error', 6000)
      } else if (next.state === 'registered') {
        notifiedSwFailureRef.current = null
      }
    })
  }, [notify])

  const handleRetrySw = useCallback(async () => {
    if (!isProd) {
      notify('开发模式下不启用 Service Worker 离线缓存', 'info')
      return
    }
    const status = await registerAppServiceWorker({ force: true })
    setSwStatus(status)
    if (status.state === 'registered' && status.updateError) {
      notify(`离线缓存已启用，但检查更新失败：${status.updateError}`, 'error', 5000)
    } else if (status.state === 'update_available') {
      notify('发现新版本，请点击「立即更新」切换至最新版本', 'info')
    } else if (status.state === 'registered') {
      notify('离线缓存已就绪，当前已是最新版本', 'success')
    }
  }, [notify, isProd])

  const handleApplySwUpdate = useCallback(() => {
    if (applyServiceWorkerUpdate()) {
      notify('正在切换至新版本并刷新…', 'info')
    } else {
      window.location.reload()
    }
  }, [notify])

  const dismissSwUpdate = useCallback(() => {
    setSwUpdateDismissed(true)
  }, [])

  return {
    swStatus,
    swUpdateDismissed,
    dismissSwUpdate,
    handleRetrySw,
    handleApplySwUpdate,
  }
}
