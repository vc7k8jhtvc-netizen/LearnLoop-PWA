import type https from 'node:https'

export interface HttpsStaticServerOptions {
  rootDir: string
  host?: string
  port?: number
  basePath?: string
  resolveDir?: () => string
}

export interface HttpsStaticServerInstance {
  server: https.Server
  port: number
  url: string
  resetMetrics: () => void
  getMetrics: () => { requestsByPath: Record<string, number> }
  setRootDir: (nextDir: string) => void
  close: () => Promise<void>
}

export function normalizeBasePath(basePath?: string | null): string
export function createHttpsStaticServer(options: HttpsStaticServerOptions): Promise<HttpsStaticServerInstance>
