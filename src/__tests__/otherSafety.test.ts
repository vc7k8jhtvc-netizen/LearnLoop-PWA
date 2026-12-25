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
    expect(lecturePack.lectures[0]).toMatchObject({
      lessonNo: 0,
      title: '第0-4讲 科目导学（一）',
      chapter: '导学 · 科目导学',
      pageStart: 1,
      pageEnd: 5,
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
    expect(tables).toHaveLength(11)
    expect(examples).toHaveLength(91)
    expect(examples.every((block) => block.text.includes('【答案】'))).toBe(true)
    expect(examples.filter((block) => block.linkedQuestionId !== undefined)).toHaveLength(9)
    expect(lectureRaw).not.toMatch(/中中级级|注注册册|安安全全|颜颜色色|有有限限空空间间/)

    const colorTable = tables.find((block) => block.page === 21)?.table
    expect(colorTable?.rows.some((row) => row.cells.some((cell) => cell.text === '黄色'))).toBe(true)
    expect(colorTable?.rows.some((row) => row.cells.some((cell) => cell.text.includes('传递注意、警告的信息')))).toBe(
      true,
    )
    const voltageTable = tables.find((block) => block.page === 181)?.table
    expect(voltageTable?.rows[1].cells.map((cell) => cell.text)).toEqual([
      '距离',
      '1.7',
      '2.0',
      '2.5',
      '4.0',
      '5.0',
      '6.0',
    ])

    const linkedBlocks = blocks.filter((block) => block.linkedQuestionId !== undefined)
    expect(linkedBlocks).toHaveLength(53)
    expect(new Set(linkedBlocks.map((block) => block.linkedQuestionId)).size).toBe(53)
    expect(pack.questions.every((question) => question.lectureRef)).toBe(true)
    expect(pack.questions.every((question) => question.lectureRef?.sectionTitle)).toBe(true)
    expect(pack.questions.filter((question) => question.lectureRef?.matchType === 'verbatim')).toHaveLength(53)
    expect(pack.questions.filter((question) => question.lectureRef?.matchType === 'topic')).toHaveLength(251)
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
    expect(byKey.get('other-safety|2022-11|Q27-S3')?.referenceAnswer).toContain('防毒防窒息')
    expect(byKey.get('other-safety|2022-11|Q27-S3')?.referenceAnswer).not.toContain('室息')
    expect(byKey.get('other-safety|2026|Q28-S1')?.rubric?.[1].text).not.toContain('607.5 L')

    const questionRaw = fs.readFileSync(path.join(PUBLIC_DIR, subject.file), 'utf-8')
    expect(questionRaw).not.toMatch(/泄露|操怍|满定要求|做为|辩识|签定|没备|泄涌|室息/)
    const lectureRaw = fs.readFileSync(path.join(PUBLIC_DIR, subject.lectureFile!), 'utf-8')
    expect(lectureRaw).not.toMatch(/泄露|饺链|谋油|注事|如结剂|应应急|TGS21|成化车间|过氯乙酸|跺与|室息/)

    const dustTable = blocks.find((block) => block.kind === 'table' && block.page === 51)?.table
    expect(dustTable?.rows.map((row) => row.cells.map((cell) => cell.text))).toEqual([
      ['设备形式', '爆炸性气体', '爆炸性粉尘'],
      ['隔爆型', 'd', 't'],
      ['本质安全型', 'i', 'iD'],
      ['浇封型', 'm', 'mD'],
      ['正压型', 'p', 'pD'],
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
    const permitTable = blocks.find((block) => block.kind === 'table' && block.page === 151)?.table
    expect(permitTable?.rows[0].cells.map((cell) => cell.text)).toEqual(['发证机关', '企业类型'])
    expect(
      permitTable?.rows.some((row) => row.cells.some((cell) => cell.text === '省、自治区、直辖市的煤监机构')),
    ).toBe(true)
    const colorTable = blocks.find((block) => block.kind === 'table' && block.page === 23)?.table
    expect(colorTable?.rows[0].cells.map((cell) => cell.text)).toEqual(['管道名称', '基本识别色'])
  })
})
