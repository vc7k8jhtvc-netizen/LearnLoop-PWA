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

/**
 * Sticky top navigation bar with brand home action, desktop primary navigation,
 * theme toggle, and cloud sync status trigger.
 */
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
  return (
    <header className="topbar">
      <div className="topbarInner">
        <button
          type="button"
          className="brandBtn"
          onClick={() => onNavigate({ view: 'home' })}
        >
          <span className="brandMark" aria-hidden="true">
            <BrandLogoIcon size={20} />
          </span>
          <span className="brandText">
            <span className="brandName">LearnLoop</span>
            <span className="brandSub">一消学习空间</span>
          </span>
        </button>

        <nav className="desktopNav" aria-label="主导航">
          <button
            type="button"
            className={`desktopNavItem${activeView === 'home' ? ' active' : ''}`}
            aria-current={activeView === 'home' ? 'page' : undefined}
            onClick={() => onNavigate({ view: 'home' })}
          >
            <BookOpenIcon size={16} />
            <span>学习</span>
          </button>
          <button
            type="button"
            className={`desktopNavItem${activeView === 'history' ? ' active' : ''}`}
            aria-current={activeView === 'history' ? 'page' : undefined}
            onClick={() => onNavigate({ view: 'history' })}
          >
            <ChartBarIcon size={16} />
            <span>记录</span>
          </button>
          <button
            type="button"
            className={`desktopNavItem${activeView === 'settings' ? ' active' : ''}`}
            aria-current={activeView === 'settings' ? 'page' : undefined}
            onClick={() => onNavigate({ view: 'settings' })}
          >
            <SettingsIcon size={16} />
            <span>设置</span>
          </button>
        </nav>

        <div className="topbarTools">
          <button
            type="button"
            className="iconToolBtn"
            disabled={!hydrated}
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
            aria-label={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
          >
            {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
          </button>

          <button
            type="button"
            className={`iconToolBtn syncIconBtn${syncConnected ? ' connected' : ''}${syncMeta.modifierClass}`}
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

/**
 * Mobile native bottom tab navigation bar (< 768px).
 */
export function AppBottomTabBar({ activeView, onNavigate }: BottomTabBarProps) {
  return (
    <nav className="bottomTabBar" aria-label="底部导航">
      <button
        type="button"
        className={`bottomTabItem${activeView === 'home' ? ' active' : ''}`}
        aria-current={activeView === 'home' ? 'page' : undefined}
        onClick={() => onNavigate({ view: 'home' })}
      >
        <span className="bottomTabIcon">
          <BookOpenIcon size={20} />
        </span>
        <span className="bottomTabLabel">学习</span>
      </button>
      <button
        type="button"
        className={`bottomTabItem${activeView === 'history' ? ' active' : ''}`}
        aria-current={activeView === 'history' ? 'page' : undefined}
        onClick={() => onNavigate({ view: 'history' })}
      >
        <span className="bottomTabIcon">
          <ChartBarIcon size={20} />
        </span>
        <span className="bottomTabLabel">记录</span>
      </button>
      <button
        type="button"
        className={`bottomTabItem${activeView === 'settings' ? ' active' : ''}`}
        aria-current={activeView === 'settings' ? 'page' : undefined}
        onClick={() => onNavigate({ view: 'settings' })}
      >
        <span className="bottomTabIcon">
          <SettingsIcon size={20} />
        </span>
        <span className="bottomTabLabel">设置</span>
      </button>
    </nav>
  )
}
