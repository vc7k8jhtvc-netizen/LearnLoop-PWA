import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { filterSectionBlocksForSearch, resolveExampleAnswerVisible } from '../components/LectureDrawer'
import { getKnowledgePointCategory, resolveQuestionLectureLink, splitLectureExampleContent } from '../lib/lectureLink'
import { validateLecturePack } from '../lib/lecturePackLoader'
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

describe('other safety and hidden fire lecture data audit fixes', () => {
  type AuditBlock = {
    kind: string
    page: number
    text: string
    linkedQuestionId?: number
    imagePaths?: string[]
    imageAltTexts?: string[]
  }
  type AuditLectureData = {
    lectures: Array<{ kpId: number; sections: Array<{ id: string; blocks: AuditBlock[] }> }>
  }
  type AuditQuestion = {
    id: number
    correctOptionIds: string[]
    explanation: string
    notice?: { level?: string; detail?: string }
  }
  type AuditQuestionData = { questions: AuditQuestion[] }

  const dataPath = (file: string) => path.join(ROOT_DIR, 'public/data', file)
  const loadJson = <T>(file: string): T => JSON.parse(fs.readFileSync(dataPath(file), 'utf-8')) as T
  const otherLectures = loadJson<AuditLectureData>('other_safety_lectures.json')
  const fireTech = loadJson<AuditQuestionData>('fire_technical.json')
  const fireComp = loadJson<AuditQuestionData>('fire_comprehensive.json')
  const fireCase = loadJson<AuditQuestionData>('fire_case.json')
  const fireTechLectures = loadJson<AuditLectureData>('fire_technical_lectures.json')
  const fireCaseLectures = loadJson<AuditLectureData>('fire_case_lectures.json')
  const allOtherBlocks = otherLectures.lectures.flatMap((lecture) =>
    lecture.sections.flatMap((section) => section.blocks),
  )

  const otherBlock = (kpId: number, needle: string): AuditBlock => {
    const block = otherLectures.lectures
      .find((lecture) => lecture.kpId === kpId)
      ?.sections.flatMap((section) => section.blocks)
      .find((candidate) => candidate.text.includes(needle))
    expect(block, `missing other_safety lecture block ${kpId} containing ${needle}`).toBeTruthy()
    return block!
  }
  const fireLectureBlock = (data: AuditLectureData, kpId: number, needle: string): AuditBlock => {
    const block = data.lectures
      .find((lecture) => lecture.kpId === kpId)
      ?.sections.flatMap((section) => section.blocks)
      .find((candidate) => candidate.text.includes(needle))
    expect(block, `missing fire lecture block ${kpId} containing ${needle}`).toBeTruthy()
    return block!
  }
  const fireQuestion = (data: AuditQuestionData, id: number): AuditQuestion => {
    const question = data.questions.find((candidate) => candidate.id === id)
    expect(question, `missing fire question ${id}`).toBeTruthy()
    return question!
  }

  it('unifies fuse requirements for general portable equipment and fire/explosion hazardous environments', () => {
    const ruleBlock = otherBlock(2018, '单相设备的相线和中性线应装设双极开关')
    expect(ruleBlock.text).toContain('GB 50257')
    expect(ruleBlock.text).toContain('火灾爆炸危险环境')
    expect(ruleBlock.text).toContain('应装熔断器和双极开关')

    const exampleA = otherBlock(2018, '蛙夯、振捣器等是引发触电事故较多的移动式电气设备')
    expect(exampleA.text).toContain('【答案】A')
    expect(exampleA.text).toContain('GB 50257')
    expect(exampleA.text).toContain('中性线上不应装有熔断器')

    const exampleD = otherBlock(2018, '移动和手持式电气设备由于工作方式')
    expect(exampleD.text).toContain('【答案】D')
    expect(exampleD.text).toContain('GB 50257')
    expect(exampleD.text).toContain('一般要求')

    const grounding = otherBlock(2013, '接地体上端离地面深度')
    expect(grounding.text).toContain('GB 50169-2016')
    expect(grounding.text).toContain('0.8 m')
    expect(grounding.text).toContain('避雷针接地体之间的地下水平距离不得小于3m')
    expect(grounding.text).toContain('建筑物墙基之间的地下水平距离不得小于 1.5m')
  })

  it('marks or updates obsolete bases referenced by lectures', () => {
    expect(otherBlock(2009, '根据《机械工业职业安全卫生设计规范》').text).toContain('GB 51155-2016')
    expect(otherBlock(2028, '应增大20%来选择吊具').text).toContain('GB 55034-2022')
    expect(otherBlock(2029, '⑥作业人员《特种设备安全管理和作业人员证》').text).toContain('特种设备安全管理和作业人员证')
    expect(otherBlock(2029, 'R省市场监督管理部门').text).toContain('市场监管总局令第50号')
    expect(otherBlock(2029, '⑥事故设备情况、设备损坏程度').text).toContain('技术鉴定报告')
    expect(otherBlock(2079, '对照《压力管道定期检验规则—工业管道》（TSG D7005）').text).toContain('TSG 31-2025')
    expect(otherBlock(2079, '2.辨识氨制冷车间压力管道安全状况等级属于4级的情形').text).toContain('TSG 31-2025')
    for (const block of allOtherBlocks.filter((candidate) => candidate.text.includes('锅炉房设计规范'))) {
      expect(block.text).toContain('GB 50041-2020')
      expect(block.text).toContain('GB 55009-2021')
    }
    for (const block of allOtherBlocks.filter((candidate) => candidate.text.includes('GB 3869-1997'))) {
      expect(block.text).toContain('已废止')
    }
    expect(allOtherBlocks.some((block) => block.text.includes('GB3869-1997'))).toBe(false)
    expect(otherBlock(2042, '判定液氨缓冲罐的安全状况等级').text).toContain('TSG 21-2016')
  })

  it('refreshes stale legal, standard and agency references in other safety lectures', () => {
    expect(otherBlock(2002, '根据《生产安全事故分类与编码》').text).toContain('GB 6441-2025')
    expect(otherBlock(2002, '根据《生产安全事故分类与编码》').text).toContain('GB/T 6441-1986')
    expect(otherBlock(2001, '根据《生产安全事故分类与编码》').text).toContain('原《企业职工伤亡事故分类》已废止')
    expect(otherBlock(2002, '《安全评价通则》').text).toContain('AQ/T 8001-2007')
    expect(otherBlock(2002, '《安全评价通则》').text).toContain('AQ/T 8003-2007')
    expect(allOtherBlocks.filter((block) => block.text.includes('AQ/T 8002-2007'))).toHaveLength(2)

    for (const block of allOtherBlocks.filter((candidate) => candidate.text.includes('GB 3869-1997'))) {
      expect(block.text).toContain('GBZ 2.2-2007')
      expect(block.text).toContain('GBZ/T 189.10-2007')
    }

    expect(otherBlock(2040, '历史依据：原《安全标志》').text).toContain('GB 2894-2025')
    expect(otherBlock(2040, '现行依据为《安全色和安全标志》').text).toContain('当心坑洞')
    expect(otherBlock(2053, '必须戴口罩').text).toContain('必须消除静电')
    expect(allOtherBlocks.some((block) => block.text.includes('应设置提示标志：必须穿防静电鞋'))).toBe(false)
    expect(allOtherBlocks.some((block) => block.text.includes('应设置指令标志：安全出口'))).toBe(false)

    expect(otherBlock(2053, 'AQ/T 7009-2013').text).toContain('GB/T 33000-2025')
    expect(otherBlock(2053, '2015年总局令第77号修正').text).toContain('应急管理部门')
    expect(otherBlock(2045, '应急管理部令第20号').text).toContain('第22号')
    expect(otherBlock(2066, 'A选项错误：项目已建成').text).toContain('2026年应急管理部令第20号')
    expect(allOtherBlocks.some((block) => block.text.includes('同一安全评价机构不能同时兼做'))).toBe(false)

    expect(allOtherBlocks.some((block) => block.text.includes('质量技术监督部门'))).toBe(false)
    expect(otherBlock(2027, '由市级市场监督管理部门').text).toContain('市场监督管理部门')
    expect(otherBlock(2068, '由省级市场监督管理部门').text).toContain('市场监督管理部门')
    expect(otherBlock(2070, '市级市场监督管理部门').text).toContain('市场监督管理部门')
    expect(otherBlock(2076, '机构改革后由市场监督管理部门承担').text).toContain('市场监管总局令第50号')
    expect(otherBlock(2076, '应由R省市场监督管理部门').text).toContain('市场监管总局令第50号')
    expect(otherBlock(2070, '原文使用“安全生产监督管理部门”').text).toContain('县级以上人民政府应急管理部门')

    expect(otherBlock(2056, '国务院应急管理部门').text).toContain('应急管理部认定的其他作业')
    expect(otherBlock(2058, '《特种设备安全管理和作业人员证》').text).toContain('TSG Z6001-2019')
    expect(otherBlock(2059, '动火安全作业票是动火作业的凭证和依据').text).not.toContain('动火作业许可证')
    expect(otherBlock(2062, '“临时用电安全作业票”填写规范').text).not.toContain('临时用电作业许可证')
    expect(otherBlock(2063, '高处安全作业票').text).not.toContain('登高作业许可证')
    for (const block of allOtherBlocks.filter((candidate) => candidate.text.includes('动火作业许可证'))) {
      expect(block.text.includes('GB 30871-2022') || block.text.includes('动火安全作业票')).toBe(true)
    }

    expect(otherBlock(2037, 'AQ 3072-2026').text).toContain('危险化学品重大危险源安全包保责任管理要求')
    expect(otherBlock(2060, 'CO 时间加权平均容许浓度').text).toContain('20mg/m³')
    expect(allOtherBlocks.some((block) => block.text.includes('CO职业接触限值10mg/m³'))).toBe(false)

    // 2027 exam-cutoff additions (effective on or before late October 2027)
    expect(otherBlock(2018, 'GB/T 3787-2026').text).toContain('2027-02-01')
    expect(otherBlock(2018, 'GB/T 3787-2026').text).toContain('电池包')
    expect(otherBlock(2030, 'TSG 08-2026').text).toContain('日管控')
    expect(otherBlock(2037, '中华人民共和国危险化学品安全法').text).toContain('2026-10-29')
    expect(otherBlock(2037, '中华人民共和国危险化学品安全法').text).toContain('国务院令第851号')
    expect(otherBlock(2042, 'GB 15499-2025').text).toContain('2027-01-01')
    expect(otherBlock(2042, 'GB 15499-2025').text).toContain('105日')
    expect(otherBlock(2047, 'GB 29415-2026').text).toContain('2027-09-01')
    expect(otherBlock(2047, 'GB 15599-2025').text).toContain('2026-09-01')
    expect(otherBlock(2047, 'GB 15599-2025').text).toContain('GB/T 47320-2026')
    expect(otherBlock(2058, '应急管理部令第19号').text).toContain('特种作业操作证有效期6年')
    expect(otherBlock(2058, '应急管理部令第19号').text).toContain('TSG Z6002-2026')
    expect(otherBlock(2058, '向（直辖市或设区的市级）市场监督管理部门办理使用登记').text).toContain('办理使用登记')
  })

  it('makes the two mismatched lecture examples explain their stated answers', () => {
    const robot = otherBlock(2074, '指出编程和程序验证中的错误及不当之处')
    expect(robot.text).toContain('【答案】ACE')
    expect(robot.text).toContain('B项错误')
    expect(robot.text).toContain('D项表述不完整、错误')
    expect(robot.text).toContain('故正确选项为ACE')
    expect(robot.text.trim().endsWith('。')).toBe(true)

    const rupture = otherBlock(2021, '针对下列检查出的情况，（ ）应立即更换爆破片')
    expect(rupture.text).toContain('【答案】C')
    expect(rupture.text).toContain('超过最小爆破压力而未爆破')
    expect(rupture.text).toContain('故本题应选C')
    expect(rupture.text.trim().endsWith('。')).toBe(true)
  })

  it('merges all 14 spilled example explanations back into their example cards', () => {
    const checks: Array<[number, string, string]> = [
      [2010, '下图所示人机系统由设备A、设备B及操作人员C组成', '1-（1-0.9×0.9）×（1-0.8）=0.962。'],
      [2009, '根据《工贸企业重大事故隐患判定标准》', '（三）生产期间铸造用熔炼炉'],
      [2009, '以其中的热处理车间为例，下列说法中正确的是', '=28×0.7+35×0.3=30.1℃'],
      [2021, '属于爆破片年度检查项目', '（1）核实安全技术档案记录的信息'],
      [2025, '充装站日常要对气瓶实施管理工作', '的物品同车运输。'],
      [2030, '叉车使用单位应当对在用叉车', '②④⑥均属于年度检查。'],
      [2036, '退敏爆炸物是GHS分类标准中新划定的物理危险', '图示说明：A为腐蚀'],
      [2037, '按照《危险化学品仓库储存通则》、《硝酸铵安全技术规范》', '监控化学品、易制毒化学品'],
      [2037, '按照《危险化学品重大危险源安全监控技术规范》', '2.2m，主通道不应小于2m'],
      [2037, '属于重大危险源操作负责人的宋某定期检查的项目包括', '（10）检查现场隐患排查人员'],
      [2037, '按照工贸企业重大事故隐患判定标准，针对上述案例背景', '式巷道式构筑物作为除尘风道的'],
      [2066, '本年度烟花爆竹生产经营企业应计提的安全费用', '=320万元。'],
      [2066, '下列各项说法关于安全生产费用的计提使用要求中', '⑩与安全生产直接相关的其他支出。'],
      [2074, '人机系统的可靠度代表系统稳定运行的概率密度', '0.855×0.855×0.8=0.58482'],
    ]
    for (const [kpId, stem, continuation] of checks) {
      const block = otherBlock(kpId, stem)
      expect(block.kind, `${kpId} ${stem}`).toBe('example')
      expect(block.text, `${kpId} ${stem}`).toContain(continuation)
    }
    for (const block of allOtherBlocks) {
      if (block.kind !== 'example') continue
      expect(block.text).toContain('【答案】')
      if (!block.text.includes('【解析】')) continue
      const explanation = block.text.slice(block.text.indexOf('【解析】') + '【解析】'.length).trim()
      expect(explanation, block.text.slice(0, 60)).not.toBe('')
      expect(/[：:]\s*$/.test(explanation), block.text.slice(0, 60)).toBe(false)
      expect(/[。！？]$/.test(explanation), block.text.slice(0, 60)).toBe(true)
    }
  })

  it('fills calculation answers and restores rupture-disc figures and explanations from the source lecture', () => {
    const workLoss2027 = otherBlock(2027, '工作损失价值：本次事故造成1人死亡')
    expect(workLoss2027.text).toContain('527.34万元')
    expect(workLoss2027.text).toContain('0.0625人/万吨')
    const workLoss2050 = otherBlock(2050, '工作损失价值：D_L=13×6000+450=78450工作日')
    expect(workLoss2050.text).toContain('百万工时死亡率')
    expect(workLoss2050.text).toContain('≈1.02')
    expect(workLoss2050.text).toContain('3922.50万元')
    const workLoss2070 = otherBlock(2070, '工作损失价值：本次事故造成2人死亡')
    expect(workLoss2070.text).toContain('1485.71万元')
    const discA = otherBlock(2020, '属于反拱型爆破片，凹面朝向压力系统高压侧')
    const discB = otherBlock(2020, '抗疲劳能力强、无爆破碎片可串联安全阀')
    expect(discA.kind).toBe('example')
    expect(discB.kind).toBe('example')
    expect(discA.imagePaths).toEqual(['./data/images/other_safety/lecture_p064_3.webp'])
    expect(discB.imagePaths).toEqual(['./data/images/other_safety/lecture_p065_1.webp'])
    expect(discA.imageAltTexts?.[0]).toContain('反拱型')
    expect(discB.imageAltTexts?.[0]).toContain('正拱型')
    expect(discA.text).toContain('图示为反拱型爆破片')
    expect(discB.text).toContain('图示为带交叉刻痕的正拱型爆破片')
    expect(discA.text).not.toContain('未附图示')
    expect(discB.text).not.toContain('未附图示')
    expect(discA.text).toContain('【答案】D')
    expect(discB.text).toContain('【答案】D')
    expect(otherBlock(2018, '属于指针式接地电阻测量仪').imagePaths).toBeUndefined()
  })

  it('validates lecture block image path and alt text fields at runtime', () => {
    const makePack = (block: Record<string, unknown>) => ({
      schemaVersion: 1,
      subjectCode: 'other_safety',
      sourceTitle: '测试讲义',
      lectures: [
        {
          kpId: 2020,
          code: 'test.2020',
          lessonNo: 17,
          title: '第17讲 特种设备安全技术（二）',
          chapter: '专业安全技术',
          pageStart: 63,
          pageEnd: 66,
          outline: ['二、爆破片安全装置'],
          sections: [
            {
              id: 's1',
              title: '二、爆破片安全装置',
              pageStart: 63,
              pageEnd: 66,
              blocks: [block],
            },
          ],
        },
      ],
    })
    expect(
      validateLecturePack(
        makePack({
          kind: 'text',
          page: 63,
          text: '爆破片分类。',
          imagePaths: ['./data/images/other_safety/lecture_p064_1.webp'],
          imageAltTexts: ['四种爆破片结构示意图与实物照片'],
        }),
        'other_safety',
      ).lectures,
    ).toHaveLength(1)
    expect(() =>
      validateLecturePack(makePack({ kind: 'text', page: 63, text: 'x', imagePaths: ['../secret.webp'] })),
    ).toThrow(/无效小节/)
    expect(() =>
      validateLecturePack(
        makePack({
          kind: 'text',
          page: 63,
          text: 'x',
          imagePaths: ['./data/images/other_safety/lecture_p064_1.webp'],
        }),
      ),
    ).toThrow(/无效小节/)
  })

  it('downgrades mismatched verbatim links and restores the historical standard name', () => {
    expect(otherBlock(2018, '安全检测是保障安全生产的重要手段').linkedQuestionId).toBeUndefined()
    expect(otherBlock(2008, '听觉信号和视觉信号是信号警告的常用形式').linkedQuestionId).toBeUndefined()
    const historical = otherBlock(2009, 'H公司安全生产标准化定级工作')
    expect(historical.text).toContain('根据《企业安全生产标准化基本规范》')
    expect(historical.text).not.toContain('根据《大中型企业安全生产标准化管理体系要求》')
    expect(historical.text).toContain('GB/T 33000-2025')
    expect(allOtherBlocks.filter((block) => block.linkedQuestionId !== undefined)).toHaveLength(51)
  })

  it('repairs hidden fire subject answer conflicts, letter labels, formulas and notice wording', () => {
    expect(fireQuestion(fireCase, 910101).correctOptionIds.join('')).toBe('ABCD')
    const fireExample = fireLectureBlock(fireCaseLectures, 956, '故障报警信息未能修复')
    expect(fireExample.text).toContain('【答案】ABCD')

    expect(fireQuestion(fireTech, 902854).explanation).toContain('（B正确）')
    expect(fireQuestion(fireTech, 902854).explanation).not.toContain('（C正确）')
    expect(fireQuestion(fireTech, 902942).explanation).toContain('（C错误）')
    expect(fireQuestion(fireTech, 902942).explanation).not.toContain('甲级防火门（B错误）')
    expect(fireQuestion(fireTech, 903070).explanation).toContain('ABD正确')
    expect(fireQuestion(fireTech, 903075).explanation).toContain('ABC正确')

    expect(fireQuestion(fireComp, 903382).explanation).toContain('AB选项错误')
    expect(fireQuestion(fireComp, 903382).explanation).not.toContain('ABC选项错误')
    expect(fireQuestion(fireComp, 903382).explanation).toContain('D选项赵某过失引起火灾')
    expect(fireQuestion(fireComp, 903345).explanation).toContain('4000×0.75/100=30m')
    expect(fireQuestion(fireComp, 903345).explanation).not.toContain('.075')

    for (const [data, id, standard] of [
      [fireTech, 902697, 'GB 4351-2023'],
      [fireTech, 902952, 'GB 50219-2014'],
      [fireComp, 903528, 'GB 35181-2025'],
    ] as const) {
      const question = fireQuestion(data, id)
      expect(question.explanation).not.toMatch(/\bnotice\b/i)
      expect(question.notice?.level).toBe('resolved_update')
      expect(question.notice?.detail).toContain(standard)
    }

    const formula711 = fireLectureBlock(fireTechLectures, 711, 'A1=10×0.110×1404^(2/3)')
    expect(formula711.text).toContain('137.9')
    const formula919 = fireLectureBlock(fireCaseLectures, 919, '1404^(2/3)')
    expect(formula919.text).toContain('137.9')
    const formula920 = fireLectureBlock(fireCaseLectures, 920, '150^(2/3)=28.23')
    expect(formula920.text).toContain('200^(2/3)=34.20')
    expect(formula920.text).toContain('750^(2/3)=82.55')
    expect(fs.readFileSync(dataPath('fire_technical_lectures.json'), 'utf-8')).not.toMatch(/14042\/3|10CV2\/3/)
    expect(fs.readFileSync(dataPath('fire_case_lectures.json'), 'utf-8')).not.toMatch(
      /14042\/3|1502\/3|2002\/3|7502\/3|10CV2\/3/,
    )
  })

  it('refreshes stale fire lecture legal and standard references for the late-2027 exam cutoff', () => {
    const fireCompLectures = loadJson<AuditLectureData>('fire_comprehensive_lectures.json')
    const fireTechJson = fs.readFileSync(dataPath('fire_technical_lectures.json'), 'utf-8')
    const fireCompJson = fs.readFileSync(dataPath('fire_comprehensive_lectures.json'), 'utf-8')
    const fireCaseJson = fs.readFileSync(dataPath('fire_case_lectures.json'), 'utf-8')

    const fireStatsNote = fireLectureBlock(fireTechLectures, 684, '两者适用情形不同')
    expect(fireStatsNote.text).toContain('生产安全事故报告和调查处理条例')
    expect(fireStatsNote.text).not.toContain('安全生产管理条例')
    expect(fireLectureBlock(fireTechLectures, 691, 'GB 8624-2025').text).toContain('2027-01-01')
    expect(fireTechJson).not.toContain('示例：GB 8624B1')
    expect(fireLectureBlock(fireTechLectures, 736, 'TSG 23-2021').text).toContain('GB/T 50193-1993')
    expect(fireLectureBlock(fireTechLectures, 755, 'GB 50444-2008').text).toContain('每月检查一次')
    expect(fireLectureBlock(fireTechLectures, 755, 'MF/ABCE2C').text).toContain('GB 4351-2023')
    expect(fireLectureBlock(fireTechLectures, 755, 'MFT50').text).toContain('旧国标')
    expect(
      fireTechLectures.lectures
        .find((l) => l.kpId === 562)
        ?.sections.flatMap((s) => s.blocks)
        .some((b) => b.imageAltTexts?.some((t) => t.includes('GB 55037-2022第4.3.17条'))),
    ).toBe(true)
    expect(fireTechJson).toContain('GB 55037-2022')
    expect(fireTechJson).toContain('GB 55036-2022')

    expect(fireLectureBlock(fireCompLectures, 628, '应急管理部令第23号').text).toContain('2027-01-01')
    expect(fireLectureBlock(fireCompLectures, 628, '注册消防工程师不少于4人').text).toContain('一级')
    expect(fireLectureBlock(fireCompLectures, 628, '冒用其他消防技术服务机构名义').text).toContain('5万元以下')
    expect(fireCompJson).not.toContain('注册消防工程师不少于2人，其中一级注册消防工程师不少于1人')
    expect(fireCompJson).not.toContain('公安部令第14号')
    expect(fireLectureBlock(fireCompLectures, 647, '中华人民共和国危险化学品安全法').text).toContain('国务院令第851号')
    expect(fireLectureBlock(fireCompLectures, 647, '2025年修订').text).toContain('治安管理处罚法')
    expect(
      fireCompLectures.lectures
        .flatMap((l) => l.sections.flatMap((s) => s.blocks))
        .filter((b) => b.text.includes('GB 40248-2026')).length,
    ).toBeGreaterThanOrEqual(5)
    expect(fireLectureBlock(fireCompLectures, 591, 'XF/T 3019-2023').text).toContain('2023-10-19')
    expect(fireCompJson).not.toContain('XF/T3019')
    expect(fireCompJson).not.toContain('大型商业综合体消防管理规则')
    expect(fireCompJson).not.toContain('规则（）应急消')
    expect(fireLectureBlock(fireCompLectures, 650, 'GB 50166-2019').text).toContain('2020-03-01')
    expect(fireCompJson).not.toContain('施工与验收标准')
    expect(fireLectureBlock(fireCompLectures, 790, 'GB 51251-2017').text).toContain('GB 51251-2017')
    expect(fireCompJson).not.toContain('GB51521')
    expect(fireLectureBlock(fireCompLectures, 786, 'XF 139-2009').text).toContain('175')
    expect(fireCompJson).toContain('XF 95-2015')
    expect(fireCompJson).toContain('石油化工企业设计防火标准')
    expect(fireCompJson).not.toContain('《石油企业设计防火标准》')
    expect(fireCompJson).toContain('注册消防工程师继续教育实施办法')
    expect(fireCompJson).toContain('GB 46034-2025')
    expect(fireCompJson).toContain('GB 35181-2025')

    expect(fireLectureBlock(fireCaseLectures, 923, 'GB 40248-2026').text).toContain('2027-04-01')
    expect(fireLectureBlock(fireCaseLectures, 962, '未经消防救援机构许可').text).toContain('承诺内容不符')
    expect(fireCaseJson).not.toContain('公众聚集场所未经消防安全检查')
    expect(fireLectureBlock(fireCaseLectures, 962, '其他物品的场所与居住场所设置在同一建筑物内').text).toContain(
      '不符合消防技术标准',
    )
    expect(fireLectureBlock(fireCaseLectures, 962, '应急管理部令第23号').text).toContain('2027-01-01')
    expect(fireCaseJson).not.toContain('消防设施维护保养检测机构未在经其维护保养')
    expect(fireLectureBlock(fireCaseLectures, 958, 'GB 50151-2021').text).toContain('2021-10-01')
    expect(fireLectureBlock(fireCaseLectures, 959, '令第5号').text).toContain('2021-08-01')
    expect(fireLectureBlock(fireCaseLectures, 939, 'TSG 23-2021').text).toContain('2024年第1号修改单')
    expect(fireLectureBlock(fireCaseLectures, 942, '市场监督管理部门').text).toContain('应急〔2019〕88号')
    expect(fireLectureBlock(fireCaseLectures, 902, 'GB 50016-2014（2018年版）').text).toContain('建筑分类')
  })
})
