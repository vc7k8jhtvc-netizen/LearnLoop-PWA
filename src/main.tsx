import { render } from 'preact'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { cleanupDevServiceWorker } from './lib/devServiceWorkerCleanup'
import './styles/app.css'

async function bootstrap() {
  if (window.self !== window.top) return

  const reloading = await cleanupDevServiceWorker({
    enabled: import.meta.env.DEV,
    serviceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null,
    cacheStorage: typeof caches !== 'undefined' ? caches : null,
    sessionStorage: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
    reload: () => window.location.reload(),
  })
  if (reloading) return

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
