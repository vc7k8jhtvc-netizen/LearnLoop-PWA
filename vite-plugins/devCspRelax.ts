import type { Plugin } from 'vite'

/**
 * Vite dev serves CSS through inline <style> tags and HMR over a WebSocket, both
 * of which the production meta CSP forbids. Relax only during `vite serve` so
 * `npm run dev` renders the real UI while production keeps the strict policy.
 */
export function devCspRelax(): Plugin {
  return {
    name: 'learnloop-dev-csp-relax',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace("connect-src 'self'", "connect-src 'self' ws: wss:")
    },
  }
}
