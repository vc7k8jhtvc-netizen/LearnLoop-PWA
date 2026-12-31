export const BUDGET_KEYS: readonly string[]

export interface PerfBudgets {
  initialGzipBytes: number
  appShellGzipBytes: number
  swGzipBytes: number
  dataRawBytes: number
  mediaRawBytes: number
  offlineRawBytes: number
  otherRawBytes: number
  distRawBytes: number
}

export interface HtmlReference {
  tag: 'script' | 'link'
  rel: string
  raw: string
  isEntry: boolean
}

export interface DistFileBuckets {
  appShellFiles: string[]
  swFiles: string[]
  dataFiles: string[]
  mediaFiles: string[]
  otherFiles: string[]
}

export interface FreshnessInfo {
  version: string
  embeddedIn: string[]
  buildStamp: string
  dataStamp: string
}

export function walkDist(dir: string): string[]
export function parseHtmlReferences(html: string): HtmlReference[]
export function resolveDistReference(distDir: string, rel: string): string
export function classifyDistFiles(distDir: string, files: string[]): DistFileBuckets
export function checkDistFreshness(options: {
  distDir: string
  packageJsonPath: string
  files?: string[]
}): FreshnessInfo
export function runPerformanceCheck(options?: {
  distDir?: string
  budgetFile?: string
  packageJsonPath?: string
  log?: ((line: string) => void) | null
}): {
  budgets: PerfBudgets
  freshness: FreshnessInfo
  metrics: {
    initialGzip: number
    appShellGzip: number
    swGzip: number
    dataRaw: number
    mediaRaw: number
    offlineRaw: number
    otherRaw: number
    distRaw: number
  }
  otherFiles: string[]
}
