import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { AppRoute } from '../hooks/useHashRoute'
import type { SyncVisualMeta } from '../lib/syncVisual'
import type { ResolvedTheme, SyncVisualState } from '../types'
import {
  BookOpenIcon,
  BrandLogoIcon,
  ChartBarIcon,
  CloudIcon,
  CloudOffIcon,
  MoonIcon,
  RefreshIcon,
  SettingsIcon,
  SunIcon,
} from './Icons'

interface GlassPointerState {
  rafId: number | null
  clientX: number
  clientY: number
  rect: DOMRect | null
  rectAt: number
}

const GLASS_RECT_CACHE_TTL_MS = 250
const glassPointerStates = new WeakMap<HTMLElement, GlassPointerState>()

function applyGlassPointerPosition(target: HTMLElement, state: GlassPointerState): void {
  const now =
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
  if (!state.rect || now - state.rectAt >= GLASS_RECT_CACHE_TTL_MS) {
    state.rect = target.getBoundingClientRect()
    state.rectAt = now
  }
  const rect = state.rect
  if (rect.width <= 0 || rect.height <= 0) return
  const x = ((state.clientX - rect.left) / rect.width) * 100
  const y = ((state.clientY - rect.top) / rect.height) * 100
  target.style.setProperty('--glass-mx', `${x.toFixed(1)}%`)
  target.style.setProperty('--glass-my', `${y.toFixed(1)}%`)
  target.style.setProperty('--glass-glint', '1')
}

export function handleGlassPointerMove(e: JSX.TargetedPointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return
  const target = e.currentTarget
  let state = glassPointerStates.get(target)
  if (!state) {
    state = { rafId: null, clientX: e.clientX, clientY: e.clientY, rect: null, rectAt: 0 }
    glassPointerStates.set(target, state)
  } else {
    state.clientX = e.clientX
    state.clientY = e.clientY
  }
  if (typeof requestAnimationFrame !== 'function') {
    applyGlassPointerPosition(target, state)
    return
  }
  if (state.rafId !== null) return
  state.rafId = requestAnimationFrame(() => {
    state.rafId = null
    applyGlassPointerPosition(target, state)
  })
}

export function handleGlassPointerLeave(e: JSX.TargetedPointerEvent<HTMLElement>) {
  const target = e.currentTarget
  const state = glassPointerStates.get(target)
  if (state) {
    if (state.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(state.rafId)
    }
    state.rafId = null
    state.rect = null
    state.rectAt = 0
  }
  target.style.setProperty('--glass-glint', '0')
}

interface TopBarProps {
  activeView: AppRoute['view']
  hydrated: boolean
  theme: ResolvedTheme
  syncConnected: boolean
  syncing: boolean
  syncError: boolean
  syncVisualState: SyncVisualState
  syncMeta: SyncVisualMeta
  onNavigate: (route: AppRoute) => void
  onToggleTheme: () => void
  onSyncNow: () => void
}

const MAIN_NAV = [
  { view: 'home', label: '学习', Icon: BookOpenIcon },
  { view: 'history', label: '记录', Icon: ChartBarIcon },
  { view: 'settings', label: '设置', Icon: SettingsIcon },
] as const

export function AppTopBar({
  activeView,
  hydrated,
  theme,
  syncConnected,
  syncing,
  syncError,
  syncVisualState,
  syncMeta,
  onNavigate,
  onToggleTheme,
  onSyncNow,
}: TopBarProps) {
  const themeAction = theme === 'dark' ? '切换为日间模式' : '切换为夜间模式'
  const activeNavIdx = MAIN_NAV.findIndex((item) => item.view === activeView)

  return (
    <header className="topbar" onPointerMove={handleGlassPointerMove} onPointerLeave={handleGlassPointerLeave}>
      <div className="topbarInner">
        <button
          type="button"
          className="brandBtn"
          data-nav-guard={activeView !== 'home' ? '' : undefined}
          onClick={() => onNavigate({ view: 'home' })}
        >
          <span className="brandMark" aria-hidden="true">
            <BrandLogoIcon size={22} />
          </span>
          <span className="brandText">
            <span className="brandName">LearnLoop</span>
          </span>
        </button>

        <nav className="desktopNav" aria-label="主导航" style={{ '--tab-idx': Math.max(0, activeNavIdx) }}>
          {activeNavIdx >= 0 && <span className="desktopNavSpringPill" aria-hidden="true" />}
          {MAIN_NAV.map(({ view, label, Icon }) => (
            <button
              key={view}
              type="button"
              className={`desktopNavItem${activeView === view ? ' active' : ''}`}
              data-nav-guard={activeView === view ? undefined : ''}
              aria-current={activeView === view ? 'page' : undefined}
              onClick={() => onNavigate({ view })}
            >
              <Icon size={19} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="topbarTools">
          <button
            type="button"
            className="iconToolBtn shellToolBtn"
            disabled={!hydrated}
            onClick={onToggleTheme}
            title={themeAction}
            aria-label={themeAction}
          >
            {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            <span className="shellToolLabel">{theme === 'dark' ? '日间模式' : '夜间模式'}</span>
          </button>

          <button
            type="button"
            className={`iconToolBtn shellToolBtn syncIconBtn${syncConnected ? ' connected' : ''}${syncMeta.modifierClass}`}
            disabled={!hydrated || syncing}
            onClick={onSyncNow}
            title={syncMeta.title}
            aria-label={syncMeta.ariaLabel}
          >
            {syncVisualState === 'syncing' ? (
              <RefreshIcon size={18} className="spin" />
            ) : syncMeta.isOffline ? (
              <CloudOffIcon size={18} />
            ) : (
              <CloudIcon size={18} />
            )}
            <span className="shellToolLabel">{syncing ? '正在同步' : '云同步'}</span>
            {(syncConnected || syncError) && <span className="syncBadgeDot" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>
  )
}

interface UpdateBannerProps {
  onApply: () => void
  onDismiss: () => void
}

/**
 * Non-blocking status banner offering one-click activation when a new Service Worker waits.
 */
export function AppUpdateBanner({ onApply, onDismiss }: UpdateBannerProps) {
  return (
    <div className="updateBannerWrap">
      <div className="updateBanner" role="status">
        <div className="updateBannerText">
          <strong>发现新版本</strong>
          <span>已下载最新离线缓存，刷新即可生效</span>
        </div>
        <div className="updateBannerActions">
          <button type="button" className="btn sm primary" onClick={onApply}>
            立即更新并刷新
          </button>
          <button type="button" className="btn sm ghost" onClick={onDismiss}>
            稍后
          </button>
        </div>
      </div>
    </div>
  )
}

interface BottomTabBarProps {
  activeView: AppRoute['view']
  onNavigate: (route: AppRoute) => void
}

export function AppBottomTabBar({ activeView, onNavigate }: BottomTabBarProps) {
  const [pressing, setPressing] = useState(false)
  const activeNavIdx = MAIN_NAV.findIndex((item) => item.view === activeView)

  return (
    <nav className="bottomTabBar" aria-label="底部导航">
      <div
        className={`bottomTabTrack${pressing ? ' pressing' : ''}`}
        style={{ '--tab-idx': Math.max(0, activeNavIdx) }}
      >
        {activeNavIdx >= 0 && <span className="bottomTabSpringPill" aria-hidden="true" />}
        {MAIN_NAV.map(({ view, label, Icon }) => (
          <button
            key={view}
            type="button"
            className={`bottomTabItem${activeView === view ? ' active' : ''}`}
            data-nav-guard={activeView === view ? undefined : ''}
            aria-current={activeView === view ? 'page' : undefined}
            onPointerDown={() => setPressing(true)}
            onPointerUp={() => setPressing(false)}
            onPointerCancel={() => setPressing(false)}
            onPointerLeave={() => setPressing(false)}
            onClick={() => onNavigate({ view })}
          >
            <Icon size={20} />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </nav>
  )
}
