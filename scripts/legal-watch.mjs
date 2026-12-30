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
 * Whitespace-only title differences are ignored; a newer date marks a revision.
 */
export function diffTitleList(baselineList, platformList) {
  const baseByTitle = new Map((baselineList || []).map((item) => [titleKey(item.title), item.date]))
  const added = []
  const updated = []
  const seen = new Set()
  for (const item of platformList || []) {
    const key = titleKey(item.title)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const previous = baseByTitle.get(key)
    if (previous === undefined) added.push(item)
    else if (item.date > previous) updated.push({ ...item, previousDate: previous })
  }
  return { added, updated }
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
    data.regChanges.added.length > 0 ||
    data.regChanges.updated.length > 0 ||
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
    const items = data.noticeChanges.map((notice) => `- 《${notice.title}》（${notice.date}）`)
    blocks.push(`### 应急管理部标准公告（${data.noticeChanges.length}）\n\n${items.join('\n')}`)
  }
  return blocks
}

export function renderIssueBody(data) {
  const blocks = renderChangeSections(data)
  if (blocks.length === 0) return ''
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
      data.regChanges.added.length +
      data.regChanges.updated.length +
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

export async function request(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 25000, retries = 1, backoffMs = 2500, fetchImpl = fetch } = {},
) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method,
        headers: { 'User-Agent': USER_AGENT, ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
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
      if (error?.rateLimited) break
      if (attempt < retries) await sleep(backoffMs * (attempt + 1))
    }
  }
  throw lastError
}

export async function queryGb(code, { fetchImpl = fetch } = {}) {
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
  })
  const json = await response.json()
  return (json.rows || []).map((row) => ({
    code: cleanSacinfo(row.C_STD_CODE),
    name: cleanText(row.C_C_NAME),
    state: cleanText(row.STATE),
    actDate: cleanText(row.ACT_DATE),
    issueDate: cleanText(row.ISSUE_DATE),
    url: row.id ? `https://std.samr.gov.cn/gb/search/gbDetailed?id=${encodeURIComponent(row.id)}` : '',
  }))
}

async function fetchHbRecords(key, { fetchImpl = fetch } = {}) {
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
  })
  const json = await response.json()
  return (json.records || []).map((row) => ({
    code: cleanText(row.code),
    name: cleanText(row.chName),
    state: cleanText(row.status),
    actDate: formatCstDate(row.actDate),
    issueDate: formatCstDate(row.issueDate),
    url: '',
  }))
}

/** The industry platform indexes AQ/T 8001 as "AQ 8001", so retry without /T on a miss. */
export async function queryHb(code, { fetchImpl = fetch } = {}) {
  const plain = cleanText(code).replace(/\/T\b/g, '')
  const records = await fetchHbRecords(plain, { fetchImpl })
  if (records.length > 0 || plain === cleanText(code)) return records
  return fetchHbRecords(cleanText(code), { fetchImpl })
}

async function fetchText(url, { fetchImpl = fetch } = {}) {
  const response = await request(url, { headers: { Accept: 'text/html' }, fetchImpl })
  return response.text()
}

async function collectStandards(items, query, { intervalMs, source, fetchImpl = fetch }) {
  const results = []
  const failures = []
  let queried = 0
  let limited = false
  for (const item of items) {
    if (limited) {
      results.push({ item, rows: null, skipped: true })
      continue
    }
    try {
      const rows = await query(item.code, { fetchImpl })
      results.push({ item, rows })
      queried++
    } catch (error) {
      const networkFailure = error?.name === 'TypeError' && /fetch failed/i.test(String(error?.message || ''))
      const cause = error?.cause
      const causeText = cause ? `${cause.code || cause.name || ''}${cause.message ? `: ${cause.message}` : ''}` : ''
      if (error?.rateLimited || networkFailure) {
        limited = true
        failures.push({
          source,
          message: error?.rateLimited
            ? `平台访问受限（${error.message}），已查询 ${queried}/${items.length} 项，其余未查询`
            : `平台连接失败（${error?.message || error}${causeText ? `，${causeText}` : ''}），已查询 ${queried}/${items.length} 项，其余未查询`,
        })
      } else {
        failures.push({ source, message: `${item.code}：${error?.message || error}` })
      }
      results.push({ item, rows: null, skipped: true })
      continue
    }
    await sleep(intervalMs)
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

/**
 * Keep a single tracked issue in sync with the current findings.
 * - findings + open issue: update body only when it changed
 * - findings + no open issue: create a new issue unless the latest closed one has identical content
 * - no findings + open issue: comment and close it (the baseline caught up)
 */
export async function syncIssue({ repo, token, issueBody, hasChanges, timestampText, fetchImpl = fetch }) {
  if (!repo || !token) return { action: 'skipped', detail: 'missing GITHUB_TOKEN / GITHUB_REPOSITORY' }
  const base = `https://api.github.com/repos/${repo}`
  try {
    const issues = await githubRequest(
      fetchImpl,
      token,
      `${base}/issues?state=all&sort=updated&direction=desc&per_page=30&labels=${ISSUE_LABEL}`,
    )
    const tracked = (issues || []).filter(
      (issue) => !issue.pull_request && typeof issue.title === 'string' && issue.title.startsWith('[法规巡检]'),
    )
    const latest = tracked[0] || null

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
        return { action: 'suppressed', number: latest.number }
      }
      await ensureLabel(fetchImpl, token, base)
      const created = await githubRequest(fetchImpl, token, `${base}/issues`, {
        method: 'POST',
        body: { title: ISSUE_TITLE, body: issueBody, labels: [ISSUE_LABEL] },
      })
      return { action: 'created', number: created.number }
    }

    if (latest && latest.state === 'open') {
      await githubRequest(fetchImpl, token, `${base}/issues/${latest.number}/comments`, {
        method: 'POST',
        body: { body: `本次巡检（${timestampText}）未再发现与基线不一致的更新，自动关闭。` },
      })
      await githubRequest(fetchImpl, token, `${base}/issues/${latest.number}`, {
        method: 'PATCH',
        body: { state: 'closed', state_reason: 'completed' },
      })
      return { action: 'closed', number: latest.number }
    }
    return { action: 'none' }
  } catch (error) {
    return { action: 'error', detail: error?.message || String(error) }
  }
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { dryRun: false, only: null }
  for (const arg of argv) {
    if (arg === '--dry-run' || arg === '--no-issue') args.dryRun = true
    else if (arg.startsWith('--only=')) args.only = arg.slice('--only='.length)
  }
  if (process.env.LEGAL_WATCH_DRY_RUN === '1') args.dryRun = true
  return args
}

function envInt(name, fallback) {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value >= 0 ? value : fallback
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
  fetchImpl = fetch,
  log = console.log,
} = {}) {
  const failures = []
  const standardResults = []
  let gbChecked = 0
  let hbChecked = 0

  const gbAll = baseline.standards.filter((item) => item.source === 'gb')
  const batchCount = Math.max(1, Math.floor(gbBatchCount))
  const batch = fullGb ? null : ((Math.floor(gbBatch) % batchCount) + batchCount) % batchCount
  const gbItems = batch == null ? gbAll : gbAll.filter((_, index) => index % batchCount === batch)
  const hbItems = baseline.standards.filter((item) => item.source === 'hb')
  const manual = baseline.standards.filter((item) => item.source === 'manual')

  if (!only || only === 'standards' || only === 'gb') {
    const gb = await collectStandards(gbItems, queryGb, {
      intervalMs: gbIntervalMs,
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
      source: 'hb',
      fetchImpl,
    })
    standardResults.push(...hb.results)
    failures.push(...hb.failures)
    hbChecked = hb.queried
  }

  const fetchPage = async (key, url, parser) => {
    try {
      const html = await fetchText(url, { fetchImpl })
      return parser(html)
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
    ;[laws, adminRegulations, orders, notices] = await Promise.all([
      fetchPage('laws', URLS.memLaws, parseMemListPage),
      fetchPage('administrativeRegulations', URLS.memAdminRegulations, parseMemListPage),
      fetchPage('ministryOrders', URLS.memOrders, parseMinistryOrdersPage),
      fetchPage('standardNotices', URLS.memStandardNotices, parseMemListPage),
    ])
  }

  const standardChanges = []
  const notFound = []
  for (const { item, rows } of standardResults) {
    if (!rows) continue
    const evaluation = evaluateStandard(item, rows)
    if (evaluation.status === 'changed') standardChanges.push(...evaluation.changes)
    else if (evaluation.status === 'missing' || evaluation.status === 'invalid') {
      notFound.push({ code: item.code, year: item.year, source: item.source })
    }
  }

  const lawChanges = laws ? diffTitleList(baseline.laws, laws) : { added: [], updated: [] }
  const regChanges = adminRegulations
    ? diffTitleList(baseline.administrativeRegulations, adminRegulations)
    : { added: [], updated: [] }
  const orderChanges = orders ? diffMinistryOrders(baseline.ministryOrders?.maxKnownOrder, orders) : []
  const noticeChanges = notices ? diffTitleList(baseline.standardAnnouncements, notices).added : []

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

  // Every source that was supposed to run failed → the run cannot be trusted.
  const expectedSources =
    only === 'gb'
      ? ['gb']
      : only === 'hb'
        ? ['hb']
        : only === 'regs'
          ? ['laws', 'administrativeRegulations', 'ministryOrders', 'standardNotices']
          : ['gb', 'hb', 'laws', 'administrativeRegulations', 'ministryOrders', 'standardNotices']
  const failedSources = new Set(failures.map((failure) => failure.source))
  const allSourcesFailed = expectedSources.length > 0 && expectedSources.every((source) => failedSources.has(source))

  if (log) log(JSON.stringify({ counts, findings: hasFindings(data), failures }, null, 2))
  return { data, allSourcesFailed }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
  const dirEnv = Number(process.env.LEGAL_WATCH_GB_BATCH)
  const { data, allSourcesFailed } = await runWatch({
    baseline,
    only: args.only,
    gbIntervalMs: envInt('LEGAL_WATCH_GB_INTERVAL_MS', 5000),
    hbIntervalMs: envInt('LEGAL_WATCH_HB_INTERVAL_MS', 400),
    gbBatch: Number.isFinite(dirEnv) && process.env.LEGAL_WATCH_GB_BATCH !== '' ? dirEnv : undefined,
    fullGb: process.env.LEGAL_WATCH_FULL_STANDARDS === 'true',
  })

  const findings = hasFindings(data)
  const issueBody = findings ? renderIssueBody(data) : ''
  const timestampText = formatBeijingTime()

  let issueResult
  if (args.dryRun) {
    issueResult = { action: 'skipped', detail: '--dry-run' }
  } else {
    issueResult = await syncIssue({
      repo: process.env.GITHUB_REPOSITORY,
      token: process.env.GITHUB_TOKEN,
      issueBody,
      hasChanges: findings,
      timestampText,
    })
  }

  const report = renderSummaryReport(data, issueResult)
  console.log('\n' + report + '\n')

  if (process.env.LEGAL_WATCH_REPORT) {
    fs.writeFileSync(path.resolve(ROOT, process.env.LEGAL_WATCH_REPORT), report + '\n', 'utf8')
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n', 'utf8')
  }
  for (const failure of data.failures) {
    console.log(`::warning title=legal-watch::[${failure.source}] ${failure.message}`)
  }
  if (issueResult.action === 'error') {
    console.error(`::error title=legal-watch::Issue 同步失败：${issueResult.detail}`)
    process.exitCode = 1
  }
  if (allSourcesFailed) {
    console.error('::error title=legal-watch::所有法规数据源均不可用，本次巡检结果不可信')
    process.exitCode = 1
  }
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
