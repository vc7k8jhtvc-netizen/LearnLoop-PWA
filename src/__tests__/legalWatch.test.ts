import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IssueSyncResult, StandardChange, WatchBaseline, WatchData } from '../../scripts/legal-watch.mjs'
import {
  URLS,
  buildNoticeChanges,
  cleanSacinfo,
  computeGbBatch,
  decodeHtml,
  diffMinistryOrders,
  diffTitleList,
  evaluateStandard,
  formatBeijingTime,
  formatCstDate,
  getExpectedSources,
  hasFindings,
  parseMemListPage,
  parseMinistryOrdersPage,
  parseStandardCode,
  queryGb,
  queryHb,
  renderIssueBody,
  renderSummaryReport,
  request,
  runWatch,
  runWatchCli,
  syncIssue,
} from '../../scripts/legal-watch.mjs'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replace(/\r\n/g, '\n')

const emptyData = (patch: Partial<WatchData> = {}): WatchData => ({
  generatedAtText: '2026-12-30 21:05（UTC+8）',
  baselineUpdatedAt: '2026-12-30',
  counts: {
    gb: 1,
    gbScheduled: 1,
    gbChecked: 1,
    gbBatch: null,
    gbBatchCount: 4,
    hb: 0,
    hbChecked: 0,
    manual: 0,
    laws: 0,
    regulations: 0,
    maxOrder: 24,
    notices: 0,
  },
  standardChanges: [],
  lawChanges: { added: [], updated: [], removed: [] },
  regChanges: { added: [], updated: [], removed: [] },
  orderChanges: [],
  noticeChanges: [],
  notFound: [],
  manual: [],
  failures: [],
  ...patch,
})

const newerVersionChange: StandardChange = {
  kind: 'newer-version',
  source: 'gb',
  code: 'GB 39800.1',
  baselineYear: 2020,
  foundCode: 'GB 39800.1-2026',
  foundYear: 2026,
  name: '个体防护装备配备规范 第1部分：总则',
  state: '即将实施',
  effectiveDate: '2028-01-01',
  issueDate: '2026-12-01',
  url: '',
}

describe('legal watch pure helpers', () => {
  it('parses standard codes across national, industry and special-equipment spellings', () => {
    expect(parseStandardCode('GB/T 3836.1-2021')).toEqual({
      family: 'GB/T',
      number: '3836.1',
      year: 2021,
      base: 'GB/T 3836.1',
      plain: 'GB 3836.1',
    })
    expect(parseStandardCode('XF/T 3019—2023')).toMatchObject({
      family: 'XF/T',
      number: '3019',
      year: 2023,
      plain: 'XF 3019',
    })
    expect(parseStandardCode('AQ 8001-2007')).toMatchObject({
      family: 'AQ',
      number: '8001',
      year: 2007,
      plain: 'AQ 8001',
    })
    expect(parseStandardCode('TSG Z6001-2019')).toMatchObject({ family: 'TSG', number: 'Z6001', year: 2019 })
    expect(parseStandardCode('GB 4351')).toMatchObject({ family: 'GB', number: '4351', year: null, base: 'GB 4351' })
    expect(parseStandardCode('')).toBeNull()
    expect(parseStandardCode('不是标准号')).toBeNull()
  })

  it('strips sacinfo tags from platform codes', () => {
    expect(cleanSacinfo('<sacinfo>GB</sacinfo> <sacinfo>4351</sacinfo>-2023')).toBe('GB 4351-2023')
  })

  it('evaluates ok, newer version, abolished and missing baselines', () => {
    const base = { source: 'gb', code: 'GB 4351', year: 2023 }
    expect(evaluateStandard(base, [{ code: 'GB 4351-2023', state: '现行' }]).status).toBe('ok')
    expect(evaluateStandard(base, [{ code: 'GB 4351-2023', state: '即将实施' }]).status).toBe('ok')
    expect(evaluateStandard(base, []).status).toBe('missing')
    expect(evaluateStandard(base, [{ code: 'GB/T 9999-2023', state: '现行' }]).status).toBe('missing')

    const newer = evaluateStandard({ source: 'gb', code: 'GB 39800.1', year: 2020 }, [
      { code: 'GB 39800.1-2020', state: '现行' },
      { code: 'GB 39800.1-2026', state: '即将实施', actDate: '2028-01-01', name: '个体防护装备配备规范 第1部分：总则' },
      { code: 'GB 39800.1-2010', state: '废止' },
    ])
    expect(newer.status).toBe('changed')
    expect(newer.changes).toHaveLength(1)
    expect(newer.changes[0]).toMatchObject({
      kind: 'newer-version',
      code: 'GB 39800.1',
      baselineYear: 2020,
      foundCode: 'GB 39800.1-2026',
      state: '即将实施',
      effectiveDate: '2028-01-01',
    })

    const abolished = evaluateStandard({ source: 'gb', code: 'GB 15499', year: 2020 }, [
      { code: 'GB 15499-2020', state: '废止' },
    ])
    expect(abolished.status).toBe('changed')
    expect(abolished.changes[0]).toMatchObject({ kind: 'baseline-abolished', state: '废止' })
  })

  it('folds the /T suffix so platform spellings such as AQ 8001 match AQ/T 8001', () => {
    const result = evaluateStandard({ source: 'hb', code: 'AQ/T 8001', year: 2007 }, [
      { code: 'AQ 8001-2007', state: '现行' },
    ])
    expect(result.status).toBe('ok')
  })

  it('decodes HTML entities', () => {
    expect(decodeHtml('A &amp; B&nbsp;&#40;1&#x29;')).toBe('A & B (1)')
  })
})

describe('legal watch HTML parsers', () => {
  it('parses MEM legal list pages regardless of attribute order', () => {
    const html = `
      <a class="newttle" href="https://flk.npc.gov.cn/detail?id=1">中华人民共和国消防法<span>2024-07-15 16:26</span></a>
      <a href="./202612/t20261215_742816.shtml" class="newttle">生产安全事故隐患排查治理条例<span>2026-12-15 17:23</span></a>
      <a class="newttle" href="x">日期异常<span>not-a-date</span></a>
      <a class="footer" href="y">导航<span>2024-07-15</span></a>`
    expect(parseMemListPage(html)).toEqual([
      { title: '中华人民共和国消防法', date: '2024-07-15', href: 'https://flk.npc.gov.cn/detail?id=1' },
      { title: '生产安全事故隐患排查治理条例', date: '2026-12-15', href: './202612/t20261215_742816.shtml' },
    ])
  })

  it('parses MEM ministry-order rows with order numbers and dates', () => {
    const html = `
      <tr><td><a href="../../202612/t20261224_743799.shtml" target="_blank">中华人民共和国应急管理部令（第24号）尾矿库安全监督管理规定</a></div></td><td><div class="fbsj" style="width:120px;">2026-12-24</div></td></tr>
      <tr><td><a href="../../202701/t20270105_1.shtml" target="_blank">中华人民共和国应急管理部令(第25号) 某规定</a></div></td><td><div class="fbsj">2027-01-05</div></td></tr>`
    expect(parseMinistryOrdersPage(html)).toEqual([
      {
        order: 24,
        title: '中华人民共和国应急管理部令（第24号）尾矿库安全监督管理规定',
        date: '2026-12-24',
        href: '../../202612/t20261224_743799.shtml',
      },
      {
        order: 25,
        title: '中华人民共和国应急管理部令(第25号) 某规定',
        date: '2027-01-05',
        href: '../../202701/t20270105_1.shtml',
      },
    ])
  })

  it('diffs title lists with whitespace-insensitive titles and date revisions', () => {
    const baseline = [{ title: '中华人民共和国消防法', date: '2024-07-15' }]
    const platform = [
      { title: '中华人民共和国消防法', date: '2026-01-01' },
      { title: '中华人民共和国消防法', date: '2026-01-01' },
      { title: '某 新条例', date: '2027-01-01' },
    ]
    const diff = diffTitleList(baseline, platform)
    expect(diff.updated).toEqual([{ title: '中华人民共和国消防法', date: '2026-01-01', previousDate: '2024-07-15' }])
    expect(diff.added).toEqual([{ title: '某 新条例', date: '2027-01-01' }])
    expect(diff.removed).toEqual([])
    expect(
      diffTitleList([{ title: '某 新条例', date: '2027-01-01' }], [{ title: '某新条例', date: '2027-01-01' }]),
    ).toEqual({
      added: [],
      updated: [],
      removed: [],
    })
    expect(
      diffTitleList(
        [
          { title: '已废止条例', date: '2024-07-15' },
          { title: '现行条例', date: '2024-07-15' },
        ],
        [{ title: '现行条例', date: '2024-07-15' }],
      ).removed,
    ).toEqual([{ title: '已废止条例', date: '2024-07-15' }])
  })

  it('builds notice changes for added, updated and baseline-missing announcements', () => {
    const diff = diffTitleList(
      [
        { title: '公告A', date: '2025-01-01' },
        { title: '公告B', date: '2025-02-01' },
        { title: '公告C', date: '2025-03-01' },
      ],
      [
        { title: '公告A', date: '2025-01-01' },
        { title: '公告B', date: '2025-06-01' },
        { title: '公告D', date: '2025-07-01' },
      ],
    )
    expect(buildNoticeChanges(diff)).toEqual([
      { title: '公告D', date: '2025-07-01', kind: 'added' },
      { title: '公告B', date: '2025-06-01', previousDate: '2025-02-01', kind: 'updated' },
      { title: '公告C', date: '2025-03-01', kind: 'removed' },
    ])
  })

  it('flags ministry orders above the reviewed maximum', () => {
    const orders = [
      { order: 26, title: '令26', date: '2027-02-01' },
      { order: 24, title: '令24', date: '2026-12-24' },
      { order: 25, title: '令25', date: '2027-01-05' },
    ]
    expect(diffMinistryOrders(24, orders).map((order) => order.order)).toEqual([25, 26])
    expect(diffMinistryOrders(26, orders)).toEqual([])
  })

  it('formats timestamps in UTC+8', () => {
    expect(formatCstDate(1454256000000)).toBe('2016-02-01')
    expect(formatCstDate(0)).toBe('')
    expect(formatBeijingTime(new Date('2026-12-30T13:05:00Z'))).toBe('2026-12-30 21:05（UTC+8）')
  })
})

describe('legal watch report rendering', () => {
  it('renders an issue body without run timestamps and keeps it stable across runs', () => {
    const data = emptyData({ standardChanges: [newerVersionChange] })
    const body = renderIssueBody(data)
    expect(hasFindings(data)).toBe(true)
    expect(body).toContain('GB 39800.1')
    expect(body).toContain('GB 39800.1-2026')
    expect(body).toContain('2028-01-01 施行')
    expect(body).toContain('scripts/legal-watch-baseline.json')
    expect(body).not.toContain('2026-12-30 21:05')
    expect(renderIssueBody(emptyData())).toBe('')
    expect(hasFindings(emptyData())).toBe(false)
  })

  it('lists laws, regulations, orders and notices in the shared change sections', () => {
    const data = emptyData({
      lawChanges: { added: [{ title: '某 新法', date: '2027-01-01' }], updated: [], removed: [] },
      regChanges: {
        added: [],
        updated: [{ title: '某条例', date: '2027-01-02', previousDate: '2024-07-15' }],
        removed: [],
      },
      orderChanges: [{ order: 25, title: '中华人民共和国应急管理部令（第25号）某规定', date: '2027-01-05' }],
      noticeChanges: [{ title: '中华人民共和国应急管理部公告（2027年第1号）：批准2项行业标准', date: '2027-01-04' }],
    })
    const body = renderIssueBody(data)
    expect(body).toContain('新增法律：《某 新法》（2027-01-01）')
    expect(body).toContain('修订行政法规：《某条例》（2024-07-15 → 2027-01-02）')
    expect(body).toContain('应急管理部令第 25 号')
    expect(body).toContain('批准2项行业标准')
  })

  it('reports manual items, missing lookups, source failures and issue sync in the summary', () => {
    const data = emptyData({
      manual: [{ source: 'manual', code: 'GB 50016', year: 2014 }],
      notFound: [{ code: 'JGJ/T 46', year: 2024, source: 'hb' }],
      failures: [{ source: 'gb', message: '平台访问受限（HTTP 403）' }],
    })
    const summary = renderSummaryReport(data, { action: 'none' })
    expect(summary).toContain('未发现与基线不一致')
    expect(summary).toContain('GB 50016-2014')
    expect(summary).toContain('JGJ/T 46-2024')
    expect(summary).toContain('平台访问受限')
    expect(summary).toContain('无变化且没有待处理的开放 Issue')
  })
})

describe('legal watch issue sync', () => {
  type Call = { url: string; method: string; body?: Record<string, unknown> }
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })

  function makeFetch(issues: unknown[], handler?: (call: Call) => Response | null) {
    const calls: Call[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method || 'GET'
      const call: Call = {
        url,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      }
      calls.push(call)
      if (method === 'GET' && url.includes('/issues?')) return json(issues)
      return handler?.(call) ?? json({})
    }) as typeof fetch
    return { calls, fetchImpl }
  }

  const opts = {
    repo: 'o/r',
    token: 't',
    issueBody: 'new body',
    hasChanges: true,
    timestampText: '2026-12-30 21:05（UTC+8）',
  }

  it('creates an issue when findings exist and none is tracked', async () => {
    const { calls, fetchImpl } = makeFetch([], (call) => {
      if (call.method === 'POST' && call.url.endsWith('/labels')) return json({}, 422)
      if (call.method === 'POST' && call.url.endsWith('/issues')) return json({ number: 7 }, 201)
      return null
    })
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'created', number: 7 })
    const create = calls.find((call) => call.method === 'POST' && call.url.endsWith('/issues'))
    expect(create?.body).toMatchObject({ title: '[法规巡检] 法规与标准更新提醒', labels: ['legal-watch'] })
  })

  it('does not re-notify when the open issue already carries the same body', async () => {
    const { calls, fetchImpl } = makeFetch([
      { number: 3, state: 'open', title: '[法规巡检] 法规与标准更新提醒', body: 'new body\n' },
    ])
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'unchanged', number: 3 })
    expect(calls.filter((call) => call.method !== 'GET')).toHaveLength(0)
  })

  it('updates the open issue body when findings change', async () => {
    const { calls, fetchImpl } = makeFetch([
      { number: 3, state: 'open', title: '[法规巡检] 法规与标准更新提醒', body: 'old body' },
    ])
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'updated', number: 3 })
    const patch = calls.find((call) => call.method === 'PATCH')
    expect(patch?.url).toContain('/issues/3')
    expect(patch?.body).toEqual({ body: 'new body' })
  })

  it('reopens an identical closed issue instead of suppressing the recurrence forever', async () => {
    const { calls, fetchImpl } = makeFetch([
      { number: 9, state: 'closed', title: '[法规巡检] x', body: 'new body', pull_request: { url: 'p' } },
      { number: 4, state: 'closed', title: '[法规巡检] 法规与标准更新提醒', body: 'new body' },
    ])
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'reopened', number: 4 })
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/issues/4/comments'))).toBe(true)
    const patch = calls.find((call) => call.method === 'PATCH')
    expect(patch?.url).toContain('/issues/4')
    expect(patch?.body).toMatchObject({ state: 'open' })
  })

  it('creates a fresh issue when the closed issue carries different findings', async () => {
    const { calls, fetchImpl } = makeFetch(
      [{ number: 4, state: 'closed', title: '[法规巡检] 法规与标准更新提醒', body: 'older body' }],
      (call) => {
        if (call.method === 'POST' && call.url.endsWith('/labels')) return json({}, 422)
        if (call.method === 'POST' && call.url.endsWith('/issues')) return json({ number: 8 }, 201)
        return null
      },
    )
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'created', number: 8 })
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false)
  })

  it('prefers an existing open issue and only matches the exact tracked title', async () => {
    const { calls, fetchImpl } = makeFetch([
      {
        number: 2,
        state: 'open',
        title: '[法规巡检] 法规与标准更新提醒',
        body: 'stale body',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        number: 6,
        state: 'closed',
        title: '[法规巡检] 法规与标准更新提醒',
        body: 'new body',
        updated_at: '2026-12-30T00:00:00Z',
      },
      {
        number: 7,
        state: 'open',
        title: '[法规巡检] 法规与标准更新提醒（旧）',
        body: 'new body',
        updated_at: '2026-12-31T00:00:00Z',
      },
    ])
    await expect(syncIssue({ ...opts, fetchImpl })).resolves.toEqual({ action: 'updated', number: 2 })
    const patch = calls.find((call) => call.method === 'PATCH')
    expect(patch?.url).toContain('/issues/2')
  })

  it('closes an open issue with a comment once the baseline catches up', async () => {
    const { calls, fetchImpl } = makeFetch([
      { number: 5, state: 'open', title: '[法规巡检] 法规与标准更新提醒', body: 'old body' },
    ])
    await expect(syncIssue({ ...opts, hasChanges: false, fetchImpl })).resolves.toEqual({ action: 'closed', number: 5 })
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/issues/5/comments'))).toBe(true)
    const patch = calls.find((call) => call.method === 'PATCH')
    expect(patch?.body).toMatchObject({ state: 'closed' })
  })

  it('keeps the open issue and appends failure details when a source or parser fails', async () => {
    const failures = [
      { source: 'gb', message: '国标平台响应结构异常：缺少 rows 数组' },
      { source: 'laws', message: '页面解析结果为空' },
    ]
    const { calls, fetchImpl } = makeFetch([
      { number: 5, state: 'open', title: '[法规巡检] 法规与标准更新提醒', body: 'old body' },
    ])
    await expect(syncIssue({ ...opts, hasChanges: false, allowClose: false, failures, fetchImpl })).resolves.toEqual({
      action: 'kept-open',
      number: 5,
    })
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false)
    const comment = calls.find((call) => call.method === 'POST' && call.url.endsWith('/issues/5/comments'))
    expect(comment?.body?.body).toContain('国标平台响应结构异常')
    expect(comment?.body?.body).toContain('页面解析结果为空')
  })

  it('never auto-closes when failure details are present even if allowClose was left at its default', async () => {
    const { calls, fetchImpl } = makeFetch([
      { number: 5, state: 'open', title: '[法规巡检] 法规与标准更新提醒', body: 'old body' },
    ])
    await expect(
      syncIssue({
        ...opts,
        hasChanges: false,
        failures: [{ source: 'hb', message: '平台访问受限（HTTP 403）' }],
        fetchImpl,
      }),
    ).resolves.toEqual({ action: 'kept-open', number: 5 })
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false)
  })

  it('skips gracefully without GitHub credentials and when nothing changed', async () => {
    await expect(syncIssue({ ...opts, repo: undefined, token: undefined })).resolves.toMatchObject({
      action: 'skipped',
    })
    const { fetchImpl } = makeFetch([])
    await expect(syncIssue({ ...opts, hasChanges: false, fetchImpl })).resolves.toEqual({ action: 'none' })
  })
})

describe('legal watch end-to-end run with stubbed sources', () => {
  const baseline: WatchBaseline = {
    schemaVersion: 1,
    updatedAt: '2026-12-30',
    standards: [
      { source: 'gb', code: 'GB 39800.1', year: 2020 },
      { source: 'hb', code: 'XF 95', year: 2015 },
      { source: 'manual', code: 'GB 50016', year: 2014 },
    ],
    laws: [{ title: '中华人民共和国消防法', date: '2024-07-15' }],
    administrativeRegulations: [{ title: '生产安全事故隐患排查治理条例', date: '2026-12-15' }],
    ministryOrders: { maxKnownOrder: 24 },
    standardAnnouncements: [
      { title: '中华人民共和国应急管理部公告（2026年第12号）：批准5项行业标准', date: '2026-12-29' },
    ],
  }

  const jsonResponse = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 })

  function stubFetch() {
    return (async (input: string | URL | Request) => {
      const url = String(input)
      if (url === URLS.gbQuery) {
        return jsonResponse({
          rows: [
            { C_STD_CODE: '<sacinfo>GB</sacinfo> <sacinfo>39800.1</sacinfo>-2020', C_C_NAME: '旧版', STATE: '现行' },
            { C_STD_CODE: 'GB 39800.1-2026', C_C_NAME: '新版', STATE: '即将实施', ACT_DATE: '2028-01-01' },
          ],
        })
      }
      if (url === URLS.hbQuery) {
        return jsonResponse({
          records: [{ code: 'XF 95-2015', chName: '灭火器维修', status: '现行', actDate: 1454256000000 }],
        })
      }
      if (url === URLS.memLaws) {
        return new Response(
          '<a class="newttle" href="x">某 新法<span>2027-01-01 10:00</span></a><a class="newttle" href="y">中华人民共和国消防法<span>2024-07-15 16:26</span></a>',
        )
      }
      if (url === URLS.memAdminRegulations) {
        return new Response('<a class="newttle" href="x">生产安全事故隐患排查治理条例<span>2026-12-15 17:23</span></a>')
      }
      if (url === URLS.memOrders) {
        return new Response(
          '<tr><td><a href="z">中华人民共和国应急管理部令（第25号）新规定</a></td><td><div class="fbsj">2027-01-05</div></td></tr>',
        )
      }
      if (url === URLS.memStandardNotices) {
        return new Response(
          '<a class="newttle" href="x">中华人民共和国应急管理部公告（2026年第12号）：批准5项行业标准<span>2026-12-29 10:36</span></a><a class="newttle" href="y">中华人民共和国应急管理部公告（2027年第1号）：批准2项行业标准<span>2027-01-04 09:00</span></a>',
        )
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch
  }

  it('collects standard, law, order and notice changes', async () => {
    const { data, allSourcesFailed } = await runWatch({
      baseline,
      now: new Date('2026-12-30T13:00:00Z'),
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fullGb: true,
      fetchImpl: stubFetch(),
      log: null,
    })
    expect(allSourcesFailed).toBe(false)
    expect(data.counts).toMatchObject({
      gb: 1,
      gbScheduled: 1,
      gbChecked: 1,
      gbBatch: null,
      hb: 1,
      hbChecked: 1,
      manual: 1,
    })
    expect(data.standardChanges).toHaveLength(1)
    expect(data.standardChanges[0]).toMatchObject({
      code: 'GB 39800.1',
      kind: 'newer-version',
      foundCode: 'GB 39800.1-2026',
    })
    expect(data.lawChanges.added.map((item) => item.title)).toEqual(['某 新法'])
    expect(data.regChanges.added).toEqual([])
    expect(data.orderChanges.map((order) => order.order)).toEqual([25])
    expect(data.noticeChanges.map((item) => item.title)).toEqual([
      '中华人民共和国应急管理部公告（2027年第1号）：批准2项行业标准',
    ])
    expect(data.manual).toEqual([{ source: 'manual', code: 'GB 50016', year: 2014 }])
    expect(data.failures).toEqual([])
  })

  it('marks the run untrustworthy when every source fails', async () => {
    const failingFetch = (async () => new Response('访问受限', { status: 403 })) as typeof fetch
    const { data, allSourcesFailed, allowClose } = await runWatch({
      baseline,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fullGb: true,
      fetchImpl: failingFetch,
      log: null,
    })
    expect(allSourcesFailed).toBe(true)
    expect(allowClose).toBe(false)
    expect(data.failures.some((failure) => failure.source === 'gb' && failure.message.includes('403'))).toBe(true)
    expect(data.standardChanges).toEqual([])
  })

  it('rotates national standard lookups across four weekly batches to stay under platform rate limits', async () => {
    const codes = ['GB 10001', 'GB 10002', 'GB 10003', 'GB 10004', 'GB 10005']
    const rotationBaseline: WatchBaseline = {
      ...baseline,
      standards: codes.map((code) => ({ source: 'gb' as const, code, year: 2020 })),
      laws: [{ title: '中华人民共和国消防法', date: '2024-07-15' }],
      administrativeRegulations: [],
      standardAnnouncements: [],
    }
    const searched: string[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === URLS.gbQuery) {
        searched.push(new URLSearchParams(String(init?.body)).get('searchText') || '')
        return jsonResponse({ rows: [] })
      }
      if (url === URLS.hbQuery) return jsonResponse({ records: [] })
      return new Response(
        url === URLS.memLaws ? '<a class="newttle" href="x">中华人民共和国消防法<span>2024-07-15</span></a>' : '',
      )
    }) as typeof fetch

    const { data } = await runWatch({
      baseline: rotationBaseline,
      gbBatch: 0,
      gbBatchCount: 4,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl,
      log: null,
    })
    expect(searched).toEqual(['GB 10001', 'GB 10005'])
    expect(data.counts).toMatchObject({ gb: 5, gbScheduled: 2, gbChecked: 2, gbBatch: 0, gbBatchCount: 4 })
    expect(data.standardChanges).toEqual([])
  })

  it('computes a stable weekly rotation slot', () => {
    const day = new Date('2026-12-30T02:00:00Z')
    const slot = computeGbBatch(day, 4)
    expect(slot).toBeGreaterThanOrEqual(0)
    expect(slot).toBeLessThan(4)
    expect(computeGbBatch(new Date(day.getTime() + 28 * 24 * 3600_000), 4)).toBe(slot)
    expect(computeGbBatch(new Date(day.getTime() + 7 * 24 * 3600_000), 4)).toBe((slot + 1) % 4)
  })
})

describe('legal watch failure, parser and budget hardening', () => {
  const fixtureBaseline: WatchBaseline = {
    schemaVersion: 1,
    updatedAt: '2026-12-30',
    standards: [
      { source: 'gb', code: 'GB 39800.1', year: 2020 },
      { source: 'hb', code: 'XF 95', year: 2015 },
      { source: 'manual', code: 'GB 50016', year: 2014 },
    ],
    laws: [{ title: '中华人民共和国消防法', date: '2024-07-15' }],
    administrativeRegulations: [{ title: '生产安全事故隐患排查治理条例', date: '2026-12-15' }],
    ministryOrders: { maxKnownOrder: 24 },
    standardAnnouncements: [
      { title: '中华人民共和国应急管理部公告（2026年第12号）：批准5项行业标准', date: '2026-12-29' },
    ],
  }

  const jsonResponse = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })

  const parseJsonBody = (body: unknown): Record<string, unknown> | undefined => {
    if (typeof body !== 'string') return undefined
    try {
      return JSON.parse(body) as Record<string, unknown>
    } catch {
      return { raw: body }
    }
  }

  function sourceFetch(overrides: Record<string, () => Response> = {}) {
    const handlers: Record<string, () => Response> = {
      [URLS.gbQuery]: () =>
        jsonResponse({ rows: [{ C_STD_CODE: 'GB 39800.1-2020', C_C_NAME: '旧版', STATE: '现行' }] }),
      [URLS.hbQuery]: () =>
        jsonResponse({
          records: [{ code: 'XF 95-2015', chName: '灭火器维修', status: '现行', actDate: 1454256000000 }],
        }),
      [URLS.memLaws]: () =>
        new Response('<a class="newttle" href="x">中华人民共和国消防法<span>2024-07-15 16:26</span></a>'),
      [URLS.memAdminRegulations]: () =>
        new Response('<a class="newttle" href="x">生产安全事故隐患排查治理条例<span>2026-12-15 17:23</span></a>'),
      [URLS.memOrders]: () =>
        new Response(
          '<tr><td><a href="z">中华人民共和国应急管理部令（第24号）尾矿库安全监督管理规定</a></td><td><div class="fbsj">2026-12-24</div></td></tr>',
        ),
      [URLS.memStandardNotices]: () =>
        new Response(
          '<a class="newttle" href="x">中华人民共和国应急管理部公告（2026年第12号）：批准5项行业标准<span>2026-12-29 10:36</span></a>',
        ),
      ...overrides,
    }
    return (async (input: string | URL | Request) => {
      const url = String(input)
      return handlers[url]?.() ?? new Response('not found', { status: 404 })
    }) as typeof fetch
  }

  it('computes expected sources for every --only mode so allSourcesFailed cannot be masked', () => {
    expect(getExpectedSources(fixtureBaseline)).toEqual([
      'gb',
      'hb',
      'laws',
      'administrativeRegulations',
      'ministryOrders',
      'standardNotices',
    ])
    expect(getExpectedSources(fixtureBaseline, 'standards')).toEqual(['gb', 'hb'])
    expect(getExpectedSources(fixtureBaseline, 'gb')).toEqual(['gb'])
    expect(getExpectedSources(fixtureBaseline, 'hb')).toEqual(['hb'])
    expect(getExpectedSources(fixtureBaseline, 'regs')).toEqual([
      'laws',
      'administrativeRegulations',
      'ministryOrders',
      'standardNotices',
    ])
    expect(
      getExpectedSources({ ...fixtureBaseline, standards: [{ source: 'gb', code: 'GB 1', year: 2020 }] }, 'standards'),
    ).toEqual(['gb'])
    expect(() => getExpectedSources(fixtureBaseline, 'bogus' as never)).toThrow(/Unsupported --only value/)
  })

  it('validates GB/HB API response structures instead of treating malformed payloads as no change', async () => {
    const responseWith = (payload: unknown) => (async () => jsonResponse(payload)) as typeof fetch
    const badText = (async () => new Response('not json', { status: 200 })) as typeof fetch
    await expect(queryGb('GB 39800.1', { fetchImpl: responseWith({}) })).rejects.toThrow(/缺少 rows 数组/)
    await expect(
      queryGb('GB 39800.1', { fetchImpl: responseWith({ rows: [{ C_C_NAME: 'no code' }] }) }),
    ).rejects.toThrow(/缺少 C_STD_CODE/)
    await expect(queryGb('GB 39800.1', { fetchImpl: badText })).rejects.toThrow(/响应解析失败/)
    await expect(queryHb('XF 95', { fetchImpl: responseWith({ records: [{ chName: 'no code' }] }) })).rejects.toThrow(
      /缺少 code/,
    )
    await expect(queryHb('XF 95', { fetchImpl: responseWith({}) })).rejects.toThrow(/缺少 records 数组/)
  })

  it('refuses to start a request when the total budget is already exhausted', async () => {
    let called = false
    const fetchImpl = (async () => {
      called = true
      return jsonResponse({})
    }) as typeof fetch
    await expect(request('https://example.com', { deadline: Date.now() - 1, fetchImpl })).rejects.toMatchObject({
      message: '巡检总时长预算已用尽',
      budgetExhausted: true,
    })
    expect(called).toBe(false)
  })

  it('fails closed when a baseline-non-empty source returns zero rows for every query', async () => {
    const gbOnlyBaseline: WatchBaseline = {
      ...fixtureBaseline,
      standards: [{ source: 'gb', code: 'GB 39800.1', year: 2020 }],
    }
    const { data, allSourcesFailed, allowClose } = await runWatch({
      baseline: gbOnlyBaseline,
      only: 'gb',
      fullGb: true,
      gbIntervalMs: 0,
      fetchImpl: sourceFetch({ [URLS.gbQuery]: () => jsonResponse({ rows: [] }) }),
      log: null,
    })
    expect(data.failures.some((failure) => failure.source === 'gb' && failure.message.includes('均返回 0 条'))).toBe(
      true,
    )
    expect(data.notFound).toEqual([{ code: 'GB 39800.1', year: 2020, source: 'gb' }])
    expect(allSourcesFailed).toBe(true)
    expect(allowClose).toBe(false)
  })

  it('records an empty parsed page as a failure without producing false removed findings', async () => {
    const { data, allowClose } = await runWatch({
      baseline: fixtureBaseline,
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({ [URLS.memLaws]: () => new Response('') }),
      log: null,
    })
    expect(data.failures.some((failure) => failure.source === 'laws' && failure.message.includes('解析结果为空'))).toBe(
      true,
    )
    expect(data.lawChanges).toEqual({ added: [], updated: [], removed: [] })
    expect(allowClose).toBe(false)
  })

  it('records partially unparsable page entries and stale ministry-order pages as failures', async () => {
    const { data, allowClose } = await runWatch({
      baseline: fixtureBaseline,
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({
        [URLS.memStandardNotices]: () => new Response('<a class="newttle" href="x">公告<span>bad-date</span></a>'),
        [URLS.memOrders]: () =>
          new Response(
            '<tr><td><a href="z">中华人民共和国应急管理部令（第20号）旧规定</a></td><td><div class="fbsj">2020-01-01</div></td></tr>',
          ),
      }),
      log: null,
    })
    expect(
      data.failures.some((failure) => failure.source === 'standardNotices' && failure.message.includes('仅解析 0 条')),
    ).toBe(true)
    expect(
      data.failures.some(
        (failure) => failure.source === 'ministryOrders' && failure.message.includes('低于基线第 24 号'),
      ),
    ).toBe(true)
    expect(allowClose).toBe(false)
  })

  it('reports updated and baseline-missing announcements instead of only added ones', async () => {
    const baselineWithNotices: WatchBaseline = {
      ...fixtureBaseline,
      standardAnnouncements: [
        { title: '公告A', date: '2026-01-01' },
        { title: '公告B', date: '2026-02-01' },
      ],
    }
    const { data } = await runWatch({
      baseline: baselineWithNotices,
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({
        [URLS.memStandardNotices]: () =>
          new Response(
            '<a class="newttle" href="x">公告A<span>2026-03-01 09:00</span></a><a class="newttle" href="y">公告C<span>2026-04-01 09:00</span></a>',
          ),
      }),
      log: null,
    })
    expect(data.noticeChanges).toHaveLength(3)
    expect(data.noticeChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: '公告A', kind: 'updated', previousDate: '2026-01-01', date: '2026-03-01' }),
        expect.objectContaining({ title: '公告C', kind: 'added', date: '2026-04-01' }),
        expect.objectContaining({ title: '公告B', kind: 'removed', date: '2026-02-01' }),
      ]),
    )
    const body = renderIssueBody(data)
    expect(body).toContain('修订标准公告：《公告A》（2026-01-01 → 2026-03-01）')
    expect(body).toContain('基线标准公告未在平台找到')
  })

  it('keeps allowClose false on partial failures and detects only=standards total failure', async () => {
    const partial = await runWatch({
      baseline: fixtureBaseline,
      only: 'standards',
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({ [URLS.hbQuery]: () => new Response('err', { status: 403 }) }),
      log: null,
    })
    expect(partial.expectedSources).toEqual(['gb', 'hb'])
    expect(partial.allSourcesFailed).toBe(false)
    expect(partial.allSourcesSucceeded).toBe(false)
    expect(partial.allowClose).toBe(false)
    expect(partial.data.failures.map((failure) => failure.source)).toContain('hb')

    const total = await runWatch({
      baseline: fixtureBaseline,
      only: 'standards',
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({
        [URLS.gbQuery]: () => new Response('err', { status: 403 }),
        [URLS.hbQuery]: () => new Response('err', { status: 403 }),
      }),
      log: null,
    })
    expect(total.expectedSources).toEqual(['gb', 'hb'])
    expect(total.allSourcesFailed).toBe(true)
    expect(total.allowClose).toBe(false)
  })

  it('stops all source work once the wall-clock budget is exhausted', async () => {
    const calls: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      calls.push(String(input))
      return jsonResponse({})
    }) as typeof fetch
    const { data, allSourcesFailed, allowClose } = await runWatch({
      baseline: fixtureBaseline,
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      timeBudgetMs: 0,
      fetchImpl,
      log: null,
    })
    expect(calls).toEqual([])
    expect(data.failures.map((failure) => failure.source)).toEqual(
      expect.arrayContaining(['gb', 'hb', 'laws', 'administrativeRegulations', 'ministryOrders', 'standardNotices']),
    )
    expect(data.failures.every((failure) => failure.message.includes('预算已用尽'))).toBe(true)
    expect(allSourcesFailed).toBe(true)
    expect(allowClose).toBe(false)
  })

  it('keeps an open issue open and comments failures while returning a non-zero CLI exit code', async () => {
    const calls: { url: string; method: string; body?: Record<string, unknown> }[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method || 'GET'
      const body = parseJsonBody(init?.body)
      calls.push({ url, method, body })
      if (url === URLS.gbQuery) {
        return jsonResponse({ rows: [{ C_STD_CODE: 'GB 39800.1-2020', STATE: '现行' }] })
      }
      if (url === URLS.hbQuery) return new Response('err', { status: 403 })
      if (url.startsWith('https://api.github.com/repos/o/r/issues?')) {
        return jsonResponse([
          {
            number: 5,
            state: 'open',
            title: '[法规巡检] 法规与标准更新提醒',
            body: 'old',
            updated_at: '2026-12-20T00:00:00Z',
          },
        ])
      }
      if (url.startsWith('https://api.github.com/')) return jsonResponse({})
      return new Response('not found', { status: 404 })
    }) as typeof fetch
    const result = await runWatchCli({
      argv: ['--only=standards'],
      env: { GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', LEGAL_WATCH_FULL_STANDARDS: 'true' },
      baseline: fixtureBaseline,
      now: new Date('2026-12-30T13:00:00Z'),
      fetchImpl,
      log: null,
    })
    expect(result.issueResult).toEqual({ action: 'kept-open', number: 5 })
    expect(result.exitCode).toBe(1)
    expect(result.allowClose).toBe(false)
    const comment = calls.find((call) => call.method === 'POST' && call.url.endsWith('/issues/5/comments'))
    expect(String(comment?.body?.body)).toContain('[hb]')
    expect(calls.some((call) => call.method === 'PATCH' && call.url.endsWith('/issues/5'))).toBe(false)
  })

  it('closes an open issue only after a full-scope successful sweep without findings', async () => {
    const calls: { url: string; method: string; body?: Record<string, unknown> }[] = []
    const sourceFetchImpl = sourceFetch()
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method || 'GET'
      const body = parseJsonBody(init?.body)
      calls.push({ url, method, body })
      if (url.startsWith('https://api.github.com/repos/o/r/issues?')) {
        return jsonResponse([
          {
            number: 5,
            state: 'open',
            title: '[法规巡检] 法规与标准更新提醒',
            body: 'old',
            updated_at: '2026-12-20T00:00:00Z',
          },
        ])
      }
      if (url.startsWith('https://api.github.com/')) return jsonResponse({})
      return sourceFetchImpl(input, init)
    }) as typeof fetch
    const result = await runWatchCli({
      argv: [],
      env: { GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', LEGAL_WATCH_FULL_STANDARDS: 'true' },
      baseline: fixtureBaseline,
      now: new Date('2026-12-30T13:00:00Z'),
      fetchImpl,
      log: null,
    })
    expect(result.issueResult).toEqual({ action: 'closed', number: 5 })
    expect(result.exitCode).toBe(0)
    const patch = calls.find((call) => call.method === 'PATCH' && call.url.endsWith('/issues/5'))
    expect(patch?.body).toMatchObject({ state: 'closed' })
  })

  it('never auto-closes from a partial GB rotation batch or a partial --only scope', async () => {
    const partialRotation = await runWatch({
      baseline: fixtureBaseline,
      gbBatch: 0,
      gbBatchCount: 4,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch(),
      log: null,
    })
    expect(partialRotation.data.failures).toEqual([])
    expect(partialRotation.allSourcesSucceeded).toBe(true)
    expect(partialRotation.allowClose).toBe(false)

    const partialScope = await runWatch({
      baseline: fixtureBaseline,
      only: 'regs',
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch(),
      log: null,
    })
    expect(partialScope.data.failures).toEqual([])
    expect(partialScope.allSourcesSucceeded).toBe(true)
    expect(partialScope.allowClose).toBe(false)

    const partialGc = await runWatchCli({
      argv: ['--only=gb', '--dry-run'],
      env: { LEGAL_WATCH_FULL_STANDARDS: 'true' },
      baseline: fixtureBaseline,
      now: new Date('2026-12-30T13:00:00Z'),
      fetchImpl: sourceFetch(),
      log: null,
    })
    expect(partialGc.issueResult).toEqual({ action: 'skipped', detail: '--dry-run' })
    expect(partialGc.allowClose).toBe(false)
  })

  it('does not auto-close while a baseline standard is still missing or the rotation batch is empty', async () => {
    const missingBaseline: WatchBaseline = {
      ...fixtureBaseline,
      standards: [
        { source: 'gb', code: 'GB 39800.1', year: 2020 },
        { source: 'hb', code: 'XF 95', year: 2015 },
        { source: 'manual', code: 'GB 50016', year: 2014 },
      ],
    }
    const missing = await runWatch({
      baseline: missingBaseline,
      fullGb: true,
      gbIntervalMs: 0,
      hbIntervalMs: 0,
      fetchImpl: sourceFetch({
        [URLS.gbQuery]: () =>
          jsonResponse({ rows: [{ C_STD_CODE: 'GB 12345-2020', C_C_NAME: '其他标准', STATE: '现行' }] }),
      }),
      log: null,
    })
    expect(missing.data.notFound).toEqual([{ code: 'GB 39800.1', year: 2020, source: 'gb' }])
    expect(missing.data.failures).toEqual([])
    expect(missing.allowClose).toBe(false)

    const oneStandardBaseline: WatchBaseline = {
      ...fixtureBaseline,
      standards: [{ source: 'gb', code: 'GB 39800.1', year: 2020 }],
      // no hb items in this fixture to keep the empty-batch case isolated
    }
    const emptyBatch = await runWatch({
      baseline: oneStandardBaseline,
      only: 'gb',
      gbBatch: 1,
      gbBatchCount: 4,
      gbIntervalMs: 0,
      fetchImpl: sourceFetch(),
      log: null,
    })
    expect(emptyBatch.data.counts.gbScheduled).toBe(0)
    expect(emptyBatch.allowClose).toBe(false)
  })

  it('exits non-zero and keeps the open issue when every expected source fails in the CLI', async () => {
    const calls: { url: string; method: string }[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method || 'GET'
      calls.push({ url, method })
      if (url === URLS.gbQuery) return new Response('err', { status: 403 })
      if (url.startsWith('https://api.github.com/repos/o/r/issues?')) {
        return jsonResponse([
          {
            number: 5,
            state: 'open',
            title: '[法规巡检] 法规与标准更新提醒',
            body: 'old',
            updated_at: '2026-12-20T00:00:00Z',
          },
        ])
      }
      if (url.startsWith('https://api.github.com/')) return jsonResponse({})
      return new Response('not found', { status: 404 })
    }) as typeof fetch
    const result = await runWatchCli({
      argv: ['--only=gb'],
      env: { GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', LEGAL_WATCH_FULL_STANDARDS: 'true' },
      baseline: fixtureBaseline,
      now: new Date('2026-12-30T13:00:00Z'),
      fetchImpl,
      log: null,
    })
    expect(result.allSourcesFailed).toBe(true)
    expect(result.issueResult).toEqual({ action: 'kept-open', number: 5 })
    expect(result.exitCode).toBe(1)
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false)
  })
})

describe('legal watch baseline, workflow and script guards', () => {
  it('keeps every baseline standard code parseable and unique', () => {
    const baseline = JSON.parse(read('scripts/legal-watch-baseline.json')) as WatchBaseline
    expect(baseline.schemaVersion).toBe(1)
    expect(baseline.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(baseline.standards.length).toBeGreaterThan(50)
    const keys = new Set<string>()
    for (const item of baseline.standards) {
      expect(['gb', 'hb', 'manual']).toContain(item.source)
      const parsed = parseStandardCode(`${item.code}-${item.year}`)
      expect(parsed, `${item.code}-${item.year} should parse`).not.toBeNull()
      expect(parsed?.year).toBe(item.year)
      const key = `${item.source}:${item.code}`
      expect(keys.has(key), `duplicate baseline entry ${key}`).toBe(false)
      keys.add(key)
    }
    for (const list of [baseline.laws, baseline.administrativeRegulations, baseline.standardAnnouncements]) {
      expect(list.length).toBeGreaterThan(0)
      for (const entry of list) expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    expect(baseline.ministryOrders.maxKnownOrder).toBeGreaterThanOrEqual(24)
  })

  it('schedules the weekly legal watch with pinned actions and issue permissions', () => {
    const workflow = read('.github/workflows/legal-watch.yml')
    expect(workflow).toContain("cron: '0 2 * * 1'")
    expect(workflow).toContain('workflow_dispatch:')
    expect(workflow).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*issues: write/)
    expect(workflow).toMatch(/concurrency:\s*\n\s*group: legal-watch\s*\n\s*cancel-in-progress: false/)
    expect(workflow).toContain('node-version-file: .nvmrc')
    expect(workflow).toContain('run: node scripts/legal-watch.mjs')
    expect(workflow).toContain("LEGAL_WATCH_TIME_BUDGET_MS: '900000'")
    const uses = workflow.split('\n').filter((line) => line.trimStart().startsWith('uses:'))
    expect(uses.length).toBeGreaterThan(0)
    for (const line of uses) expect(line).toMatch(/@[0-9a-f]{40}\b/)
  })

  it('keeps the legal watch script dependency-free and documented', () => {
    const script = read('scripts/legal-watch.mjs')
    expect(script).toContain("from 'node:fs'")
    expect(script).not.toMatch(/from '(?!node:)[^']+'/)
    expect(script).toContain('scripts/legal-watch-baseline.json')
    const result: IssueSyncResult = { action: 'skipped', detail: '--dry-run' }
    expect(renderSummaryReport(emptyData(), result)).toContain('已跳过 Issue 同步')
  })
})
