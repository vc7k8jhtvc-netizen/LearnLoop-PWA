import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { filterSectionBlocksForSearch, resolveExampleAnswerVisible } from '../components/LectureDrawer'
import { getKnowledgePointCategory, resolveQuestionLectureLink, splitLectureExampleContent } from '../lib/lectureLink'
import type { KnowledgePoint, LectureSection, Question, SubjectLecturePack, SubjectPack } from '../types'

const ROOT_DIR = path.resolve(__dirname, '../..')

describe('lecture integration helpers', () => {
  const kps: KnowledgePoint[] = [
    {
      id: 10,
      code: 'L10',
      title: '第10讲 防火间距',
      kind: 'section',
      group: '2026教材精讲班',
      sourceTitle: '2026精讲',
      pageStart: 42,
      pageEnd: 48,
      chapter: '第二篇 通用建筑防火 · 第四章 总平面布局',
    },
    {
      id: 20,
      code: 'L20',
      title: '第20讲 安全疏散',
      kind: 'section',
      group: '2026教材精讲班',
      sourceTitle: '2026精讲',
      pageStart: 90,
      pageEnd: 96,
      chapter: '第二篇 通用建筑防火 · 第六章 安全疏散',
    },
    {
      id: 99,
      code: 'SUP1',
      title: '真题补充：特殊场所规范',
      kind: 'topic',
      group: '真题补充考点',
      sourceTitle: '真题补充',
      pageStart: null,
      pageEnd: null,
    },
  ]
  const kpById = new Map(kps.map((k) => [k.id, k]))

  const baseQuestion: Question = {
    id: 903001,
    canonicalId: 903001,
    sourceKey: '2025:1',
    year: '2025',
    questionNo: 1,
    sourceLabel: '2025年 第1题',
    type: 'single_choice',
    stem: '测试题干',
    options: [
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ],
    correctOptionIds: ['A'],
    explanation: '测试解析',
    kpIds: [10],
  }

  it('resolves verbatim and topic lectureRef first, then falls back to first KP with pageStart', () => {
    const verbatimQ: Question = {
      ...baseQuestion,
      kpIds: [20, 10],
      lectureRef: {
        kpId: 10,
        page: 45,
        sectionId: 'sec-2',
        sectionTitle: '二、厂房防火间距',
        matchType: 'verbatim',
      },
    }
    const verbatimLink = resolveQuestionLectureLink(verbatimQ, kpById)
    expect(verbatimLink).toEqual({
      kp: kps[0],
      page: 45,
      pageLabel: 'P45',
      sectionId: 'sec-2',
      highlightQuestionId: 903001,
      matchType: 'verbatim',
    })

    const topicQ: Question = {
      ...baseQuestion,
      lectureRef: {
        kpId: 10,
        page: 46,
        sectionId: 'sec-3',
        matchType: 'topic',
      },
    }
    const topicLink = resolveQuestionLectureLink(topicQ, kpById)
    expect(topicLink?.pageLabel).toBe('P46')
    expect(topicLink?.highlightQuestionId).toBeUndefined()
    expect(topicLink?.matchType).toBe('topic')

    const fallbackQ: Question = {
      ...baseQuestion,
      kpIds: [99, 20],
    }
    const fallbackLink = resolveQuestionLectureLink(fallbackQ, kpById)
    expect(fallbackLink).toEqual({
      kp: kps[1],
      page: 90,
      pageLabel: 'P90',
    })

    const supplementOnlyQ: Question = {
      ...baseQuestion,
      kpIds: [99],
    }
    expect(resolveQuestionLectureLink(supplementOnlyQ, kpById)).toBeNull()
  })

  it('extracts textbook part category from kp.chapter and falls back to kp.group', () => {
    expect(getKnowledgePointCategory(kps[0])).toBe('第二篇 通用建筑防火')
    expect(getKnowledgePointCategory(kps[2])).toBe('真题补充考点')
  })

  it('splits lecture classroom example into stem, options body, and collapsible answer', () => {
    const standard = [
      '1. 关于燃烧条件的说法，错误的是（ ）。（2024）',
      'A．选项一',
      'B．选项二',
      'C．选项三',
      'D．选项四',
      '【答案】D',
    ].join('\n')
    expect(splitLectureExampleContent(standard)).toEqual({
      stem: '1. 关于燃烧条件的说法，错误的是（ ）。（2024）',
      body: 'A．选项一\nB．选项二\nC．选项三\nD．选项四',
      answer: '【答案】D',
    })

    const plainPrefix = '2. 测试题干\nA. 一\nB. 二\n答案：AB\n解析：说明文字'
    expect(splitLectureExampleContent(plainPrefix)).toEqual({
      stem: '2. 测试题干',
      body: 'A. 一\nB. 二',
      answer: '答案：AB\n解析：说明文字',
    })

    const noAnswer = '3. 无答案例题\nA. 一\nB. 二'
    expect(splitLectureExampleContent(noAnswer)).toEqual({
      stem: '3. 无答案例题',
      body: 'A. 一\nB. 二',
      answer: '',
    })
  })

  it('keeps example answer hidden by default unless overridden, verbatim-linked, or search-matched', () => {
    expect(
      resolveExampleAnswerVisible({
        key: 's1-0',
        overrides: {},
        isLinkedMatch: false,
        answerSearchHit: false,
      }),
    ).toBe(false)

    expect(
      resolveExampleAnswerVisible({
        key: 's1-0',
        overrides: { 's1-0': true },
        isLinkedMatch: false,
        answerSearchHit: false,
      }),
    ).toBe(true)

    expect(
      resolveExampleAnswerVisible({
        key: 's1-0',
        overrides: {},
        isLinkedMatch: true,
        answerSearchHit: false,
      }),
    ).toBe(true)

    expect(
      resolveExampleAnswerVisible({
        key: 's1-0',
        overrides: { 's1-0': false },
        isLinkedMatch: true,
        answerSearchHit: true,
      }),
    ).toBe(false)

    expect(
      resolveExampleAnswerVisible({
        key: 's1-0',
        overrides: {},
        isLinkedMatch: false,
        answerSearchHit: true,
      }),
    ).toBe(true)
  })

  it('supports contextual multi-token matching inside LectureDrawer section filter', () => {
    const sec: LectureSection = {
      id: 's1',
      title: '一、厂房间距标准',
      pageStart: 50,
      pageEnd: 52,
      blocks: [
        { kind: 'table', page: 51, text: '| 丙类厂房 | 12m |' },
        { kind: 'text', page: 52, text: '其他一般说明。' },
      ],
    }
    const res = filterSectionBlocksForSearch(sec, ['防火间距', '12m'], '第18讲 防火间距\n第二篇 通用建筑防火')
    expect(res.hitCount).toBe(1)
    expect(res.visibleBlocks.map((b) => b.blk.text)).toEqual(['| 丙类厂房 | 12m |'])
  })

  it('verifies all zero-question offline lecture KPs exist in lecture packs with valid pageStart', () => {
    for (const [code, expectedZeroCount] of [
      ['fire_technical', 5],
      ['fire_comprehensive', 4],
      ['fire_case', 12],
    ] as const) {
      const pack = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, `public/data/${code}.json`), 'utf-8')) as SubjectPack
      const lecPack = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, `public/data/${code}_lectures.json`), 'utf-8'),
      ) as SubjectLecturePack
      const lecByKp = new Map(lecPack.lectures.map((l) => [l.kpId, l]))

      const zeroKps = pack.knowledgePoints.filter(
        (kp) => !pack.questions.some((q) => !q.isolated && q.kpIds.includes(kp.id)),
      )
      expect(zeroKps).toHaveLength(expectedZeroCount)
      for (const kp of zeroKps) {
        expect(kp.pageStart).not.toBeNull()
        expect(lecByKp.has(kp.id)).toBe(true)
      }
    }
  })

  it('keeps matching table blocks visible when table search scope is restored', () => {
    const section: LectureSection = {
      id: 'sec1',
      title: '规范表',
      pageStart: 10,
      pageEnd: 10,
      blocks: [
        { kind: 'heading', page: 10, text: '参数表' },
        { kind: 'table', page: 10, text: '| 项目 | 数值 |\n| 关键词 | 54m |' },
        { kind: 'text', page: 10, text: '普通段落' },
      ],
    }
    const filtered = filterSectionBlocksForSearch(section, ['关键词'], '', 'tables')
    expect(filtered.visibleBlocks.map((entry) => entry.blk.kind)).toEqual(['heading', 'table'])
    expect(filtered.visibleBlocks.some((entry) => entry.blk.text === '普通段落')).toBe(false)
  })
})
