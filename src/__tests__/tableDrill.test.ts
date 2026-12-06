import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectTableCategories,
  extractMaskableTables,
  filterMaskableTables,
  pickRandomTableId,
} from '../lib/tableDrill'
import type { SubjectLecturePack, SubjectPack } from '../types'

const ROOT = path.resolve(__dirname, '../..')

function makeFixturePacks(): { pack: SubjectPack; lecturePack: SubjectLecturePack } {
  const pack: SubjectPack = {
    schemaVersion: 1,
    exportedAt: '2026-12-05T00:00:00Z',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [
      {
        id: 1,
        code: 'L01',
        title: '第01讲 防火间距',
        kind: 'section',
        group: '第二篇 建筑防火',
        chapter: '第二篇 建筑防火 · 第三章',
        sourceTitle: '2026精讲',
        pageStart: 10,
        pageEnd: 15,
      },
      {
        id: 2,
        code: 'L02',
        title: '第02讲 自动喷水',
        kind: 'section',
        group: '第三篇 建筑消防设施',
        chapter: '第三篇 建筑消防设施 · 第三章',
        sourceTitle: '2026精讲',
        pageStart: 80,
        pageEnd: 88,
      },
    ],
    questions: [],
  }

  const lecturePack: SubjectLecturePack = {
    schemaVersion: 1,
    subjectCode: 'fire_technical',
    sourceTitle: '2026精讲',
    lectures: [
      {
        kpId: 1,
        code: 'L01',
        lessonNo: 1,
        title: '第01讲 防火间距',
        chapter: '第二篇 建筑防火 · 第三章',
        pageStart: 10,
        pageEnd: 15,
        outline: [],
        sections: [
          {
            id: 's1',
            title: '厂房防火间距',
            pageStart: 10,
            pageEnd: 12,
            blocks: [
              { kind: 'text', page: 10, text: '普通正文' },
              {
                kind: 'table',
                page: 10,
                text: '纯文字表',
                table: {
                  caption: '纯概念对比表',
                  rows: [
                    { isHeader: true, cells: [{ text: '类别' }, { text: '特征' }] },
                    { cells: [{ text: '甲类' }, { text: '易燃易爆' }] },
                  ],
                },
              },
              {
                kind: 'table',
                page: 11,
                text: '甲类厂房间距',
                table: {
                  caption: '甲类厂房最小防火间距',
                  rows: [
                    { isHeader: true, cells: [{ text: '耐火等级' }, { text: '间距(m)' }] },
                    { cells: [{ text: '一级' }, { text: '12m' }] },
                    { cells: [{ text: '二级' }, { text: '14m' }] },
                  ],
                },
              },
              {
                kind: 'table',
                page: 12,
                text: '无标题表',
                table: {
                  rows: [
                    {
                      isHeader: true,
                      cells: [
                        { text: '建筑类型' },
                        {
                          text: '耐火极限要求说明很长需要截断的列标题信息一二三四五六七八九十一二三四五六七八九十甲乙丙丁',
                        },
                        { text: '备注' },
                      ],
                    },
                    { cells: [{ text: '防火墙' }, { text: '3.00h' }, { text: '甲乙类4.00h' }] },
                  ],
                },
              },
            ],
          },
          {
            id: 's2',
            title: '纯文本Markdown表',
            pageStart: 13,
            pageEnd: 13,
            blocks: [
              {
                kind: 'table',
                page: 13,
                text: '| 项目 | 数值 |\n| --- | --- |\n| 疏散距离 | 25m |',
              },
              {
                kind: 'table',
                page: 13,
                text: '| 类别 | 宽度 |\n| --- | --- |\n| 走道 | 1.40m |',
              },
            ],
          },
        ],
      },
      {
        kpId: 2,
        code: 'L02',
        lessonNo: 2,
        title: '第02讲 自动喷水',
        chapter: '',
        pageStart: 80,
        pageEnd: 88,
        outline: [],
        sections: [
          {
            id: 's1',
            title: '喷头动作温度',
            pageStart: 81,
            pageEnd: 81,
            blocks: [
              {
                kind: 'table',
                page: 81,
                text: '喷头',
                table: {
                  caption: '闭式喷头公称动作温度',
                  rows: [
                    { isHeader: true, cells: [{ text: '色标' }, { text: '动作温度' }] },
                    { cells: [{ text: '红色' }, { text: '68℃' }] },
                  ],
                },
              },
            ],
          },
        ],
      },
      {
        kpId: 999,
        code: 'L99',
        lessonNo: 99,
        title: '未映射讲次',
        chapter: '',
        pageStart: 99,
        pageEnd: 99,
        outline: [],
        sections: [
          {
            id: 's1',
            title: '补充参数',
            pageStart: 99,
            pageEnd: 99,
            blocks: [
              {
                kind: 'table',
                page: 99,
                text: '| 项 | 值 |\n| --- | --- |\n| 压力 | 0.15MPa |',
              },
            ],
          },
        ],
      },
    ],
  }

  return { pack, lecturePack }
}

describe('tableDrill', () => {
  it('extracts only maskable tables, derives fallback captions, and assigns categories', () => {
    const { pack, lecturePack } = makeFixturePacks()
    const entries = extractMaskableTables(pack, lecturePack)

    // Excludes text-only table (纯概念对比表), keeps 6 maskable tables
    expect(entries).toHaveLength(6)
    expect(entries.map((e) => e.id)).toEqual([
      'fire_technical:L01:s1:2',
      'fire_technical:L01:s1:3',
      'fire_technical:L01:s2:0',
      'fire_technical:L01:s2:1',
      'fire_technical:L02:s1:0',
      'fire_technical:L99:s1:0',
    ])
    expect(entries[0].caption).toBe('甲类厂房最小防火间距')
    expect(entries[1].caption.endsWith('…')).toBe(true)
    expect(entries[1].caption.length).toBeLessThanOrEqual(48)
    expect(entries[2].caption).toBe('纯文本Markdown表（规范表）')
    expect(entries[3].caption).toBe('纯文本Markdown表（表 2）')
    expect(entries[4].chapter).toBe('第三篇 建筑消防设施 · 第三章')
    expect(entries[5].category).toBe('其他')

    const cats = collectTableCategories(entries)
    expect(cats[0]).toBe('全部')
    expect(cats).toContain('其他')
    expect(cats.length).toBe(4)
  })

  it('filters by category, starredOnly, and multi-token search query', () => {
    const { pack, lecturePack } = makeFixturePacks()
    const entries = extractMaskableTables(pack, lecturePack)
    const starredSet = new Set(['fire_technical:L02:s1:0'])

    expect(
      filterMaskableTables(entries, {
        category: entries[0].category,
        starredOnly: false,
        starredSet,
        query: '',
      }),
    ).toHaveLength(4)

    const starredOnly = filterMaskableTables(entries, {
      category: '全部',
      starredOnly: true,
      starredSet,
      query: '',
    })
    expect(starredOnly.map((e) => e.id)).toEqual(['fire_technical:L02:s1:0'])

    const searchHits = filterMaskableTables(entries, {
      category: '全部',
      starredOnly: false,
      starredSet,
      query: '喷头 68',
    })
    expect(searchHits.map((e) => e.id)).toEqual(['fire_technical:L02:s1:0'])

    expect(
      filterMaskableTables(entries, {
        category: '全部',
        starredOnly: false,
        starredSet,
        query: '不存在的参数',
      }),
    ).toEqual([])
  })

  it('picks random table IDs while avoiding immediate repeat when >1 entry exists', () => {
    const { pack, lecturePack } = makeFixturePacks()
    const entries = extractMaskableTables(pack, lecturePack)

    expect(pickRandomTableId([], null)).toBeNull()
    expect(pickRandomTableId([entries[0]], entries[0].id)).toBe(entries[0].id)

    const picked = pickRandomTableId(entries.slice(0, 2), entries[0].id, () => 0)
    expect(picked).toBe(entries[1].id)

    expect(pickRandomTableId(entries.slice(0, 2), null, () => 0.99999)).toBe(entries[1].id)
    expect(pickRandomTableId(entries.slice(0, 2), null, () => Number.NaN)).toBe(entries[0].id)
  })

  it('extracts unique, well-formed maskable tables from all three real subject lecture packs', () => {
    for (const code of ['fire_technical', 'fire_comprehensive', 'fire_case']) {
      const pack = JSON.parse(fs.readFileSync(path.join(ROOT, `public/data/${code}.json`), 'utf8')) as SubjectPack
      const lecturePack = JSON.parse(
        fs.readFileSync(path.join(ROOT, `public/data/${code}_lectures.json`), 'utf8'),
      ) as SubjectLecturePack
      const entries = extractMaskableTables(pack, lecturePack)
      expect(entries.length, code).toBeGreaterThan(80)
      const uniqueIds = new Set(entries.map((e) => e.id))
      expect(uniqueIds.size, `${code} unique table ids`).toBe(entries.length)
      expect(entries.every((e) => e.maskableCount > 0 && e.caption.length > 0)).toBe(true)
    }
  })
})
