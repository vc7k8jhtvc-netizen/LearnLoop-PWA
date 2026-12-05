import type { AppRoute } from '../hooks/useHashRoute'
import type { SyncVisualMeta } from '../lib/autoSync'
import type { SyncVisualState, ThemeMode } from '../types'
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

interface TopBarProps {
  activeView: AppRoute['view']
  hydrated: boolean
  theme: ThemeMode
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
  const themeAction = theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'

  return (
    <header className="topbar">
      <div className="topbarInner">
        <button type="button" className="brandBtn" onClick={() => onNavigate({ view: 'home' })}>
          <span className="brandMark" aria-hidden="true">
            <BrandLogoIcon size={22} />
          </span>
          <span className="brandText">
            <span className="brandName">LearnLoop</span>
            <span className="brandSub">一级注册消防工程师</span>
          </span>
        </button>

        <nav className="desktopNav" aria-label="主导航">
          {MAIN_NAV.map(({ view, label, Icon }) => (
            <button
              key={view}
              type="button"
              className={`desktopNavItem${activeView === view ? ' active' : ''}`}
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
            <span className="shellToolLabel">{theme === 'dark' ? '清爽日间模式' : '护眼暗夜模式'}</span>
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
  return (
    <nav className="bottomTabBar" aria-label="底部导航">
      {MAIN_NAV.map(({ view, label, Icon }) => (
        <button
          key={view}
          type="button"
          className={`bottomTabItem${activeView === view ? ' active' : ''}`}
          aria-current={activeView === view ? 'page' : undefined}
          onClick={() => onNavigate({ view })}
        >
          <Icon size={20} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}
