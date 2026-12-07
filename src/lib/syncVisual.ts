import type { SyncVisualState } from '../types'

export interface SyncVisualMeta {
  modifierClass: string
  title: string
  ariaLabel: string
  footerHint: string
  isOffline: boolean
}

const SYNC_VISUAL_META: Record<SyncVisualState, SyncVisualMeta> = {
  disconnected: {
    modifierClass: '',
    title: '云端同步未开启（点击去设置）',
    ariaLabel: '开启加密云同步',
    footerHint: '',
    isOffline: false,
  },
  syncing: {
    modifierClass: ' syncing',
    title: '正在加密同步云端进度…',
    ariaLabel: '正在加密同步云端进度',
    footerHint: '',
    isOffline: false,
  },
  offline_dirty: {
    modifierClass: ' offlineDirty',
    title: '当前离线，有本地改动待联网自动同步',
    ariaLabel: '离线暂存中，恢复联网后将自动同步',
    footerHint: ' · 离线暂存中（联网后自动同步）',
    isOffline: true,
  },
  offline: {
    modifierClass: ' offline',
    title: '当前处于离线状态',
    ariaLabel: '当前处于离线状态',
    footerHint: ' · 当前离线',
    isOffline: true,
  },
  error: {
    modifierClass: ' error',
    title: '云端同步失败（点击重试）',
    ariaLabel: '云端同步失败，点击重试',
    footerHint: ' · 上次同步未完成',
    isOffline: false,
  },
  pending: {
    modifierClass: ' pending',
    title: '有本地改动等待自动同步（点击立即加密同步）',
    ariaLabel: '等待自动同步，点击立即加密同步',
    footerHint: ' · 等待自动同步',
    isOffline: false,
  },
  synced: {
    modifierClass: '',
    title: '云端已同步（点击立即同步）',
    ariaLabel: '立即加密云同步',
    footerHint: '',
    isOffline: false,
  },
}

/** Returns consistent visual class, labels, and status hints for a SyncVisualState. */
export function getSyncVisualMeta(state: SyncVisualState): SyncVisualMeta {
  return SYNC_VISUAL_META[state]
}
