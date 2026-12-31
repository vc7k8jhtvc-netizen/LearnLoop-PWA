export const URLS: {
  gbQuery: string
  hbQuery: string
  memLaws: string
  memAdminRegulations: string
  memOrders: string
  memStandardNotices: string
}
export const ISSUE_TITLE: string
export const ISSUE_LABEL: string
export const DEFAULT_RUN_BUDGET_MS: number
export const REQUEST_TIMEOUT_MS: number

export interface ParsedStandardCode {
  family: string
  number: string
  year: number | null
  base: string
  plain: string
}

export interface PlatformStandardRow {
  code: string
  name?: string
  state?: string
  actDate?: string
  issueDate?: string
  url?: string
}

export interface BaselineStandard {
  source: 'gb' | 'hb' | 'manual'
  code: string
  year: number
}

export interface TitleDateItem {
  title: string
  date: string
  href?: string
}

export interface NoticeChange extends TitleDateItem {
  kind?: 'added' | 'updated' | 'removed'
  previousDate?: string
}

export interface MinistryOrder {
  order: number
  title: string
  date: string
  href?: string
}

export type StandardChangeKind = 'newer-version' | 'baseline-abolished'

export interface StandardChange {
  kind: StandardChangeKind
  source: string
  code: string
  baselineYear: number
  foundCode: string
  foundYear: number | null
  name: string
  state: string
  effectiveDate: string
  issueDate: string
  url: string
}

export interface StandardEvaluation {
  status: 'ok' | 'changed' | 'missing' | 'invalid'
  changes: StandardChange[]
}

export interface TitleDiff {
  added: TitleDateItem[]
  updated: (TitleDateItem & { previousDate: string })[]
  removed: TitleDateItem[]
}

export interface IssueSyncResult {
  action:
    | 'created'
    | 'updated'
    | 'unchanged'
    | 'reopened'
    | 'kept-open'
    | 'suppressed'
    | 'closed'
    | 'none'
    | 'skipped'
    | 'error'
  number?: number
  detail?: string
}

export interface WatchFailure {
  source: string
  message: string
}

export interface WatchData {
  generatedAtText: string
  baselineUpdatedAt: string
  counts: {
    gb: number
    gbScheduled: number
    gbChecked: number
    gbBatch: number | null
    gbBatchCount: number
    hb: number
    hbChecked: number
    manual: number
    laws: number
    regulations: number
    maxOrder: number
    notices: number
  }
  standardChanges: StandardChange[]
  lawChanges: TitleDiff
  regChanges: TitleDiff
  orderChanges: MinistryOrder[]
  noticeChanges: NoticeChange[]
  notFound: { code: string; year: number; source: string }[]
  manual: BaselineStandard[]
  failures: WatchFailure[]
}

export function cleanText(value: unknown): string
export function cleanSacinfo(value: unknown): string
export function parseStandardCode(raw: string): ParsedStandardCode | null
export function evaluateStandard(
  item: { code: string; year: number; source: string },
  rows: PlatformStandardRow[],
): StandardEvaluation
export function decodeHtml(text: unknown): string
export function stripTags(text: unknown): string
export function parseMemListPage(html: string): TitleDateItem[]
export function parseMinistryOrdersPage(html: string): MinistryOrder[]
export function diffTitleList(baselineList: TitleDateItem[] | undefined, platformList: TitleDateItem[]): TitleDiff
export function buildNoticeChanges(diff: TitleDiff): NoticeChange[]
export function getExpectedSources(baseline: WatchBaseline, only?: 'standards' | 'gb' | 'hb' | 'regs' | null): string[]
export function diffMinistryOrders(maxKnownOrder: number, platformOrders: MinistryOrder[]): MinistryOrder[]
export function formatCstDate(ms: unknown): string
export function formatBeijingTime(date?: Date): string
export function computeGbBatch(date?: Date, batchCount?: number): number
export function hasFindings(data: WatchData): boolean
export function renderChangeSections(data: WatchData): string[]
export function renderIssueBody(data: WatchData): string
export function renderSummaryReport(data: WatchData, issueResult?: IssueSyncResult): string
export function describeIssueResult(result?: IssueSyncResult): string
export function request(
  url: string,
  options?: {
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    retries?: number
    backoffMs?: number
    fetchImpl?: typeof fetch
    deadline?: number | null
  },
): Promise<Response>
export function queryGb(
  code: string,
  options?: { fetchImpl?: typeof fetch; deadline?: number | null },
): Promise<PlatformStandardRow[]>
export function queryHb(
  code: string,
  options?: { fetchImpl?: typeof fetch; deadline?: number | null },
): Promise<PlatformStandardRow[]>
export function syncIssue(options: {
  repo?: string
  token?: string
  issueBody: string
  hasChanges: boolean
  timestampText: string
  allowClose?: boolean
  failures?: WatchFailure[]
  fetchImpl?: typeof fetch
}): Promise<IssueSyncResult>

export interface WatchBaseline {
  schemaVersion: number
  updatedAt: string
  standards: BaselineStandard[]
  laws: TitleDateItem[]
  administrativeRegulations: TitleDateItem[]
  ministryOrders: { maxKnownOrder: number }
  standardAnnouncements: TitleDateItem[]
}

export interface RunWatchResult {
  data: WatchData
  allSourcesFailed: boolean
  allSourcesSucceeded: boolean
  allowClose: boolean
  expectedSources: string[]
}

export function runWatch(options: {
  baseline: WatchBaseline
  now?: Date
  only?: 'standards' | 'gb' | 'hb' | 'regs' | null
  gbIntervalMs?: number
  hbIntervalMs?: number
  gbBatch?: number
  gbBatchCount?: number
  fullGb?: boolean
  timeBudgetMs?: number
  fetchImpl?: typeof fetch
  log?: ((text: string) => void) | null
}): Promise<RunWatchResult>

export function runWatchCli(options?: {
  argv?: string[]
  env?: Record<string, string | undefined>
  baseline?: WatchBaseline
  now?: Date
  fetchImpl?: typeof fetch
  log?: ((text: string) => void) | null
}): Promise<{
  exitCode: number
  data: WatchData
  issueResult: IssueSyncResult
  report: string
  allSourcesFailed: boolean
  allowClose: boolean
}>
