import { useEffect, useState } from 'preact/hooks'
import { getMediaCacheStatus, requestMediaPrecache, type MediaCacheStatus } from '../../lib/mediaCacheStatus'
import { requestOfflineDataPrecache, type SwStatus } from '../../lib/swRegister'
import { DownloadIcon, RefreshIcon } from '../Icons'

interface SwStatusBadgeProps {
  swStatus: SwStatus
}

export function SwStatusBadge({ swStatus }: SwStatusBadgeProps) {
  if (swStatus.state === 'registered') {
    return <span className="statusPill connected">{swStatus.dataDeferred ? '按需离线缓存' : '题库与讲义已缓存'}</span>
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
          后台已准备好最新应用、题库与讲义。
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
  isOnline: boolean
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function MediaCacheControls({
  offlineReady,
  dataDeferred = false,
  isOnline,
  onNotify,
}: MediaCacheControlsProps) {
  const [mediaCaching, setMediaCaching] = useState(false)
  const [dataCaching, setDataCaching] = useState(false)
  const [mediaStatus, setMediaStatus] = useState<MediaCacheStatus | null>(null)

  useEffect(() => {
    if (!offlineReady) return
    let active = true
    let interval: number | null = null
    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval)
        interval = null
      }
    }
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return
      const status = await getMediaCacheStatus()
      if (!active) return
      if (status) {
        setMediaStatus((prev) =>
          prev && prev.cached === status.cached && prev.total === status.total && prev.caching === status.caching
            ? prev
            : status,
        )
        if (status.cached === status.total && !status.caching) {
          stopPolling()
        }
      }
    }
    void refresh()
    interval = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      stopPolling()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [offlineReady])

  if (!offlineReady) return null

  async function handlePrecacheMedia() {
    setMediaCaching(true)
    const status = await requestMediaPrecache()
    if (status) setMediaStatus(status)
    setMediaCaching(false)
    if (!status || status.cached < status.total) {
      onNotify('部分题图尚未缓存，请联网重试', 'error')
    }
  }

  async function handlePrecacheData() {
    setDataCaching(true)
    const ok = await requestOfflineDataPrecache()
    setDataCaching(false)
    onNotify(ok ? '已缓存全部科目题库与离线讲义' : '全量题库缓存未完成，请联网重试', ok ? 'success' : 'error')
  }

  const mediaBusy = mediaCaching || mediaStatus?.caching
  const allMediaCached = mediaStatus !== null && mediaStatus.cached === mediaStatus.total

  return (
    <div className="settingsActions">
      <span className="sectionSub" role="status">
        {mediaStatus ? `离线题图 ${mediaStatus.cached}/${mediaStatus.total}` : '离线题图状态暂不可用'}
      </span>
      {dataDeferred && (
        <button type="button" className="btn sm soft" disabled={dataCaching || !isOnline} onClick={handlePrecacheData}>
          <DownloadIcon size={14} />
          <span>{dataCaching ? '正在缓存全科题库…' : '缓存全部题库与讲义'}</span>
        </button>
      )}
      {!allMediaCached && (
        <button type="button" className="btn sm soft" disabled={mediaBusy || !isOnline} onClick={handlePrecacheMedia}>
          <DownloadIcon size={14} />
          <span>{mediaBusy ? '正在缓存题图…' : '缓存全部题图供离线查看'}</span>
        </button>
      )}
    </div>
  )
}
