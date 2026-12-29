import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { LocalSettings, ResolvedTheme, ThemeMode } from '../types'
import { DARK_THEME_COLOR, LIGHT_THEME_COLOR } from '../lib/themeColors'

interface UseThemeModeOptions {
  themeSetting: ThemeMode | undefined
  fontScale: LocalSettings['fontScale']
  onUpdateTheme: (nextTheme: ResolvedTheme) => void
}

/**
 * Resolves the active theme ('light' | 'dark') from 'light' | 'dark' | 'system',
 * listens to OS color-scheme changes, synchronizes PWA status bar meta tags,
 * and applies reading fontScale to documentElement.
 */
export function useThemeMode({ themeSetting, fontScale, onUpdateTheme }: UseThemeModeOptions) {
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = (event: MediaQueryListEvent | MediaQueryList) => setSystemPrefersDark(event.matches)
    sync(mq)
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync)
      return () => mq.removeEventListener('change', sync)
    }
    mq.addListener(sync)
    return () => mq.removeListener(sync)
  }, [])

  const theme: ResolvedTheme =
    themeSetting === 'system' ? (systemPrefersDark ? 'dark' : 'light') : themeSetting === 'dark' ? 'dark' : 'light'
  const themeRef = useRef(theme)
  themeRef.current = theme

  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.dataset.theme = theme
    const themeColor = theme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR
    document.querySelectorAll('meta[name="theme-color"]').forEach((metaTheme) => {
      metaTheme.setAttribute('content', themeColor)
    })
    const appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    if (appleStatus) {
      appleStatus.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default')
    }
  }, [theme])

  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.dataset.fontScale = fontScale ?? 'normal'
  }, [fontScale])

  const toggleTheme = useCallback(() => {
    const next: ResolvedTheme = themeRef.current === 'dark' ? 'light' : 'dark'
    onUpdateTheme(next)
  }, [onUpdateTheme])

  return { theme, systemPrefersDark, toggleTheme }
}
