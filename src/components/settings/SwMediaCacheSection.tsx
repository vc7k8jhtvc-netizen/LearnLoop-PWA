import { useEffect, useRef, useState } from 'preact/hooks'
import { getMediaCacheStatus, requestMediaPrecache, type MediaCacheStatus } from '../../lib/mediaCacheStatus'
import { requestOfflineDataPrecache, type SwStatus } from '../../lib/swRegister'
import { DownloadIcon, RefreshIcon } from '../Icons'

interface SwStatusBadgeProps {
  swStatus: SwStatus
}

export function SwStatusBadge({ swStatus }: SwStatusBadgeProps) {
  if (swStatus.state === 'registered') {
    if (swStatus.dataDeferred) {
      return <span className="statusPill">按需离线缓存</span>
    }
    return <span className="statusPill connected">题库与讲义已缓存</span>
  }
  if (swStatus.state === 'preparing') return <span className="statusPill">正在缓存题库与讲义</span>
  if (swStatus.state === 'update_available') return <span className="statusPill connected">发现新版本</span>
  if (swStatus.state === 'failed' || swStatus.state === 'unsupported') {
    return <span className="statusPill">离线缓存不可用</span>
  }
  return null
}

interface SwStatusCalloutsProps {
  swStatus: SwStatus
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
}

export function SwStatusCallouts({ swStatus, onRetrySw, onApplySwUpdate }: SwStatusCalloutsProps) {
  return (
    <>
      {swStatus.state === 'update_available' && (
        <div className="securityCallout updateCallout" role="status">
          <strong>发现新版本离线缓存：</strong>
          后台已准备好最新应用，已缓存过的题库与讲义也已同步更新。
          {onApplySwUpdate && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm primary" onClick={onApplySwUpdate}>
                <RefreshIcon size={14} />
                <span>立即更新并刷新</span>
              </button>
            </div>
          )}
        </div>
      )}

      {swStatus.state === 'registered' && swStatus.updateError && (
        <div className="securityCallout" role="status">
          <strong>后台更新未完成：</strong>
          {swStatus.updateError}。
          {onRetrySw && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm soft" onClick={onRetrySw}>
                <RefreshIcon size={14} />
                <span>重试更新检查</span>
              </button>
            </div>
          )}
        </div>
      )}

      {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
        <div className="securityCallout" role="status">
          <strong>离线缓存不可用：</strong>
          {swStatus.reason}。你仍可正常在线刷题和同步记录，但断网后无法离线加载题库。
          {swStatus.state === 'failed' && onRetrySw && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm soft" onClick={onRetrySw}>
                <RefreshIcon size={14} />
                <span>重新检测离线缓存</span>
              </button>
            </div>
          )}
        </div>
      )}
    </>
  )
}

interface MediaCacheControlsProps {
  offlineReady: boolean
  dataDeferred?: boolean
  hiddenSubjectCodes?: readonly string[]
  isOnline: boolean
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function normalizeHiddenCodes(codes: readonly string[] | undefined): string[] {
  const normalized = new Set<string>()
  for (const code of codes ?? []) {
    if (typeof code !== 'string') continue
    const trimmed = code.trim()
    if (trimmed) normalized.add(trimmed)
  }
  return Array.from(normalized).sort()
}

export function MediaCacheControls({
  offlineReady,
  dataDeferred = false,
  hiddenSubjectCodes,
  isOnline,
  onNotify,
}: MediaCacheControlsProps) {
  const [mediaCaching, setMediaCaching] = useState(false)
  const [dataCaching, setDataCaching] = useState(false)
  const [fullOfflineCaching, setFullOfflineCaching] = useState(false)
  const [dataScopeDirty, setDataScopeDirty] = useState(false)
  const [mediaStatus, setMediaStatus] = useState<MediaCacheStatus | null>(null)
  const hidden = normalizeHiddenCodes(hiddenSubjectCodes)
  const hiddenKey = hidden.join('\u0000')
  const previousHiddenKeyRef = useRef(hiddenKey)
  const pendingScopeRenewalRef = useRef<string | null>(null)

  useEffect(() => {
    const currentHidden = hiddenKey ? hiddenKey.split('\u0000') : []
    if (previousHiddenKeyRef.current !== hiddenKey) {
      const previousHidden = previousHiddenKeyRef.current ? previousHiddenKeyRef.current.split('\u0000') : []
      const currentHiddenSet = new Set(currentHidden)
      const expandedVisibility = previousHidden.some((code) => !currentHiddenSet.has(code))
      previousHiddenKeyRef.current = hiddenKey
      pendingScopeRenewalRef.current = expandedVisibility && !dataDeferred ? hiddenKey : null
      setMediaStatus(null)
      setDataScopeDirty(expandedVisibility)
    }
    if (!offlineReady) return

    let active = true
    let interval: number | null = null
    let renewInFlight = false
    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval)
        interval = null
      }
    }
    const applyStatus = (status: MediaCacheStatus, stopWhenComplete = true) => {
      setMediaStatus((prev) =>
        prev && prev.cached === status.cached && prev.total === status.total && prev.caching === status.caching
          ? prev
          : status,
      )
      if (stopWhenComplete && !renewInFlight && status.cached === status.total && !status.caching) {
        stopPolling()
      }
    }
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return
      const status = await getMediaCacheStatus(currentHidden)
      if (!active || !status) return
      applyStatus(status)
    }
    const renewScope = async () => {
      renewInFlight = true
      let completed = false
      try {
        const [dataOk, status] = await Promise.all([
          requestOfflineDataPrecache(currentHidden),
          requestMediaPrecache(currentHidden),
        ])
        if (!active) return
        if (dataOk) setDataScopeDirty(false)
        if (status) applyStatus(status)
        else await refresh()
        completed = dataOk && status !== null && status.cached >= status.total
      } finally {
        renewInFlight = false
        if (active && !completed) pendingScopeRenewalRef.current = hiddenKey
      }
    }

    void refresh()
    interval = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    if (isOnline && !dataDeferred && pendingScopeRenewalRef.current === hiddenKey) {
      pendingScopeRenewalRef.current = null
      void renewScope()
    }
    return () => {
      active = false
      stopPolling()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [offlineReady, hiddenKey, isOnline, dataDeferred])

  if (!offlineReady) return null

  async function handlePrecacheMedia() {
    setMediaCaching(true)
    try {
      const status = await requestMediaPrecache(hidden)
      if (status) setMediaStatus(status)
      if (!status || status.cached < status.total) {
        onNotify('部分题图尚未缓存，请联网重试', 'error')
      }
    } finally {
      setMediaCaching(false)
    }
  }

  async function handlePrecacheData() {
    setDataCaching(true)
    try {
      const ok = await requestOfflineDataPrecache(hidden)
      if (ok) setDataScopeDirty(false)
      onNotify(ok ? '已缓存全部科目题库与离线讲义' : '全量题库缓存未完成，请联网重试', ok ? 'success' : 'error')
    } finally {
      setDataCaching(false)
    }
  }

  async function handlePrepareAllOffline() {
    setFullOfflineCaching(true)
    try {
      const [dataOk, status] = await Promise.all([requestOfflineDataPrecache(hidden), requestMediaPrecache(hidden)])
      if (dataOk) setDataScopeDirty(false)
      if (status) setMediaStatus(status)
      const mediaOk = status !== null && status.cached >= status.total
      if (dataOk && mediaOk) {
        onNotify('已完成全部题库、讲义与题图离线缓存', 'success')
      } else if (!dataOk && !mediaOk) {
        onNotify('全量离线缓存未完成，请保持联网并重试', 'error')
      } else if (!dataOk) {
        onNotify('题图已缓存，但部分题库或讲义未缓存完成，请联网重试', 'error')
      } else {
        onNotify('题库与讲义已缓存，部分题图尚未完成，请联网重试', 'error')
      }
    } finally {
      setFullOfflineCaching(false)
    }
  }

  const mediaBusy = mediaCaching || mediaStatus?.caching
  const anyBusy = fullOfflineCaching || dataCaching || mediaBusy
  const allMediaCached = mediaStatus !== null && mediaStatus.cached === mediaStatus.total

  return (
    <div className="settingsActions">
      <span className="sectionSub" role="status">
        {mediaStatus ? `离线图片缓存 ${mediaStatus.cached}/${mediaStatus.total}` : '离线图片缓存状态暂不可用'}
      </span>
      {(dataDeferred || dataScopeDirty || !allMediaCached) && (
        <button
          type="button"
          className="btn sm primary"
          disabled={anyBusy || !isOnline}
          onClick={handlePrepareAllOffline}
        >
          <DownloadIcon size={14} />
          <span>{fullOfflineCaching ? '正在准备全量离线…' : '一键准备全量离线'}</span>
        </button>
      )}
      {dataDeferred && (
        <button type="button" className="btn sm soft" disabled={anyBusy || !isOnline} onClick={handlePrecacheData}>
          <DownloadIcon size={14} />
          <span>{dataCaching ? '正在缓存全科题库…' : '缓存全部题库与讲义'}</span>
        </button>
      )}
      {!allMediaCached && (
        <button type="button" className="btn sm soft" disabled={anyBusy || !isOnline} onClick={handlePrecacheMedia}>
          <DownloadIcon size={14} />
          <span>{mediaBusy ? '正在缓存题图…' : '缓存全部题图供离线查看'}</span>
        </button>
      )}
    </div>
  )
}
