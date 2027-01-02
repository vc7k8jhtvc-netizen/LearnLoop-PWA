#!/usr/bin/env node
// Weekly legal/standard update watch for LearnLoop-PWA.
//
// Reads the reviewed baseline (scripts/legal-watch-baseline.json), queries public
// official sources (national standard platform, industry standard platform and the
// MEM legal/standards columns), diffs the live state against the baseline, writes a
// Markdown report and keeps a single GitHub issue in sync (create/update on new
// findings, auto-close once the baseline catches up).
//
// Pure helpers are exported for unit tests; the CLI entry only runs when executed
// directly. No third-party dependencies: Node >= 22 built-in fetch only.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')
const BASELINE_PATH = path.join(ROOT, 'scripts', 'legal-watch-baseline.json')

export const URLS = {
  gbQuery: 'https://std.samr.gov.cn/gb/search/gbQueryPage',
  hbQuery: 'https://hbba.sacinfo.org.cn/stdQueryList',
  memLaws: 'https://www.mem.gov.cn/fw/flfgbz/fg/fl_6143/',
  memAdminRegulations: 'https://www.mem.gov.cn/fw/flfgbz/fg/xzfg_6144/',
  memOrders: 'https://www.mem.gov.cn/gk/zfxxgkpt/fdzdgknr/33/34/index_1771.shtml',
  memStandardNotices: 'https://www.mem.gov.cn/fw/flfgbz/bz/bzgg/',
}

export const ISSUE_TITLE = '[法规巡检] 法规与标准更新提醒'
export const ISSUE_LABEL = 'legal-watch'

const ACTIVE_STATES = new Set(['现行', '即将实施'])
const USER_AGENT = 'Mozilla/5.0 (compatible; LearnLoopLegalWatch/1.0; weekly legal update watch)'
const ALLOWED_ONLY_VALUES = new Set(['standards', 'gb', 'hb', 'regs'])
/** Whole-run wall-clock budget (15 min), leaving room for diagnostics inside the 20 min job timeout. */
export const DEFAULT_RUN_BUDGET_MS = 15 * 60_000
export const REQUEST_TIMEOUT_MS = 15_000
const REQUEST_RETRIES = 1
const REQUEST_BACKOFF_MS = 2_000

const REG_SOURCES = ['laws', 'administrativeRegulations', 'ministryOrders', 'standardNotices']

const SOURCE_LABELS = {
  gb: '国家标准信息公共服务平台',
  hb: '行业标准信息服务平台',
  manual: '平台未收录（人工关注）',
  laws: '应急管理部·法律',
  administrativeRegulations: '应急管理部·行政法规',
  ministryOrders: '应急管理部·部令',
  standardNotices: '应急管理部·标准公告',
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function cleanText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function cleanSacinfo(value) {
  return cleanText(String(value ?? '').replace(/<\/?sacinfo>/g, ''))
}

const STD_CODE_RE = /^([A-Z]+(?:\/[A-Z]+)?)\s*([A-Z]{0,2}\s*\d+(?:\.\d+)?)\s*(?:[-—－–]\s*(\d{4}))?$/

/**
 * Parse a standard code such as "GB/T 3836.1-2021", "XF/T 3019—2023" or "GB 4351".
 * `plain` folds the /T recommendation suffix so platform spellings like
 * "AQ 8001-2007" and "AQ/T 8001-2007" resolve to the same standard.
 */
export function parseStandardCode(raw) {
  if (typeof raw !== 'string') return null
  const text = cleanText(raw.replace(/<[^>]+>/g, ' '))
  const match = text.match(STD_CODE_RE)
  if (!match) return null
  const family = match[1].replace(/\s+/g, '')
  const number = match[2].replace(/\s+/g, '')
  const year = match[3] ? Number(match[3]) : null
  return {
    family,
    number,
    year,
    base: `${family} ${number}`,
    plain: `${family.replace(/\/T$/, '')} ${number}`,
  }
}

/**
 * Compare the platform rows for one baseline standard against the reviewed baseline.
 * Returns `{ status, changes }` where status is one of ok | changed | missing | invalid
 * and every change is a plain object suitable for rendering.
 */
export function evaluateStandard(item, rows) {
  const expected = parseStandardCode(`${item.code}-${item.year}`)
  if (!expected || expected.year == null) return { status: 'invalid', changes: [] }

  const parsed = (rows || [])
    .map((row) => ({ ...row, parsed: parseStandardCode(row.code) }))
    .filter((row) => row.parsed && row.parsed.plain === expected.plain)
  if (parsed.length === 0) return { status: 'missing', changes: [] }

  const changes = []
  const baseRow = parsed.find((row) => row.parsed.year === expected.year) || null
  const newer = parsed
    .filter((row) => row.parsed.year != null && row.parsed.year > expected.year && ACTIVE_STATES.has(row.state))
    .sort((a, b) => b.parsed.year - a.parsed.year)
  for (const row of newer) {
    changes.push({
      kind: 'newer-version',
      source: item.source,
      code: expected.base,
      baselineYear: expected.year,
      foundCode: row.code || `${expected.base}-${row.parsed.year}`,
      foundYear: row.parsed.year,
      name: row.name || '',
      state: row.state || '',
      effectiveDate: row.actDate || '',
      issueDate: row.issueDate || '',
      url: row.url || '',
    })
  }
  if (baseRow && !ACTIVE_STATES.has(baseRow.state)) {
    changes.push({
      kind: 'baseline-abolished',
      source: item.source,
      code: expected.base,
      baselineYear: expected.year,
      foundCode: baseRow.code || `${expected.base}-${expected.year}`,
      foundYear: expected.year,
      name: baseRow.name || '',
      state: baseRow.state || '',
      effectiveDate: baseRow.actDate || '',
      issueDate: baseRow.issueDate || '',
      url: baseRow.url || '',
    })
  }
  if (!baseRow && changes.length === 0) return { status: 'missing', changes: [] }
  return { status: changes.length > 0 ? 'changed' : 'ok', changes }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeHtml(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code =
        body[1].toLowerCase() === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body.toLowerCase()] ?? whole
  })
}

export function stripTags(text) {
  return String(text ?? '').replace(/<[^>]+>/g, ' ')
}

/**
 * Parse the MEM "法律法规标准" list pages (法律 / 行政法规 / 标准公告).
 * Entries look like:
 *   <a class="newttle" href="...">Title<span>2026-12-29 10:36</span></a>
 */
export function parseMemListPage(html) {
  const out = []
  const re =
    /<a\b[^>]*\bclass="newttle"[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<span>([^<]+)<\/span><\/a>|<a\b[^>]*\bhref="([^"]+)"[^>]*\bclass="newttle"[^>]*>([\s\S]*?)<span>([^<]+)<\/span><\/a>/g
  let match
  while ((match = re.exec(String(html ?? '')))) {
    const href = match[1] || match[4]
    const title = cleanText(decodeHtml(stripTags(match[2] || match[5])))
    const date = (match[3] || match[6]).trim().slice(0, 10)
    if (title && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.push({ title, date, href })
  }
  return out
}

/**
 * Parse the MEM ministry-orders (部令) table rows.
 * Each row carries an anchor "中华人民共和国应急管理部令（第24号）…" and a class="fbsj" date.
 */
export function parseMinistryOrdersPage(html) {
  const out = []
  for (const row of String(html ?? '')
    .split(/<tr\b/i)
    .slice(1)) {
    const anchor = row.match(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*令[（(]第(\d+)号[）)][^<]*)<\/a>/)
    if (!anchor) continue
    const date = row.match(/class="fbsj"[^>]*>([^<]+)</)
    if (!date) continue
    const day = date[1].trim().slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    out.push({
      order: Number(anchor[3]),
      title: cleanText(decodeHtml(anchor[2])),
      date: day,
      href: anchor[1],
    })
  }
  return out
}

const titleKey = (title) => cleanText(title).replace(/\s+/g, '')

/**
 * Diff a platform title/date list against the baseline snapshot.
 * Whitespace-only title differences are ignored; a newer date marks a revision and
 * baseline entries that disappear from the platform are reported separately so
 * repeals/renames are never silently treated as "no change".
 */
export function diffTitleList(baselineList, platformList) {
  const baseByTitle = new Map()
  for (const item of baselineList || []) {
    const key = titleKey(item.title)
    if (!key || baseByTitle.has(key)) continue
    baseByTitle.set(key, { title: item.title, date: item.date, href: item.href })
  }
  const added = []
  const updated = []
  const seen = new Set()
  for (const item of platformList || []) {
    const key = titleKey(item.title)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const previous = baseByTitle.get(key)
    if (previous === undefined) added.push(item)
    else if (item.date > previous.date) updated.push({ ...item, previousDate: previous.date })
  }
  const removed = []
  for (const [key, item] of baseByTitle) {
    if (seen.has(key)) continue
    // Skip undefined optional properties so deep equality stays stable.
    const entry = { title: item.title, date: item.date }
    if (item.href !== undefined) entry.href = item.href
    removed.push(entry)
  }
  return { added, updated, removed }
}

/** Normalize a notice diff (added + updated + removed) into the issue/report change list. */
export function buildNoticeChanges(diff) {
  return [
    ...(diff.added || []).map((item) => ({ ...item, kind: 'added' })),
    ...(diff.updated || []).map((item) => ({ ...item, kind: 'updated' })),
    ...(diff.removed || []).map((item) => ({ ...item, kind: 'removed' })),
  ]
}

/**
 * Sources whose results must be trustworthy before an open issue may be auto-closed.
 * Only sources with baseline entries (or page sources that are always fetched) count.
 */
export function getExpectedSources(baseline, only = null) {
  if (only != null && !ALLOWED_ONLY_VALUES.has(only)) {
    throw new Error(`Unsupported --only value: ${only} (expected standards, gb, hb or regs)`)
  }
  const hasGb = (baseline?.standards || []).some((item) => item.source === 'gb')
  const hasHb = (baseline?.standards || []).some((item) => item.source === 'hb')
  const standardSources = [...(hasGb ? ['gb'] : []), ...(hasHb ? ['hb'] : [])]
  if (only === 'gb') return standardSources.filter((source) => source === 'gb')
  if (only === 'hb') return standardSources.filter((source) => source === 'hb')
  if (only === 'standards') return standardSources
  if (only === 'regs') return [...REG_SOURCES]
  return [...standardSources, ...REG_SOURCES]
}

/** New ministry orders are anything above the highest reviewed order number. */
export function diffMinistryOrders(maxKnownOrder, platformOrders) {
  const max = Number(maxKnownOrder) || 0
  return (platformOrders || [])
    .filter((order) => Number(order.order) > max)
    .sort((a, b) => Number(a.order) - Number(b.order))
}

export function formatCstDate(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return ''
  return new Date(value + 8 * 3600_000).toISOString().slice(0, 10)
}

export function formatBeijingTime(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}（UTC+8）`
}

/**
 * National standard lookups are throttled hard by std.samr.gov.cn: bursts of
 * ~20+ requests per minute (or ~55 in 20 seconds) triggered a lasting 403
 * during development. The baseline therefore rotates through `batchCount`
 * weekly batches and spaces requests 5s apart (~12/min).
 */
export function computeGbBatch(date = new Date(), batchCount = 4) {
  const count = Math.max(1, Math.floor(batchCount))
  const week = Math.floor(date.getTime() / (7 * 24 * 3600_000))
  return ((week % count) + count) % count
}

export function hasFindings(data) {
  return (
    data.standardChanges.length > 0 ||
    data.lawChanges.added.length > 0 ||
    data.lawChanges.updated.length > 0 ||
    (data.lawChanges.removed?.length || 0) > 0 ||
    data.regChanges.added.length > 0 ||
    data.regChanges.updated.length > 0 ||
    (data.regChanges.removed?.length || 0) > 0 ||
    data.orderChanges.length > 0 ||
    data.noticeChanges.length > 0
  )
}

function renderStandardChanges(standardChanges) {
  const lines = []
  for (const change of standardChanges) {
    lines.push(`- **${change.code}**（基线 ${change.code}-${change.baselineYear}）`)
    if (change.kind === 'newer-version') {
      const details = []
      if (change.state) details.push(change.state)
      if (change.effectiveDate) details.push(`${change.effectiveDate} 施行`)
      if (change.issueDate) details.push(`${change.issueDate} 发布`)
      lines.push(
        `  - 平台出现更新的有效版本：**${change.foundCode}**${change.name ? ` ${change.name}` : ''}${details.length ? `（${details.join('，')}）` : ''}`,
      )
    } else {
      const details = [`基线版本在平台状态为 **${change.state || '未知'}**`]
      if (change.name) details.push(`标准名称：${change.name}`)
      if (change.effectiveDate) details.push(`实施日期：${change.effectiveDate}`)
      lines.push(`  - ${details.join('；')}`)
    }
  }
  return lines
}

function renderTitleDiff(label, diff) {
  const lines = []
  for (const item of diff.added) lines.push(`- 新增${label}：《${item.title}》（${item.date}）`)
  for (const item of diff.updated)
    lines.push(`- 修订${label}：《${item.title}》（${item.previousDate} → ${item.date}）`)
  for (const item of diff.removed || [])
    lines.push(`- 基线${label}未在平台找到（可能已废止或更名）：《${item.title}》（${item.date}）`)
  return lines
}

function renderNoticeChanges(items) {
  const lines = []
  for (const notice of items) {
    if (notice.kind === 'removed') {
      lines.push(`- 基线标准公告未在平台找到（可能已废止或更名）：《${notice.title}》（${notice.date}）`)
    } else if (notice.kind === 'updated') {
      lines.push(`- 修订标准公告：《${notice.title}》（${notice.previousDate} → ${notice.date}）`)
    } else {
      lines.push(`- 《${notice.title}》（${notice.date}）`)
    }
  }
  return lines
}

/** Sections shared by the Actions summary and the tracked issue body (no timestamps). */
export function renderChangeSections(data) {
  const blocks = []
  if (data.standardChanges.length > 0) {
    const items = [...renderStandardChanges(data.standardChanges)]
    blocks.push(`### 标准版本或状态变化（${data.standardChanges.length}）\n\n${items.join('\n')}`)
  }
  const lawLines = renderTitleDiff('法律', data.lawChanges)
  if (lawLines.length > 0) blocks.push(`### 法律（${lawLines.length}）\n\n${lawLines.join('\n')}`)
  const regLines = renderTitleDiff('行政法规', data.regChanges)
  if (regLines.length > 0) blocks.push(`### 行政法规（${regLines.length}）\n\n${regLines.join('\n')}`)
  if (data.orderChanges.length > 0) {
    const items = data.orderChanges.map(
      (order) => `- 应急管理部令第 ${order.order} 号：《${order.title}》（${order.date}）`,
    )
    blocks.push(`### 应急管理部令（${data.orderChanges.length}）\n\n${items.join('\n')}`)
  }
  if (data.noticeChanges.length > 0) {
    const items = renderNoticeChanges(data.noticeChanges)
    blocks.push(`### 应急管理部标准公告（${data.noticeChanges.length}）\n\n${items.join('\n')}`)
  }
  return blocks
}

export function renderIssueBody(data) {
  const blocks = renderChangeSections(data)
  if (blocks.length === 0) return ''
  if (data.failures?.length > 0) {
    blocks.push(
      `### 本次巡检未能完整查询（${data.failures.length}）\n\n${data.failures.map((failure) => `- [${failure.source}] ${failure.message}`).join('\n')}`,
    )
  }
  return [
    '## 法规与标准更新提醒',
    '',
    '巡检发现以下与基线（`scripts/legal-watch-baseline.json`）不一致的更新，请人工复核后决定是否修订讲义 / 题库与法规审查记录。',
    '',
    blocks.join('\n\n'),
    '',
    '---',
    '',
    `- 处理完成后同步更新 \`scripts/legal-watch-baseline.json\` 中对应条目（标准 \`year\`、法律 / 法规 \`date\`、\`ministryOrders.maxKnownOrder\`、\`standardAnnouncements\` 列表），下次巡检会自动更新或关闭本 Issue。`,
    `- 数据源：${SOURCE_LABELS.gb}（std.samr.gov.cn）、${SOURCE_LABELS.hb}（hbba.sacinfo.org.cn）、应急管理部（www.mem.gov.cn）。`,
  ].join('\n')
}

export function renderSummaryReport(data, issueResult) {
  const lines = ['# 法规与标准每周巡检', '']
  lines.push(`- 巡检时间：${data.generatedAtText}`)
  lines.push(`- 基线更新日期：${data.baselineUpdatedAt}`)
  const gbScope =
    data.counts.gbBatch == null
      ? `国家标准 ${data.counts.gb} 项（全量查询 ${data.counts.gbChecked} 项）`
      : `国家标准 ${data.counts.gb} 项（本周轮转第 ${data.counts.gbBatch + 1}/${data.counts.gbBatchCount} 批共 ${data.counts.gbScheduled} 项，已查询 ${data.counts.gbChecked} 项）`
  lines.push(
    `- 检查范围：${gbScope}、行业标准 ${data.counts.hb} 项（已查询 ${data.counts.hbChecked}）、人工关注 ${data.counts.manual} 项；法律 ${data.counts.laws} 项、行政法规 ${data.counts.regulations} 项、部令基准第 ${data.counts.maxOrder} 号、标准公告 ${data.counts.notices} 项`,
  )
  lines.push('')

  const findings = hasFindings(data)
  if (findings) {
    const total =
      data.standardChanges.length +
      data.lawChanges.added.length +
      data.lawChanges.updated.length +
      (data.lawChanges.removed?.length || 0) +
      data.regChanges.added.length +
      data.regChanges.updated.length +
      (data.regChanges.removed?.length || 0) +
      data.orderChanges.length +
      data.noticeChanges.length
    lines.push(`## 发现 ${total} 项需要关注的变化`, '')
    lines.push(renderChangeSections(data).join('\n\n'), '')
  } else {
    lines.push('## 结论', '', '本次巡检未发现与基线不一致的法规或标准更新。', '')
  }

  if (data.manual.length > 0) {
    lines.push(
      '## 需人工关注（平台未收录）',
      '',
      '<details>',
      `<summary>工程建设国家标准（GB 50xxx / 55xxx）、TSG、GBZ 等 ${data.manual.length} 项：由住房城乡建设部 / 市场监管总局 / 国家卫生健康委另行发布，请定期人工核对</summary>`,
      '',
      data.manual.map((item) => `- ${item.code}-${item.year}`).join('\n'),
      '',
      '</details>',
      '',
    )
  }

  if (data.notFound.length > 0) {
    lines.push('## 未检索到（平台无结果，需人工确认）', '')
    lines.push(data.notFound.map((item) => `- ${item.code}-${item.year}（${item.source}）`).join('\n'), '')
  }

  if (data.failures.length > 0) {
    lines.push('## 本次未能完整查询', '')
    lines.push(data.failures.map((failure) => `- [${failure.source}] ${failure.message}`).join('\n'), '')
  }

  lines.push('## Issue 同步', '')
  lines.push(describeIssueResult(issueResult), '')
  lines.push(
    '> 处理指南：人工复核变化后修订讲义 / 题库与 `docs/` 法规审查记录，并同步 `scripts/legal-watch-baseline.json` 对应条目，下次巡检会自动消除提示。',
  )
  return lines.join('\n')
}

export function describeIssueResult(result) {
  if (!result) return '- 未执行'
  switch (result.action) {
    case 'created':
      return `- 已创建 Issue #${result.number}`
    case 'updated':
      return `- 已更新 Issue #${result.number} 正文`
    case 'unchanged':
      return `- Issue #${result.number} 内容未变化，未重复通知`
    case 'reopened':
      return `- 再次发现与已关闭 Issue #${result.number} 相同的更新，已重新打开`
    case 'kept-open':
      return `- 本次巡检存在数据源或解析失败，保留 Issue #${result.number} 打开并追加失败说明`
    case 'suppressed':
      return `- 存在内容相同的已关闭 Issue #${result.number}，按已处理对待，不重复创建`
    case 'closed':
      return `- 未发现新变化，已关闭 Issue #${result.number}`
    case 'none':
      return '- 无变化且没有待处理的开放 Issue'
    case 'skipped':
      return `- 已跳过 Issue 同步（${result.detail || '未配置 GitHub 环境'}）`
    case 'error':
      return `- Issue 同步失败：${result.detail}`
    default:
      return `- ${result.action}`
  }
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

const budgetError = () => {
  const error = new Error('巡检总时长预算已用尽')
  error.budgetExhausted = true
  return error
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

async function readJson(response, label) {
  try {
    return await response.json()
  } catch (error) {
    throw new Error(`${label}响应解析失败：${error?.message || error}`, { cause: error })
  }
}

export async function request(
  url,
  {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = REQUEST_TIMEOUT_MS,
    retries = REQUEST_RETRIES,
    backoffMs = REQUEST_BACKOFF_MS,
    fetchImpl = fetch,
    deadline = null,
  } = {},
) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    let attemptTimeout = timeoutMs
    if (deadline != null) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw budgetError()
      attemptTimeout = Math.max(1, Math.min(timeoutMs, remaining))
    }
    try {
      const response = await fetchImpl(url, {
        method,
        headers: { 'User-Agent': USER_AGENT, ...headers },
        body,
        signal: AbortSignal.timeout(attemptTimeout),
      })
      if (response.status === 403 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}`)
        error.rateLimited = true
        throw error
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response
    } catch (error) {
      lastError = error
      if (error?.rateLimited || error?.budgetExhausted) break
      if (attempt < retries) {
        const wait = backoffMs * (attempt + 1)
        if (deadline != null) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw budgetError()
          if (remaining <= wait) throw budgetError()
        }
        if (wait > 0) await sleep(wait)
      }
    }
  }
  throw lastError
}

export async function queryGb(code, { fetchImpl = fetch, deadline = null } = {}) {
  const body = new URLSearchParams({
    searchText: cleanText(code),
    ics: '',
    state: '',
    ISSUE_DATE: '',
    sortOrder: '',
    pageSize: '20',
    pageNumber: '1',
  }).toString()
  const response = await request(URLS.gbQuery, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://std.samr.gov.cn',
      Referer: 'https://std.samr.gov.cn/gb/search/gbQueryPage',
    },
    body,
    fetchImpl,
    deadline,
  })
  const json = await readJson(response, '国标平台')
  if (!isPlainObject(json) || !Array.isArray(json.rows)) {
    throw new Error('国标平台响应结构异常：缺少 rows 数组（疑似接口结构变更）')
  }
  return json.rows.map((row, index) => {
    if (!isPlainObject(row)) throw new Error(`国标平台响应结构异常：第 ${index + 1} 条记录不是对象`)
    const codeValue = cleanSacinfo(row.C_STD_CODE)
    if (!codeValue) throw new Error(`国标平台响应结构异常：第 ${index + 1} 条记录缺少 C_STD_CODE`)
    return {
      code: codeValue,
      name: cleanText(row.C_C_NAME),
      state: cleanText(row.STATE),
      actDate: cleanText(row.ACT_DATE),
      issueDate: cleanText(row.ISSUE_DATE),
      url: row.id ? `https://std.samr.gov.cn/gb/search/gbDetailed?id=${encodeURIComponent(row.id)}` : '',
    }
  })
}

async function fetchHbRecords(key, { fetchImpl = fetch, deadline = null } = {}) {
  const body = new URLSearchParams({ current: '1', size: '20', key, status: '' }).toString()
  const response = await request(URLS.hbQuery, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://hbba.sacinfo.org.cn',
      Referer: 'https://hbba.sacinfo.org.cn/stdList',
    },
    body,
    fetchImpl,
    deadline,
  })
  const json = await readJson(response, '行业标准平台')
  if (!isPlainObject(json) || !Array.isArray(json.records)) {
    throw new Error('行业标准平台响应结构异常：缺少 records 数组（疑似接口结构变更）')
  }
  return json.records.map((row, index) => {
    if (!isPlainObject(row)) throw new Error(`行业标准平台响应结构异常：第 ${index + 1} 条记录不是对象`)
    const codeValue = cleanText(row.code)
    if (!codeValue) throw new Error(`行业标准平台响应结构异常：第 ${index + 1} 条记录缺少 code`)
    return {
      code: codeValue,
      name: cleanText(row.chName),
      state: cleanText(row.status),
      actDate: formatCstDate(row.actDate),
      issueDate: formatCstDate(row.issueDate),
      url: '',
    }
  })
}

/** The industry platform indexes AQ/T 8001 as "AQ 8001", so retry without /T on a miss. */
export async function queryHb(code, { fetchImpl = fetch, deadline = null } = {}) {
  const plain = cleanText(code).replace(/\/T\b/g, '')
  const records = await fetchHbRecords(plain, { fetchImpl, deadline })
  if (records.length > 0 || plain === cleanText(code)) return records
  return fetchHbRecords(cleanText(code), { fetchImpl, deadline })
}

async function fetchText(url, { fetchImpl = fetch, deadline = null } = {}) {
  const response = await request(url, { headers: { Accept: 'text/html' }, fetchImpl, deadline })
  return response.text()
}

async function collectStandards(items, query, { intervalMs, deadline, source, fetchImpl = fetch }) {
  const results = []
  const failures = []
  let queried = 0
  let limited = false
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (!limited && deadline != null && Date.now() >= deadline) {
      limited = true
      failures.push({
        source,
        message: `巡检总时长预算已用尽（已查询 ${queried}/${items.length} 项，其余未查询）`,
      })
    }
    if (limited) {
      results.push({ item, rows: null, skipped: true })
      continue
    }
    try {
      const rows = await query(item.code, { fetchImpl, deadline })
      results.push({ item, rows })
      queried++
    } catch (error) {
      const networkFailure = error?.name === 'TypeError' && /fetch failed/i.test(String(error?.message || ''))
      const timeoutFailure = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      const cause = error?.cause
      const causeText = cause ? `${cause.code || cause.name || ''}${cause.message ? `: ${cause.message}` : ''}` : ''
      if (error?.budgetExhausted) {
        limited = true
        failures.push({
          source,
          message: `巡检总时长预算已用尽（已查询 ${queried}/${items.length} 项，其余未查询）`,
        })
      } else if (error?.rateLimited || networkFailure || timeoutFailure) {
        limited = true
        failures.push({
          source,
          message: error?.rateLimited
            ? `平台访问受限（${error.message}），已查询 ${queried}/${items.length} 项，其余未查询`
            : timeoutFailure
              ? `平台响应超时（${error?.message || error}），已查询 ${queried}/${items.length} 项，其余未查询`
              : `平台连接失败（${error?.message || error}${causeText ? `，${causeText}` : ''}），已查询 ${queried}/${items.length} 项，其余未查询`,
        })
      } else {
        failures.push({ source, message: `${item.code}：${error?.message || error}` })
      }
      results.push({ item, rows: null, skipped: true })
      continue
    }
    if (index < items.length - 1 && intervalMs > 0) {
      if (deadline != null && Date.now() + intervalMs >= deadline) continue
      await sleep(intervalMs)
    }
  }
  if (items.length > 0 && queried > 0) {
    const sourceHasFailure = failures.some((failure) => failure.source === source)
    const answered = results.filter((result) => !result.skipped)
    if (
      !sourceHasFailure &&
      answered.length > 0 &&
      answered.every((result) => Array.isArray(result.rows) && result.rows.length === 0)
    ) {
      failures.push({
        source,
        message: `平台对已查询的 ${answered.length}/${items.length} 项均返回 0 条记录（基线非空，疑似接口异常或结构变更）`,
      })
    }
  }
  return { results, failures, queried }
}

// ---------------------------------------------------------------------------
// GitHub issue sync
// ---------------------------------------------------------------------------

async function githubRequest(fetchImpl, token, url, { method = 'GET', body } = {}) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'LearnLoop-LegalWatch/1.0',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`GitHub API ${response.status}: ${text.slice(0, 200)}`)
  }
  return response.status === 204 ? null : response.json()
}

const normalizeBody = (value) =>
  String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim()

async function ensureLabel(fetchImpl, token, base) {
  const response = await fetchImpl(`${base}/labels`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'LearnLoop-LegalWatch/1.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: ISSUE_LABEL, color: '5319e7', description: '每周法规与标准更新巡检' }),
    signal: AbortSignal.timeout(25000),
  })
  // 201 = created, 422 = already exists
  if (response.status === 201 || response.status === 422) return
  const text = await response.text().catch(() => '')
  throw new Error(`GitHub API ${response.status}: ${text.slice(0, 200)}`)
}

const issueUpdatedMs = (issue) => {
  const value = Date.parse(issue?.updated_at || issue?.created_at || '')
  return Number.isFinite(value) ? value : 0
}

const sortIssuesNewestFirst = (issues) =>
  [...issues].sort((a, b) => issueUpdatedMs(b) - issueUpdatedMs(a) || Number(b.number || 0) - Number(a.number || 0))

function renderFailureComment(timestampText, failures) {
  const lines = [`本次巡检（${timestampText}）存在数据源或解析失败，未自动关闭本 Issue，请人工确认。`, '']
  if (Array.isArray(failures) && failures.length > 0) {
    for (const failure of failures) lines.push(`- [${failure.source}] ${failure.message}`)
  } else {
    lines.push('- 巡检未能完整执行（未提供失败明细）。')
  }
  return lines.join('\n')
}

/**
 * Keep a single tracked issue in sync with the current findings.
 * - findings + open issue: update body only when it changed
 * - findings + no open issue: reopen an identical closed issue (so a regression is
 *   never suppressed forever), otherwise create a new issue
 * - no findings + open issue: close only when every expected source succeeded and
 *   no failure/parse anomaly was recorded (`allowClose`); otherwise comment the
 *   failure details and keep the issue open
 * - no findings + no open issue: nothing to do
 */
export async function syncIssue({
  repo,
  token,
  issueBody,
  hasChanges,
  timestampText,
  allowClose = true,
  failures = [],
  fetchImpl = fetch,
}) {
  if (!repo || !token) return { action: 'skipped', detail: 'missing GITHUB_TOKEN / GITHUB_REPOSITORY' }
  const base = `https://api.github.com/repos/${repo}`
  try {
    const issues = await githubRequest(
      fetchImpl,
      token,
      `${base}/issues?state=all&sort=updated&direction=desc&per_page=100&labels=${ISSUE_LABEL}`,
    )
    // Exact title match avoids hijacking unrelated issues; prefer the newest open issue,
    // then fall back to the newest closed one for duplicate/regression handling.
    const tracked = sortIssuesNewestFirst(
      (issues || []).filter((issue) => !issue.pull_request && issue.title === ISSUE_TITLE),
    )
    const openIssue = tracked.find((issue) => issue.state === 'open') || null
    const latest = openIssue || tracked[0] || null

    if (hasChanges) {
      if (latest && latest.state === 'open') {
        if (normalizeBody(latest.body) === normalizeBody(issueBody)) {
          return { action: 'unchanged', number: latest.number }
        }
        await githubRequest(fetchImpl, token, `${base}/issues/${latest.number}`, {
          method: 'PATCH',
          body: { body: issueBody },
        })
        return { action: 'updated', number: latest.number }
      }
      if (latest && latest.state === 'closed' && normalizeBody(latest.body) === normalizeBody(issueBody)) {
        await githubRequest(fetchImpl, token, `${base}/issues/${latest.number}/comments`, {
          method: 'POST',
          body: { body: `本次巡检（${timestampText}）再次发现与已关闭 Issue 相同的更新，已重新打开以便处理。` },
        })
        await githubRequest(fetchImpl, token, `${base}/issues/${latest.number}`, {
          method: 'PATCH',
          body: { state: 'open', body: issueBody },
        })
        return { action: 'reopened', number: latest.number }
      }
      await ensureLabel(fetchImpl, token, base)
      const created = await githubRequest(fetchImpl, token, `${base}/issues`, {
        method: 'POST',
        body: { title: ISSUE_TITLE, body: issueBody, labels: [ISSUE_LABEL] },
      })
      return { action: 'created', number: created.number }
    }

    if (openIssue) {
      if (allowClose && (!Array.isArray(failures) || failures.length === 0)) {
        await githubRequest(fetchImpl, token, `${base}/issues/${openIssue.number}/comments`, {
          method: 'POST',
          body: { body: `本次巡检（${timestampText}）未再发现与基线不一致的更新，自动关闭。` },
        })
        await githubRequest(fetchImpl, token, `${base}/issues/${openIssue.number}`, {
          method: 'PATCH',
          body: { state: 'closed', state_reason: 'completed' },
        })
        return { action: 'closed', number: openIssue.number }
      }
      await githubRequest(fetchImpl, token, `${base}/issues/${openIssue.number}/comments`, {
        method: 'POST',
        body: { body: renderFailureComment(timestampText, failures) },
      })
      return { action: 'kept-open', number: openIssue.number }
    }
    return { action: 'none' }
  } catch (error) {
    return { action: 'error', detail: error?.message || String(error) }
  }
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

function parseArgs(argv, env = process.env) {
  const args = { dryRun: false, only: null }
  for (const arg of argv) {
    if (arg === '--dry-run' || arg === '--no-issue') args.dryRun = true
    else if (arg.startsWith('--only=')) {
      const value = arg.slice('--only='.length)
      if (!ALLOWED_ONLY_VALUES.has(value)) {
        throw new Error(`Unsupported --only value: ${value} (expected standards, gb, hb or regs)`)
      }
      args.only = value
    }
  }
  if (env.LEGAL_WATCH_DRY_RUN === '1') args.dryRun = true
  return args
}

function envInt(name, fallback, env = process.env) {
  const value = Number(env[name])
  return env[name] !== '' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function validateParsedPage(source, html, parsed) {
  if (!Array.isArray(parsed)) throw new Error('页面解析结果不是数组')
  const text = String(html ?? '')
  if (source === 'ministryOrders') {
    const markers = (text.match(/令[（(]第\d+号/g) || []).length
    if (markers > 0 && parsed.length !== markers) {
      throw new Error(`部令页面匹配到 ${markers} 条令号，仅解析 ${parsed.length} 条（疑似字段缺失或结构变更）`)
    }
    return
  }
  const anchors = (text.match(/class=["'][^"']*\bnewttle\b/g) || []).length
  if (anchors > 0 && parsed.length !== anchors) {
    throw new Error(`页面匹配到 ${anchors} 个条目标记，仅解析 ${parsed.length} 条（疑似字段缺失或结构变更）`)
  }
}

export async function runWatch({
  baseline,
  now = new Date(),
  only = null,
  gbIntervalMs = 5000,
  hbIntervalMs = 400,
  gbBatch = computeGbBatch(now),
  gbBatchCount = 4,
  fullGb = false,
  timeBudgetMs = DEFAULT_RUN_BUDGET_MS,
  fetchImpl = fetch,
  log = console.log,
} = {}) {
  const requestedSources = getExpectedSources(baseline, only)
  const failures = []
  const standardResults = []
  let gbChecked = 0
  let hbChecked = 0
  const deadline = timeBudgetMs == null ? null : timeBudgetMs <= 0 ? 0 : Date.now() + timeBudgetMs

  const gbAll = baseline.standards.filter((item) => item.source === 'gb')
  const batchCount = Math.max(1, Math.floor(gbBatchCount))
  const batch = fullGb ? null : ((Math.floor(gbBatch) % batchCount) + batchCount) % batchCount
  const gbItems = batch == null ? gbAll : gbAll.filter((_, index) => index % batchCount === batch)
  const hbItems = baseline.standards.filter((item) => item.source === 'hb')
  const manual = baseline.standards.filter((item) => item.source === 'manual')
  // Sources with no scheduled items in this rotation slot cannot fail; exclude them so
  // a small/tiny baseline does not mask allSourcesFailed or block auto-close forever.
  const expectedSources = requestedSources.filter((source) => {
    if (source === 'gb') return gbItems.length > 0
    if (source === 'hb') return hbItems.length > 0
    return true
  })

  if (!only || only === 'standards' || only === 'gb') {
    const gb = await collectStandards(gbItems, queryGb, {
      intervalMs: gbIntervalMs,
      deadline,
      source: 'gb',
      fetchImpl,
    })
    standardResults.push(...gb.results)
    failures.push(...gb.failures)
    gbChecked = gb.queried
  }
  if (!only || only === 'standards' || only === 'hb') {
    const hb = await collectStandards(hbItems, queryHb, {
      intervalMs: hbIntervalMs,
      deadline,
      source: 'hb',
      fetchImpl,
    })
    standardResults.push(...hb.results)
    failures.push(...hb.failures)
    hbChecked = hb.queried
  }

  const fetchPage = async (key, url, parser, { minCount = 0, validate } = {}) => {
    try {
      const html = await fetchText(url, { fetchImpl, deadline })
      if (typeof html !== 'string') throw new Error('页面响应不是文本')
      const parsed = parser(html)
      validateParsedPage(key, html, parsed)
      if (minCount > 0 && parsed.length === 0) {
        throw new Error(`页面解析结果为空（基线期望至少 ${minCount} 项，疑似页面结构变更）`)
      }
      if (validate) validate(parsed, html)
      return parsed
    } catch (error) {
      failures.push({ source: key, message: error?.message || String(error) })
      return null
    }
  }

  let laws = null
  let adminRegulations = null
  let orders = null
  let notices = null
  if (!only || only === 'regs') {
    const maxKnownOrder = Number(baseline.ministryOrders?.maxKnownOrder) || 0
    ;[laws, adminRegulations, orders, notices] = await Promise.all([
      fetchPage('laws', URLS.memLaws, parseMemListPage, { minCount: baseline.laws?.length || 0 }),
      fetchPage('administrativeRegulations', URLS.memAdminRegulations, parseMemListPage, {
        minCount: baseline.administrativeRegulations?.length || 0,
      }),
      fetchPage('ministryOrders', URLS.memOrders, parseMinistryOrdersPage, {
        minCount: maxKnownOrder > 0 ? 1 : 0,
        validate: (parsed) => {
          if (maxKnownOrder <= 0 || parsed.length === 0) return
          const maxFound = Math.max(...parsed.map((order) => Number(order.order) || 0))
          if (maxFound < maxKnownOrder) {
            throw new Error(
              `部令页面最新仅解析到第 ${maxFound} 号，低于基线第 ${maxKnownOrder} 号（疑似分页或结构变更）`,
            )
          }
        },
      }),
      fetchPage('standardNotices', URLS.memStandardNotices, parseMemListPage, {
        minCount: baseline.standardAnnouncements?.length || 0,
      }),
    ])
  }

  const standardChanges = []
  const notFound = []
  for (const { item, rows } of standardResults) {
    if (!rows) continue
    const evaluation = evaluateStandard(item, rows)
    if (evaluation.status === 'changed') {
      standardChanges.push(...evaluation.changes)
    } else if (evaluation.status === 'invalid') {
      failures.push({ source: item.source, message: `${item.code}-${item.year} 基线标准号无法解析` })
      notFound.push({ code: item.code, year: item.year, source: item.source })
    } else if (evaluation.status === 'missing') {
      notFound.push({ code: item.code, year: item.year, source: item.source })
    }
  }

  const lawChanges = laws != null ? diffTitleList(baseline.laws, laws) : { added: [], updated: [], removed: [] }
  const regChanges =
    adminRegulations != null
      ? diffTitleList(baseline.administrativeRegulations, adminRegulations)
      : { added: [], updated: [], removed: [] }
  const orderChanges = orders != null ? diffMinistryOrders(baseline.ministryOrders?.maxKnownOrder, orders) : []
  const noticeChanges =
    notices != null ? buildNoticeChanges(diffTitleList(baseline.standardAnnouncements, notices)) : []

  const counts = {
    gb: gbAll.length,
    gbScheduled: gbItems.length,
    gbChecked,
    gbBatch: batch,
    gbBatchCount: batchCount,
    hb: hbItems.length,
    hbChecked,
    manual: manual.length,
    laws: baseline.laws?.length || 0,
    regulations: baseline.administrativeRegulations?.length || 0,
    maxOrder: baseline.ministryOrders?.maxKnownOrder || 0,
    notices: baseline.standardAnnouncements?.length || 0,
  }

  const data = {
    generatedAtText: formatBeijingTime(now),
    baselineUpdatedAt: baseline.updatedAt || '未知',
    counts,
    standardChanges,
    lawChanges,
    regChanges,
    orderChanges,
    noticeChanges,
    notFound,
    manual,
    failures,
  }

  // "All sources failed" and "may auto-close an existing issue" are deliberately distinct:
  // the issue close path requires every requested source to have been checked and succeeded
  // with zero failures.
  const failedSources = new Set(failures.map((failure) => failure.source))
  const allSourcesFailed = expectedSources.length > 0 && expectedSources.every((source) => failedSources.has(source))
  const gbCovered = !requestedSources.includes('gb') || gbChecked === gbItems.length
  const hbCovered = !requestedSources.includes('hb') || hbChecked === hbItems.length
  const regSourcesCovered = REG_SOURCES.every(
    (source) => !requestedSources.includes(source) || !failedSources.has(source),
  )
  const allSourcesSucceeded =
    failures.length === 0 &&
    requestedSources.length > 0 &&
    gbCovered &&
    hbCovered &&
    regSourcesCovered &&
    !failedSources.has('gb') &&
    !failedSources.has('hb')
  // Weekly GB rotation only inspects one batch, so a clean partial run cannot prove
  // that findings recorded in another batch are resolved. Auto-close requires a
  // full-scope sweep with every requested source checked and no unresolved lookups.
  const fullCoverage =
    only == null &&
    (gbAll.length === 0 || (batch == null && gbChecked === gbAll.length)) &&
    (hbItems.length === 0 || hbChecked === hbItems.length) &&
    REG_SOURCES.every((source) => !failedSources.has(source))
  const allowClose = allSourcesSucceeded && fullCoverage && notFound.length === 0

  if (log) log(JSON.stringify({ counts, findings: hasFindings(data), failures, expectedSources }, null, 2))
  return { data, allSourcesFailed, allSourcesSucceeded, allowClose, expectedSources }
}

export async function runWatchCli({
  argv = process.argv.slice(2),
  env = process.env,
  baseline,
  now = new Date(),
  fetchImpl = fetch,
  log = console.log,
} = {}) {
  const args = parseArgs(argv, env)
  const baselineData = baseline ?? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
  const batchEnv = env.LEGAL_WATCH_GB_BATCH
  const { data, allSourcesFailed, allowClose } = await runWatch({
    baseline: baselineData,
    now,
    only: args.only,
    gbIntervalMs: envInt('LEGAL_WATCH_GB_INTERVAL_MS', 5000, env),
    hbIntervalMs: envInt('LEGAL_WATCH_HB_INTERVAL_MS', 400, env),
    gbBatch:
      batchEnv !== undefined && batchEnv !== '' && Number.isFinite(Number(batchEnv)) ? Number(batchEnv) : undefined,
    fullGb: env.LEGAL_WATCH_FULL_STANDARDS === 'true',
    timeBudgetMs: envInt('LEGAL_WATCH_TIME_BUDGET_MS', DEFAULT_RUN_BUDGET_MS, env),
    fetchImpl,
    log,
  })

  const findings = hasFindings(data)
  const issueBody = findings ? renderIssueBody(data) : ''
  const timestampText = formatBeijingTime(now)
  const notFoundDetails = data.notFound.map((item) => ({
    source: item.source,
    message: `基线标准 ${item.code}-${item.year} 未在平台检索到，需人工确认`,
  }))
  const closeFailureDetails = [...data.failures, ...notFoundDetails]

  let issueResult
  if (args.dryRun) {
    issueResult = { action: 'skipped', detail: '--dry-run' }
  } else {
    issueResult = await syncIssue({
      repo: env.GITHUB_REPOSITORY,
      token: env.GITHUB_TOKEN,
      issueBody,
      hasChanges: findings,
      timestampText,
      allowClose,
      failures: closeFailureDetails,
      fetchImpl,
    })
  }

  const report = renderSummaryReport(data, issueResult)
  if (log) log('\n' + report + '\n')

  if (env.LEGAL_WATCH_REPORT) {
    fs.writeFileSync(path.resolve(ROOT, env.LEGAL_WATCH_REPORT), report + '\n', 'utf8')
  }
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, report + '\n', 'utf8')
  }
  for (const failure of data.failures) {
    if (log) log(`::warning title=legal-watch::[${failure.source}] ${failure.message}`)
  }
  const exitCode = allSourcesFailed || data.failures.length > 0 || issueResult.action === 'error' ? 1 : 0
  return { exitCode, data, issueResult, report, allSourcesFailed, allowClose }
}

async function main() {
  const result = await runWatchCli()
  if (result.issueResult.action === 'error') {
    console.error(`::error title=legal-watch::Issue 同步失败：${result.issueResult.detail}`)
  }
  if (result.allSourcesFailed) {
    console.error('::error title=legal-watch::所有法规数据源均不可用，本次巡检结果不可信')
  } else if (result.data.failures.length > 0) {
    console.error(`::error title=legal-watch::本次巡检有 ${result.data.failures.length} 项数据源/解析失败，结果不完整`)
  }
  process.exitCode = result.exitCode
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isDirectRun) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
