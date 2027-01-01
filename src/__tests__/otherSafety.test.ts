import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildMockExamQuestions } from '../lib/mockExamBuilder'
import { validateLecturePack } from '../lib/lecturePackLoader'
import { validateManifest, validateSubjectPack } from '../lib/packLoader'
import { getQuestionMaxScore } from '../lib/scoring'

const DATA_DIR = path.resolve(__dirname, '../../public/data')
const PUBLIC_DIR = path.resolve(__dirname, '../../public')

describe('other safety real question pack', () => {
  it('imports 8 papers, 304 questions, 32 case materials, 100 knowledge points, and 55 verified images', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')
    expect(subject).toBeTruthy()
    expect(subject).toMatchObject({
      name: '安全生产专业实务（其他安全）',
      shortName: '其他安全',
      exam: '中级注册安全工程师',
      file: 'data/other_safety.json',
      questionCount: 304,
      eligibleCount: 304,
      kpCount: 100,
      lectureFile: 'data/other_safety_lectures.json',
      examConfig: {
        fullScore: 100,
        durationSec: 9000,
        mockPolicy: 'other_safety_100',
      },
    })

    const pack = validateSubjectPack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject!.file), 'utf-8')),
      subject!,
    )
    expect(pack.caseMaterials).toHaveLength(32)
    expect(pack.knowledgePoints).toHaveLength(100)
    expect(pack.knowledgePoints.filter((kp) => kp.group === '2026教材精讲班')).toHaveLength(79)
    expect(pack.knowledgePoints.filter((kp) => kp.group !== '2026教材精讲班')).toHaveLength(21)
    expect(pack.questions).toHaveLength(304)

    const byPaper = new Map<string, typeof pack.questions>()
    for (const q of pack.questions) {
      const paper = q.sourceKey.split('|')[1]
      const list = byPaper.get(paper) ?? []
      list.push(q)
      byPaper.set(paper, list)
    }
    expect(Array.from(byPaper.keys()).sort()).toEqual(
      ['2020', '2021', '2022-10', '2022-11', '2023', '2024', '2025', '2026'].sort(),
    )
    for (const [paper, questions] of byPaper) {
      expect(questions, paper).toHaveLength(38)
      expect(
        questions.filter((q) => q.type === 'single_choice'),
        paper,
      ).toHaveLength(20)
      expect(
        questions.filter((q) => q.type === 'indefinite_choice'),
        paper,
      ).toHaveLength(5)
      expect(
        questions.filter((q) => q.type === 'short_answer'),
        paper,
      ).toHaveLength(13)
      expect(
        questions.reduce((sum, q) => sum + getQuestionMaxScore(q), 0),
        paper,
      ).toBe(100)
    }

    let imageCount = 0
    const assertImage = (relPath: string) => {
      imageCount += 1
      expect(fs.existsSync(path.join(PUBLIC_DIR, relPath)), relPath).toBe(true)
    }
    for (const cm of pack.caseMaterials ?? []) {
      for (const img of cm.imagePaths ?? []) assertImage(img)
    }
    for (const q of pack.questions) {
      for (const img of q.imagePaths ?? []) assertImage(img)
      for (const img of q.explanationImagePaths ?? []) assertImage(img)
      for (const opt of q.options) {
        if (opt.imagePath) assertImage(opt.imagePath)
      }
    }
    expect(imageCount).toBe(55)
  })

  it('validates 79 lectures, 11 structured tables, 91 examples, and complete question anchors', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    expect(subject.lectureFile).toBe('data/other_safety_lectures.json')
    expect(subject.lectureSha).toMatch(/^[0-9a-f]{12}$/)

    const lectureRaw = fs.readFileSync(path.join(PUBLIC_DIR, subject.lectureFile!), 'utf-8')
    const lecturePack = validateLecturePack(JSON.parse(lectureRaw), 'other_safety')
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)

    expect(lecturePack.sourceTitle).toContain('其他安全')
    expect(lecturePack.lectures).toHaveLength(79)
    expect(lecturePack.lectures.filter((lecture) => lecture.lessonNo > 0)).toHaveLength(76)
    expect(lecturePack.lectures.slice(0, 3).map((lecture) => lecture.title)).toEqual([
      '第0-2讲 科目导学（三）',
      '第0-3讲 科目导学（二）',
      '第0-4讲 科目导学（一）',
    ])
    expect(lecturePack.lectures[0]).toMatchObject({
      kpId: 2001,
      lessonNo: 0,
      title: '第0-2讲 科目导学（三）',
      chapter: '导学 · 科目导学',
      pageStart: 9,
      pageEnd: 14,
    })
    expect(lecturePack.lectures[3].title).toBe('第01讲 机械安全技术（一）')
    expect(lecturePack.lectures.at(-1)?.title).toBe('第76讲 超纲及示例类考点分析（八）')
    expect(Math.min(...lecturePack.lectures.map((lecture) => lecture.pageStart))).toBe(1)
    expect(Math.max(...lecturePack.lectures.map((lecture) => lecture.pageEnd))).toBe(227)

    const sections = lecturePack.lectures.flatMap((lecture) => lecture.sections)
    const blocks = sections.flatMap((section) => section.blocks)
    const tables = blocks.filter((block) => block.kind === 'table')
    const examples = blocks.filter((block) => block.kind === 'example')
    expect(sections).toHaveLength(120)
    expect(tables).toHaveLength(22)
    expect(examples).toHaveLength(91)
    expect(examples.every((block) => block.text.includes('【答案】'))).toBe(true)
    expect(examples.filter((block) => block.linkedQuestionId !== undefined)).toHaveLength(7)

    const discLecture = lecturePack.lectures.find((lecture) => lecture.kpId === 2020)!
    const discBlocks = discLecture.sections[0].blocks
    const discTypesBlock = discBlocks.find(
      (block) => block.kind === 'text' && block.text.includes('爆破片按照失效方式及材料分为'),
    )!
    expect(discTypesBlock.imagePaths).toEqual(['./data/images/other_safety/lecture_p064_1.webp'])
    expect(discTypesBlock.imageAltTexts?.[0]).toContain('正拱型')
    const discTableBlock = discBlocks.find((block) => block.kind === 'table')!
    expect(discTableBlock.page).toBe(64)
    expect(discTableBlock.table?.rows).toHaveLength(4)
    expect(discTableBlock.text).toContain('| 反拱型 | 凸面朝向高压侧 | 抗疲劳、无碎片、禁液体介质 |')
    const discExamples = discBlocks.filter((block) => block.kind === 'example')
    expect(discExamples).toHaveLength(2)
    expect(discExamples[0].imagePaths).toEqual(['./data/images/other_safety/lecture_p064_3.webp'])
    expect(discExamples[1].imagePaths).toEqual(['./data/images/other_safety/lecture_p065_1.webp'])
    for (const example of discExamples) {
      expect(example.imageAltTexts?.[0]?.trim().length ?? 0).toBeGreaterThan(10)
      expect(example.text).not.toContain('未附图示')
      expect(example.text).toContain('凹面朝向高压侧')
      expect(example.text).toContain('凸面朝向高压侧')
    }
    for (const rel of [
      'data/images/other_safety/lecture_p064_1.webp',
      'data/images/other_safety/lecture_p064_3.webp',
      'data/images/other_safety/lecture_p065_1.webp',
    ]) {
      expect(fs.existsSync(path.join(PUBLIC_DIR, rel)), rel).toBe(true)
    }
    expect(lectureRaw).not.toMatch(/中中级级|注注册册|安安全全|颜颜色色|有有限限空空间间/)
    expect(lectureRaw).not.toContain('GB/T 33000）')
    expect(lectureRaw).not.toContain('规范GB/T 33000《')
    expect(lectureRaw).toContain('GB/T 33000-2025')

    const colorTable = tables.find((block) => block.page === 21)?.table
    expect(colorTable?.rows.some((row) => row.cells.some((cell) => cell.text === '黄色'))).toBe(true)
    expect(colorTable?.rows.some((row) => row.cells.some((cell) => cell.text.includes('传递注意、警告的信息')))).toBe(
      true,
    )
    const voltageTable = tables.find((block) => block.page === 181)?.table
    expect(voltageTable?.rows[1].cells.map((cell) => cell.text)).toEqual([
      '距离/m',
      '1.7',
      '2.0',
      '2.5',
      '4.0',
      '5.0',
      '6.0',
    ])

    const linkedBlocks = blocks.filter((block) => block.linkedQuestionId !== undefined)
    expect(linkedBlocks).toHaveLength(51)
    expect(new Set(linkedBlocks.map((block) => block.linkedQuestionId)).size).toBe(51)
    expect(pack.questions.every((question) => question.lectureRef)).toBe(true)
    expect(pack.questions.every((question) => question.lectureRef?.sectionTitle)).toBe(true)
    expect(pack.questions.filter((question) => question.lectureRef?.matchType === 'verbatim')).toHaveLength(51)
    expect(pack.questions.filter((question) => question.lectureRef?.matchType === 'topic')).toHaveLength(253)
    const lectureKpById = new Map(
      pack.knowledgePoints.filter((kp) => kp.group === '2026教材精讲班').map((kp) => [kp.id, kp]),
    )
    for (const question of pack.questions) {
      expect(lectureKpById.has(question.kpIds[0])).toBe(true)
      expect(question.lectureRef?.kpId).toBe(question.kpIds[0])
    }
  })

  it('keeps embedded case subquestions on the lecture that contains the case', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const lecturePack = validateLecturePack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.lectureFile!), 'utf-8')),
      'other_safety',
    )
    const normalize = (value: string) => value.replace(/[^0-9A-Za-z\u4e00-\u9fff]+/g, '').toLowerCase()
    const lectureById = new Map(lecturePack.lectures.map((lecture) => [lecture.kpId, lecture]))
    const lectureText = new Map(
      lecturePack.lectures.map((lecture) => [
        lecture.kpId,
        normalize(lecture.sections.flatMap((section) => section.blocks.map((block) => block.text)).join('')),
      ]),
    )
    const caseGroups = new Map<string, typeof pack.questions>()
    for (const question of pack.questions) {
      if (!question.caseId) continue
      const group = caseGroups.get(question.caseId) ?? []
      group.push(question)
      caseGroups.set(question.caseId, group)
    }

    const strongCases: string[] = []
    for (const [caseId, group] of caseGroups) {
      let bestHits = 0
      for (const lecture of lecturePack.lectures) {
        const text = lectureText.get(lecture.kpId) ?? ''
        const hits = new Set(
          group
            .filter((question) => {
              const stem = normalize(question.stem)
              return stem.length >= 8 && text.includes(stem)
            })
            .map((question) => question.id),
        ).size
        bestHits = Math.max(bestHits, hits)
      }
      if (bestHits >= 2 && bestHits * 2 >= group.length) strongCases.push(caseId)
    }

    expect(strongCases).toHaveLength(12)
    for (const caseId of strongCases) {
      const group = caseGroups.get(caseId)!
      const kpIds = new Set(group.map((question) => question.lectureRef?.kpId))
      expect(kpIds.size, caseId).toBe(1)
      const kpId = [...kpIds][0]!
      const lecture = lectureById.get(kpId)!
      const lectureTextNormalized = lectureText.get(kpId) ?? ''
      const blocks = lecture.sections.flatMap((section) => section.blocks)
      for (const question of group) {
        const ref = question.lectureRef!
        expect(ref.sectionTitle, question.sourceKey).toBeTruthy()
        const stem = normalize(question.stem)
        if (stem.length >= 8 && lectureTextNormalized.includes(stem)) {
          expect(ref.matchType, question.sourceKey).toBe('verbatim')
          expect(
            blocks.some((block) => block.page === ref.page && block.linkedQuestionId === question.id),
            question.sourceKey,
          ).toBe(true)
        }
      }
    }

    const case2023Q28 = pack.questions.filter((question) => question.caseId === '2023-C4')
    expect(new Set(case2023Q28.map((question) => question.lectureRef?.kpId))).toEqual(new Set([2079]))
  })

  it('keeps repaired formulas, balanced punctuation, and specific option image alt text', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const byKey = new Map(pack.questions.map((question) => [question.sourceKey, question]))

    const q9 = byKey.get('other-safety|2022-10|Q9')!
    expect(q9.stem).toContain('R_N')
    expect(q9.stem).toContain('R_E')
    expect(q9.stem).toContain('R_P')
    expect(q9.options.find((option) => option.id === 'B')?.text).toContain('R_E')
    expect(q9.explanation).toContain('U_P ≈ R_E /（R_E + R_N）× U')

    const q15 = byKey.get('other-safety|2022-11|Q15')!
    expect(q15.stem).toContain('T_ci')
    expect(q15.stem).toContain('10⁻²')
    expect(q15.stem).toContain('C_i')

    const q28s1 = byKey.get('other-safety|2026|Q28-S1')!
    expect(q28s1.referenceAnswer).toContain('（D_L·M）/（S·D）')
    expect(q28s1.referenceAnswer).not.toContain('607.5 L')
    expect(q28s1.explanation).toContain('（D_L·M）/（S·D）')
    expect(q28s1.explanation).not.toContain('607.5 L')

    const q27s4 = byKey.get('other-safety|2023|Q27-S4')!
    expect(q27s4.referenceAnswer).not.toContain('设备设备')
    expect(q27s4.explanation).not.toContain('设备设备')

    const q2020q5 = byKey.get('other-safety|2020|Q5')!
    const optionAlts = q2020q5.options.map((option) => option.imageAltText?.trim() ?? '')
    expect(optionAlts.every((alt) => alt.length >= 12)).toBe(true)
    expect(new Set(optionAlts).size).toBe(4)
    expect(optionAlts.every((alt) => !/^选项\s*[A-D]/.test(alt))).toBe(true)

    for (const question of pack.questions) {
      for (const [open, close] of [
        ['（', '）'],
        ['(', ')'],
        ['《', '》'],
        ['【', '】'],
      ] as const) {
        expect(question.stem.split(open).length, `${question.sourceKey} ${open}`).toBe(
          question.stem.split(close).length,
        )
      }
    }
  })

  it('builds both balanced and weak-first 100-point mock exams with the exact paper structure', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const stats = new Map()

    for (const strategy of ['balanced', 'weak_first'] as const) {
      const picked = buildMockExamQuestions(pack.questions, stats, {
        strategy,
        seed: `other-safety-${strategy}`,
        policy: 'other_safety_100',
        fullScore: 100,
      })
      expect(picked).toHaveLength(38)
      expect(picked.filter((q) => q.type === 'single_choice')).toHaveLength(20)
      expect(picked.filter((q) => q.type === 'indefinite_choice')).toHaveLength(5)
      expect(picked.filter((q) => q.type === 'short_answer')).toHaveLength(13)
      expect(new Set(picked.filter((q) => q.type === 'indefinite_choice').map((q) => q.caseId)).size).toBe(1)
      expect(new Set(picked.filter((q) => q.type === 'short_answer').map((q) => q.caseId)).size).toBe(3)
      expect(picked.reduce((sum, q) => sum + getQuestionMaxScore(q), 0)).toBe(100)
    }
  })

  it('keeps QA-corrected text, explanations, formulas, and lecture tables', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const lecturePack = validateLecturePack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.lectureFile!), 'utf-8')),
      'other_safety',
    )
    const byKey = new Map(pack.questions.map((question) => [question.sourceKey, question]))
    const blocks = lecturePack.lectures.flatMap((lecture) => lecture.sections.flatMap((section) => section.blocks))

    expect(byKey.get('other-safety|2026|Q20')?.explanation).toContain('过于纠结')
    expect(byKey.get('other-safety|2026|Q20')?.explanation).not.toContain('过意纠结')
    expect(byKey.get('other-safety|2026|Q16')?.explanation).toContain('选项ABC错误')
    expect(byKey.get('other-safety|2024|Q16')?.explanation).toContain('选项D正确')
    expect(byKey.get('other-safety|2024|Q18')?.explanation).not.toContain('非危险品')
    expect(byKey.get('other-safety|2024|Q18')?.options.find((option) => option.id === 'C')?.text).toBe(
      '盐酸与氨水隔开储存',
    )
    expect(byKey.get('other-safety|2023|Q13')?.options.find((option) => option.id === 'B')?.text).toContain('溶解乙炔')
    expect(byKey.get('other-safety|2023|Q11')?.options.find((option) => option.id === 'C')?.text).toContain('满足要求')
    expect(byKey.get('other-safety|2021|Q18')?.explanation).toContain('对振动敏感性小')
    expect(byKey.get('other-safety|2022-11|Q25')?.explanation).toContain('阻燃工作服（用于')
    expect(byKey.get('other-safety|2022-11|Q28-S4')?.referenceAnswer).toContain('（7）现场设置安全标志')
    expect(byKey.get('other-safety|2022-11|Q27-S3')?.referenceAnswer).toContain('防毒、防窒息')
    expect(byKey.get('other-safety|2022-11|Q27-S3')?.referenceAnswer).not.toContain('室息')
    expect(byKey.get('other-safety|2026|Q28-S1')?.rubric?.[1].text).not.toContain('607.5 L')

    const questionRaw = fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')
    expect(questionRaw).not.toMatch(
      /泄露|操怍|满定要求|做为|辩识|签定|没备|泄涌|室息|可可用作|接接触电压|GB 24274-2019/,
    )
    const lectureRaw = fs.readFileSync(path.join(PUBLIC_DIR, subject.lectureFile!), 'utf-8')
    expect(lectureRaw).not.toMatch(
      /泄露|饺链|谋油|注事|如结剂|应应急|TGS21|成化车间|过氯乙酸|跺与|室息|课设立|表象为|显味剂|撤离疏散权力|情况E|简单S|设备外E壳|实际上上述|考察|25Kg|。。|42002\/3|A=10CV2\/3/,
    )

    const dustTable = blocks.find((block) => block.kind === 'table' && block.page === 51)?.table
    expect(dustTable?.rows.map((row) => row.cells.map((cell) => cell.text))).toEqual([
      ['设备形式', '爆炸性气体', '爆炸性粉尘'],
      ['隔爆型', 'd', 't'],
      ['本质安全型', 'i', 'i'],
      ['浇封型', 'm', 'm'],
      ['正压型', 'p', 'p'],
    ])
    const dutyTable = blocks.find((block) => block.kind === 'table' && block.page === 121)?.table
    expect(dutyTable?.rows[0].isHeader).toBe(true)
    expect(dutyTable?.rows[0].cells.map((cell) => cell.text)).toEqual([
      '生产经营单位主要负责人的职责',
      '安全生产管理人员的职责',
    ])
    expect(
      dutyTable?.rows.some((row) =>
        row.cells.some((cell) => cell.text === '组织制定并实施本单位的生产安全事故应急救援预案'),
      ),
    ).toBe(true)
    expect(
      dutyTable?.rows.some((row) =>
        row.cells.some((cell) => cell.text === '建立健全并落实本单位全员安全生产责任制，加强安全生产标准化建设'),
      ),
    ).toBe(true)
    expect(
      dutyTable?.rows.some((row) =>
        row.cells.some((cell) => cell.text === '组织开展危险源辨识和评估，督促落实本单位重大危险源的安全管理措施'),
      ),
    ).toBe(true)
    const permitTable = blocks.find((block) => block.kind === 'table' && block.page === 151)?.table
    expect(permitTable?.rows[0].cells.map((cell) => cell.text)).toEqual(['发证机关', '企业类型'])
    expect(
      permitTable?.rows.some((row) =>
        row.cells.some((cell) => cell.text === '省、自治区、直辖市设立的煤矿安全监察机构（现为矿山安全监察机构）'),
      ),
    ).toBe(true)
    const colorTable = blocks.find((block) => block.kind === 'table' && block.page === 23)?.table
    expect(colorTable?.rows[0].cells.map((cell) => cell.text)).toEqual(['管道名称', '基本识别色'])

    const burstTable = blocks.find((block) => block.kind === 'table' && block.page === 68)?.table
    expect(burstTable?.rows).toHaveLength(6)
    expect(burstTable?.rows.some((row) => row.cells.some((cell) => cell.text.includes('停工120d')))).toBe(true)

    const cylinderTable = blocks.find((block) => block.kind === 'table' && block.page === 78)?.table
    expect(cylinderTable?.rows.some((row) => row.cells.some((cell) => cell.text.includes('火烧痕迹')))).toBe(true)

    const coTable = blocks.find((block) => block.kind === 'table' && block.page === 138)?.table
    expect(coTable?.rows.some((row) => row.cells.some((cell) => cell.text === '富集气'))).toBe(true)
    expect(coTable?.rows.some((row) => row.cells.some((cell) => cell.text.includes('α取值1.5')))).toBe(true)
    expect(coTable?.rows[2].cells[6].text).toBe('2.0')
    expect(blocks.some((block) => block.page === 138 && block.text.includes('=73.8'))).toBe(true)

    const workPermitTable = blocks.find(
      (block) => block.kind === 'table' && block.page === 169 && block.table?.keyValue,
    )?.table
    expect(workPermitTable?.rows.some((row) => row.cells.some((cell) => cell.text === '动火审批人意见'))).toBe(true)
    expect(workPermitTable?.rows.some((row) => row.cells.some((cell) => cell.text === '2022年12月15日17时30分'))).toBe(
      true,
    )

    const highWorkTable = blocks.find(
      (block) => block.kind === 'table' && block.page === 181 && block.table?.rows.length === 3,
    )?.table
    expect(highWorkTable?.rows.map((row) => row.cells.map((cell) => cell.text))).toEqual([
      ['分类', '2m≤h≤5m', '5m<h≤15m', '15m<h≤30m', 'h>30m'],
      ['A', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'],
      ['B', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅳ'],
    ])

    const tankTable = blocks.find((block) => block.kind === 'table' && block.page === 218)?.table
    expect(tankTable?.rows.some((row) => row.cells.some((cell) => cell.text === '焦化苯'))).toBe(true)
    expect(tankTable?.rows.some((row) => row.cells.some((cell) => cell.text === '0.88t/m³'))).toBe(true)
    expect(tankTable?.rows[1].cells[5].text).toBe('1.5')
    expect(tankTable?.rows[2].cells[5].text).toBe('1.0')

    const chemicalTable = blocks.find((block) => block.kind === 'table' && block.page === 132)?.table
    expect(chemicalTable?.rows.some((row) => row.cells.some((cell) => cell.text === '二氧化硫'))).toBe(true)
    const betaTable = blocks.find(
      (block) => block.kind === 'table' && block.page === 133 && block.table?.rows.length === 8,
    )?.table
    expect(betaTable?.rows.some((row) => row.cells.some((cell) => cell.text === '异氰酸甲酯'))).toBe(true)
    const alphaTable = blocks.find(
      (block) => block.kind === 'table' && block.page === 133 && block.table?.rows.length === 6,
    )?.table
    expect(alphaTable?.rows.some((row) => row.cells.some((cell) => cell.text === '100人以上'))).toBe(true)
    const levelTable = blocks.find(
      (block) => block.kind === 'table' && block.page === 133 && block.table?.rows.length === 5,
    )?.table
    expect(levelTable?.rows.some((row) => row.cells.some((cell) => cell.text === '50≤R＜100'))).toBe(true)

    for (const lecture of lecturePack.lectures) {
      for (const section of lecture.sections) {
        section.blocks.forEach((block, index) => {
          if (!/见下表|如下表/.test(block.text)) return
          const nearby = section.blocks.slice(Math.max(0, index - 1), index + 2)
          expect(
            nearby.some((candidate) => candidate.kind === 'table'),
            block.text,
          ).toBe(true)
        })
      }
    }
  })

  it('marks obsolete or inconsistent references while leaving current-baseline questions unflagged', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const byId = new Map(pack.questions.map((question) => [question.id, question]))

    const expectedNoticeFragments: Record<number, string> = {
      911010: 'GB 30871-2022 不适用于工贸行业',
      911011: 'TSG 51-2023',
      911026: 'GB 17919-2025',
      911035: 'GB 2894-2025',
      911037: '应急管理部令第13号',
      911039: 'GB 55037-2022',
      911041: 'GB 17120-2025',
      911042: 'GB 17120-2025',
      911044: 'GB 50058-2014',
      911052: 'TSG 92-2026',
      911055: 'GB 30000.14-2013',
      911060: 'GB 2894-2025',
      911065: 'GB 14443-2025',
      911066: 'GB 14444-2025',
      911067: 'GB 14444-2025',
      911069: 'GB 46768-2025',
      911074: 'GB 6441-2025',
      911077: 'GB 51155-2016',
      911078: 'GB 17120-2025',
      911079: 'GB 12557-2024',
      911084: 'GB/T 13955-2017',
      911090: '水基型灭火剂',
      911097: 'GB 3608-2025',
      911098: 'TSG 31-2025',
      911100: 'TSG 31-2025',
      911105: 'GB 50041-2020',
      911114: 'GB 2894-2025',
      911115: 'GB 51155-2016',
      911117: 'GB 12557-2024',
      911122: 'GB 50169-2016',
      911129: 'TSG 92-2026',
      911136: 'GB 2894-2025',
      911140: 'GB 6441-2025',
      911141: 'GB 14444-2025',
      911142: 'GB 14444-2025',
      911143: '应急管理部令第10号',
      911144: '特种设备安全管理和作业人员证',
      911146: 'TSG 51-2023',
      911147: '市场监管总局令第50号',
      911149: 'TSG 31-2025',
      911150: 'GB 15603-2022',
      911153: 'GB 2894-2025',
      911154: 'GB 17120-2025',
      911159: 'GB 50257',
      911162: 'GB/T 21431-2023',
      911166: 'TSG 81-2022',
      911175: 'GB 17120-2025',
      911176: 'GBZ/T 229.3-2025',
      911177: 'GB 2894-2025',
      911180: '应急管理部令第13号',
      911184: 'GB 14444-2025',
      911185: '应急管理部令第10号',
      911191: 'GB 2894-2025',
      911192: 'GB 17120-2025',
      911193: 'GB 12557-2024',
      911195: 'GB/T 13955-2017',
      911210: 'GB 6944-2025',
      911212: 'GBZ/T 229.3-2025',
      911214: 'JGJ/T 46-2024',
      911215: 'GB 39800.1-2020',
      911220: '第77号',
      911222: 'GB 14444-2025',
      911223: 'GB 6514-2023',
      911230: 'GB 6441-2025',
      911231: 'GB 15760-2025',
      911232: 'GB 17120-2025',
      911237: 'GB 15322.3-2019',
      911242: 'TSG 51-2023',
      911243: 'GB 55034-2022',
      911245: 'GB 15605-2024',
      911247: 'GB 50161-2022',
      911248: '中华人民共和国危险化学品安全法',
      911251: 'JGJ/T 46-2024',
      911254: 'GB 19081-2025',
      911257: 'GB 30871-2022',
      911259: 'GB/T 51474-2025',
      911260: 'GB/T 51474-2025',
      911261: 'GB/T 51474-2025',
      911262: 'GB 2894-2025',
      911265: 'GB/T 33000-2025',
      911272: 'GB/T 13955-2017',
      911273: '应急管理部令第10号',
      911279: 'GB 12158-2024',
      911280: 'GB/T 6067.1-2010',
      911281: 'TSG 81-2022',
      911286: '中性线上不应装有熔断器',
      911291: 'GB 6721-2025',
      911292: '应急管理部门',
      911296: 'GB 6441-2025',
      911299: 'TSG 08-2026',
    }

    const expectedNoticeIds = [...Object.keys(expectedNoticeFragments).map(Number), 911020, 911138, 911285].sort(
      (a, b) => a - b,
    )

    expect(
      pack.questions
        .filter((question) => question.notice)
        .map((question) => question.id)
        .sort((a, b) => a - b),
    ).toEqual(expectedNoticeIds)
    for (const [rawId, fragment] of Object.entries(expectedNoticeFragments)) {
      const id = Number(rawId)
      const question = byId.get(id)
      expect(
        ['resolved_update', 'historical_only', 'verification_pending', 'answer_disputed', 'substantive_issue'],
        `question ${id} should carry a valid semantic notice`,
      ).toContain(question?.notice?.level)
      expect(question?.isolated, `question ${id} should remain visible without quarantine`).not.toBe(true)
      expect(
        `${question?.notice?.label ?? ''} ${question?.notice?.detail ?? ''}`,
        `question ${id} should identify the current legal baseline`,
      ).toContain(fragment)
    }

    for (const id of [911009, 911019, 911022, 911027, 911032, 911034, 911038, 911168, 911169, 911207]) {
      expect(byId.get(id)?.notice, `current-baseline question ${id} should not be flagged`).toBeUndefined()
    }
  })

  it('rebuilds subjective rubrics with full coverage and locks the 14 audited questions', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const byId = new Map(pack.questions.map((question) => [question.id, question]))
    const subjective = pack.questions.filter((question) => question.type === 'short_answer')
    expect(subjective).toHaveLength(104)

    const normalize = (value: string) => value.replace(/[^0-9A-Za-z\u4e00-\u9fff]/g, '')
    const isSubsequence = (candidate: string, source: string) => {
      let cursor = 0
      for (const char of source) {
        if (char === candidate[cursor]) cursor += 1
        if (cursor === candidate.length) return true
      }
      return candidate.length === 0
    }

    for (const question of subjective) {
      const rubric = question.rubric
      expect(rubric && rubric.length > 0, `${question.id} rubric should not be empty`).toBe(true)
      expect(
        rubric!.map((item) => item.id),
        `${question.id} rubric ids should be consecutive`,
      ).toEqual(rubric!.map((_, index) => `r${index + 1}`))
      const sum = rubric!.reduce((total, item) => total + item.score, 0)
      expect(sum, `${question.id} rubric sum should equal maxScore`).toBe(question.maxScore)
      for (const item of rubric!) {
        expect(item.text.trim().length, `${question.id} ${item.id} text should not be empty`).toBeGreaterThanOrEqual(2)
        expect(item.score, `${question.id} ${item.id} score`).toBeGreaterThan(0)
        expect(Number.isInteger(item.score * 2), `${question.id} ${item.id} half-point step`).toBe(true)
        expect(item.text, `${question.id} ${item.id} should not be truncated`).not.toMatch(/…|\.\.\./)
        expect(item.text, `${question.id} ${item.id} should not score meta commentary`).not.toContain('硬超纲')
        expect(item.text, `${question.id} ${item.id} should not score meta commentary`).not.toContain('了解即可')
        expect(
          isSubsequence(normalize(item.text), normalize(question.referenceAnswer ?? '')),
          `${question.id} ${item.id} should trace back to the reference answer`,
        ).toBe(true)
      }
    }

    const expectedRubrics: Record<number, { count: number; fragments: string[] }> = {
      911292: {
        count: 4,
        fragments: ['构成重大危险源', '向上风向转移', '交通管制', '喷雾水进行稀释', '应急管理部门报告'],
      },
      911147: {
        count: 4,
        fragments: ['市场监督管理部门', '事故发生单位概况', '直接经济损失', '事故调查组', '技术鉴定报告'],
      },
      911067: {
        count: 4,
        fragments: ['直接原因', '防爆工器具', '保持通风除尘系统运行', '连续检测可燃气体浓度', '消防器材'],
      },
      911187: { count: 4, fragments: ['架空敷设', '直埋（穿管）敷设', '电缆沟敷设', '0.7m', '监护人在场'] },
      911226: { count: 4, fragments: ['安全隐患', '安全出口', '甲级防火门', '不燃材料', '1.0m'] },
      911106: { count: 4, fragments: ['11.2t', '16.8t', '临界量为10t', '告知牌', '标志标识'] },
      911218: { count: 4, fragments: ['危险有害因素辨识', '未停止运行', '监护失误', '未及时清点作业工器具'] },
      911223: {
        count: 5,
        fragments: ['爆炸危险区域划分', '通风除尘系统', '电气设备防爆', '安全标志', '检查结果、问题整改和复查闭环'],
      },
      911224: { count: 4, fragments: ['地下管线资料', '不得明示或者暗示', '合格承包商', '统一协调、管理'] },
      911112: { count: 4, fragments: ['夜间作业安全交底', '审核J公司资质', '作业风险分析', '疏散出口'] },
      911216: { count: 4, fragments: ['瞬时张力检测器', '防止翻转', '纵向撕裂', '漏斗堵塞报警', '消防设施'] },
      911180: {
        count: 4,
        fragments: ['技术缺陷方面', '个人防护用品缺失', '有限空间作业审批手续', '事故应急演练不到位'],
      },
      911073: {
        count: 5,
        fragments: ['毒性物质', '负压操作', '爆炸极限范围或附近操作', '压力释放', '易燃及化学活泼物质的量和泄漏风险'],
      },
      911221: { count: 2, fragments: ['10/5000+10/5000+5/1000+100/5000+5/200+1/50+3/500=0.08<1', '不构成重大危险源'] },
    }
    for (const [rawId, expected] of Object.entries(expectedRubrics)) {
      const question = byId.get(Number(rawId))!
      expect(question.rubric, `${rawId} rebuilt rubric count`).toHaveLength(expected.count)
      const joined = question.rubric!.map((item) => item.text).join('\n')
      for (const fragment of expected.fragments) {
        expect(joined, `${rawId} rubric should cover ${fragment}`).toContain(fragment)
      }
    }
    const q221 = byId.get(911221)!
    expect(q221.rubric!.some((item) => /[+]\s*$/.test(item.text))).toBe(false)
    expect(
      q221.rubric!.filter((item) => item.text.includes('10/5000+10/5000+5/1000+100/5000+5/200+1/50+3/500=0.08<1')),
    ).toHaveLength(1)

    expect(
      byId
        .get(911034)
        ?.rubric?.map((item) => item.text)
        .join(''),
    ).toContain('伙食费2万元')
    expect(
      byId
        .get(911034)
        ?.rubric?.map((item) => item.text)
        .join(''),
    ).toContain('378万元')
    expect(
      byId
        .get(911108)
        ?.rubric?.map((item) => item.text)
        .join(''),
    ).toContain('防爆疏散指示灯')
    expect(
      byId
        .get(911217)
        ?.rubric?.map((item) => item.text)
        .join(''),
    ).toContain('抢险人员正确佩戴与事故相应的劳动防护用品')
    expect(
      byId
        .get(911064)
        ?.rubric?.map((item) => item.text)
        .join(''),
    ).toContain('面漆间清理地面漆渣，作业期间关闭了通风除尘系统构成重大事故隐患')
  })

  it('keeps repaired answers, rubrics, notices, formulas, and scenario clarifications consistent', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const subject = manifest.subjects.find((item) => item.code === 'other_safety')!
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')), subject)
    const byId = new Map(pack.questions.map((question) => [question.id, question]))

    for (const question of pack.questions) {
      const texts = [
        question.stem,
        question.referenceAnswer ?? '',
        question.explanation,
        ...question.options.map((option) => option.text),
        ...(question.rubric ?? []).map((item) => item.text),
        question.notice?.label ?? '',
        question.notice?.detail ?? '',
      ]
      for (const text of texts) {
        expect(text, `${question.id} should not expose internal field name notice`).not.toMatch(/notice/i)
      }
    }

    const q154 = byId.get(911154)!
    expect(q154.options.find((option) => option.id === 'C')?.text).toBe(
      '通常采用离合器—制动器组合结构，以提高两者间对结合的可能性',
    )
    expect(q154.correctOptionIds).toEqual(['D'])
    expect(q154.explanation).toContain('以减少二者同时结合的可能性')

    const q141 = byId.get(911141)!
    for (const fragment of [
      '（1）上下件室：非爆炸危险区域',
      '（2）前处理室：非爆炸危险区域',
      '（3）流平室：爆炸危险区域21区',
      '（4）底漆面漆室：爆炸危险区域1区',
      '（5）烘干室：爆炸危险区域1区',
      '（6）调漆室：爆炸危险区域1区',
    ]) {
      expect(q141.referenceAnswer).toContain(fragment)
    }
    expect(q141.referenceAnswer).not.toContain('应结合现行标准划分')
    expect(q141.rubric).toHaveLength(3)

    const q254 = byId.get(911254)!
    expect(q254.referenceAnswer).toContain('未采取通风除尘措施时划为21区')
    expect(q254.referenceAnswer).toContain('采取通风除尘措施防止爆炸性粉尘环境形成时可降为22区')
    expect(q254.referenceAnswer).toContain('不可靠密封形式（如人工捆扎）划为22区')
    expect(q254.referenceAnswer).toContain('软连接不能完全阻隔粉尘释放时划为22区')
    expect(q254.rubric).toHaveLength(4)

    const q245 = byId.get(911245)!
    expect(q245.explanation).toContain('泄爆口应尽可能大小均匀且对称分布，以便消除反冲力的影响')
    expect(q245.explanation).not.toContain('不能简单以对称设置消除反冲力叠加')
    expect(q245.notice?.detail).toContain('GB 15605-2024')
    expect(q245.notice?.detail).toContain('对称等面积布置不能保证泄压口同时开启和反冲力抵消')

    const q262 = byId.get(911262)!
    expect(q262.referenceAnswer).toContain('必须戴口罩')
    expect(q262.referenceAnswer).not.toContain('必须戴防尘口罩')
    expect(q262.explanation).not.toContain('必须戴防尘口罩')
    expect(q262.rubric?.map((item) => item.text).join('')).not.toContain('必须戴防尘口罩')
    expect(q262.notice?.detail).toContain('GB 2894-2025')

    const q220 = byId.get(911220)!
    for (const fragment of [
      '属于其他建设项目',
      '综合分析，形成书面报告备查',
      '自行组织审查',
      '组织对安全设施进行竣工验收',
      '第九条',
      '第十六条',
      '第二十三条',
    ]) {
      expect(q220.referenceAnswer).toContain(fragment)
    }
    const rubric220 = q220.rubric!.map((item) => item.text).join('')
    expect(rubric220).not.toContain('安全预评价')
    expect(rubric220).not.toContain('审查申请')
    expect(rubric220).not.toContain('试运行')
    expect(q220.notice?.detail).toContain('第77号')
    expect(q220.notice?.detail).toContain('普通建设项目程序')

    for (const id of [911159, 911286]) {
      const question = byId.get(id)!
      const combined = `${question.explanation}\n${question.notice?.label ?? ''}\n${question.notice?.detail ?? ''}`
      expect(combined, `${id} should explain both scenarios`).toContain('双极开关')
      expect(combined, `${id} should explain both scenarios`).toContain('中性线上不应装有熔断器')
      expect(combined, `${id} should cite GB 50257`).toContain('GB 50257')
      expect(['resolved_update', 'historical_only']).toContain(question.notice?.level)
      expect(question.isolated).not.toBe(true)
    }
    expect(byId.get(911159)?.explanation).toContain('相线和中性线上均应装熔断器和双极开关')
    expect(byId.get(911286)?.explanation).toContain('单相设备的相线和中性线上应装熔断器和双极开关')

    const q004 = byId.get(911004)!
    expect(q004.explanation).toContain('不得小于3m')
    expect(q004.explanation).not.toContain('不得小于1m')

    const q242 = byId.get(911242)!
    expect(q242.notice?.label).toBe('检查口径已更新')
    expect(q242.notice?.detail).toContain('TSG 51-2023')
    expect(q242.notice?.detail).toContain('TSG 08-2026')
    expect(q242.explanation).toContain('TSG Q5001-2009')
    const q146 = byId.get(911146)!
    expect(q146.notice?.level).toBe('resolved_update')
    expect(q146.notice?.detail).toContain('TSG 51-2023')
    expect(q146.notice?.detail).toContain('TSG 08-2026')
    expect(q146.referenceAnswer).not.toContain('TSG Q5001-2009')
    const q084 = byId.get(911084)!
    expect(q084.notice?.label).toBe('旧规范要求已删除')
    expect(q084.notice?.detail).toContain('GB/T 13955-2017')
    expect(q084.notice?.detail).toContain('告警式')

    const outdatedNoticeIds = [
      911035, 911010, 911026, 911037, 911069, 911074, 911140, 911141, 911144, 911147, 911150, 911176, 911180, 911220,
      911237, 911254, 911257, 911291, 911292, 911296, 911299,
    ]
    for (const id of outdatedNoticeIds) {
      const question = byId.get(id)!
      expect(
        ['resolved_update', 'historical_only', 'verification_pending', 'answer_disputed'],
        `${id} should carry a semantic notice`,
      ).toContain(question.notice?.level)
      expect(question.isolated, `${id} should remain visible without quarantine`).not.toBe(true)
      expect(question.notice?.detail, `${id} should state the answer was revised`).toContain('修订')
      expect(question.notice?.detail, `${id} should not claim the original wording is retained`).not.toContain(
        '保留原口径',
      )
    }
    const q248 = byId.get(911248)!
    expect(q248.notice?.detail).toContain('国务院令第851号')
    expect(q248.notice?.detail).toContain('2026-10-29')
    expect(q248.notice?.detail).toContain('中华人民共和国危险化学品安全法')

    expect(byId.get(911006)?.explanation).toContain('V²D≤0.64')
    expect(byId.get(911006)?.explanation).toContain('V²≤（0.64÷0.32），V²≤2')
    expect(byId.get(911006)?.explanation).not.toContain('V2D')
    expect(byId.get(911207)?.explanation).toContain('A=10CV^(2/3)')
    expect(byId.get(911207)?.explanation).not.toContain('CV2/3')
    expect(byId.get(911176)?.explanation).toContain('附录第三项')
    expect(byId.get(911176)?.explanation).not.toContain('第十六条第三款')

    const q185 = byId.get(911185)!
    expect(q185.stem).toContain('《工贸企业重大事故隐患判定标准》')
    expect(q185.stem).not.toContain('工贸行业重大生产安全事故隐患判定标准》2023版')
    expect(q185.referenceAnswer).toContain('《工贸企业重大事故隐患判定标准》')
    expect(q185.notice?.detail).toContain('《工贸企业重大事故隐患判定标准》')
    const q273 = byId.get(911273)!
    expect(q273.explanation).toContain('《工贸企业重大事故隐患判定标准》（应急管理部令第10号）')
    expect(q273.explanation).not.toContain('工贸行业重大生产安全事故隐患判定标准》（2023版）')

    const q244 = byId.get(911244)!
    expect(q244.explanation).not.toContain('苯类、醇类、醚类')
    expect(q244.explanation).toContain('醇类（如酒精）能与水互溶')
    expect(q244.explanation).toContain('可采用“稀释”原理用水灭火')

    const q111 = byId.get(911111)!
    for (const text of [q111.referenceAnswer, q111.explanation, q111.rubric!.map((item) => item.text).join('')]) {
      expect(text).toContain('J公司未设置监护人员')
      expect(text).not.toContain('H公司未设置监护人员')
    }
  })
})
