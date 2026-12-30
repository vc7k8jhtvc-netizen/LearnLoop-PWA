import { render } from 'preact'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { cleanupDevServiceWorker, readSessionStorageSafely } from './lib/devServiceWorkerCleanup'
import './styles/app.css'

const PRELOAD_RELOAD_KEY = 'learnloop:preload-reload-at'
const PRELOAD_RELOAD_COOLDOWN_MS = 60_000

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    try {
      const last = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) ?? '0')
      const now = Date.now()
      if (!Number.isFinite(last) || now - last > PRELOAD_RELOAD_COOLDOWN_MS) {
        sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now))
        event.preventDefault()
        window.location.reload()
      }
    } catch {
      // Fall back to default error handling -> ErrorBoundary
    }
  })
}

async function bootstrap() {
  try {
    if (window.self !== window.top) return
  } catch {
    return
  }

  if (import.meta.env.DEV) {
    const reloading = await cleanupDevServiceWorker({
      enabled: true,
      serviceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null,
      cacheStorage: typeof caches !== 'undefined' ? caches : null,
      sessionStorage: readSessionStorageSafely(),
      reload: () => window.location.reload(),
    })
    if (reloading) return
  }

  const rootEl = document.getElementById('app')
  if (!rootEl) return
  render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
    rootEl,
  )
}

void bootstrap()
