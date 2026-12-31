import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateLecturePack } from '../lib/lecturePackLoader'
import { normalizeLineEndingsToLfBytes, validateManifest, validateSubjectPack } from '../lib/packLoader'

const DATA_DIR = path.resolve(__dirname, '../../public/data')
const PUBLIC_DIR = path.resolve(__dirname, '../../public')

describe('question bank and manifest integrity', () => {
  it('matches SHA-256, LF line endings, counts, years, schema, and answer invariants across all packs', () => {
    const manifestPath = path.join(DATA_DIR, 'manifest.json')
    const manifestBytes = fs.readFileSync(manifestPath)
    expect(manifestBytes.includes(0x0d), 'manifest.json must use LF line endings').toBe(false)
    const manifest = validateManifest(JSON.parse(manifestBytes.toString('utf-8')))

    const orphanSummary: Record<string, number> = {}

    for (const subject of manifest.subjects) {
      const packRel = subject.file.replace(/^data\//, '')
      const packPath = path.join(DATA_DIR, packRel)
      const rawBytes = fs.readFileSync(packPath)
      expect(rawBytes.includes(0x0d), `${subject.code} must use LF line endings on disk`).toBe(false)
      const normalizedBytes = normalizeLineEndingsToLfBytes(rawBytes)
      const actualSha = crypto.createHash('sha256').update(normalizedBytes).digest('hex').slice(0, 12)
      expect(actualSha, `${subject.code} SHA mismatch`).toBe(subject.sha)

      const pack = validateSubjectPack(JSON.parse(rawBytes.toString('utf-8')), subject)

      const kpMap = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
      expect(kpMap.size).toBe(pack.knowledgePoints.length)

      const seenQuestionIds = new Set<number>()
      const usedKpIds = new Set<number>()
      const yearSet = new Set<string>()

      for (const q of pack.questions) {
        expect(seenQuestionIds.has(q.id), `duplicate question id ${q.id}`).toBe(false)
        seenQuestionIds.add(q.id)
        yearSet.add(q.year)
        expect(subject.years).toContain(q.year)
        expect(q.stem.trim().length).toBeGreaterThan(0)
        expect(q.explanation.trim().length).toBeGreaterThan(0)

        const optIds = new Set(q.options.map((o) => o.id))
        expect(optIds.size, `duplicate option id in question ${q.id}`).toBe(q.options.length)
        for (const opt of q.options) {
          expect(opt.text.trim().length, `empty option text in ${q.id}:${opt.id}`).toBeGreaterThan(0)
        }

        for (const ansId of q.correctOptionIds) {
          expect(optIds.has(ansId), `invalid answer ${ansId} in question ${q.id}`).toBe(true)
        }
        if (q.acceptedAnswerSets) {
          for (const altSet of q.acceptedAnswerSets) {
            expect(altSet.length).toBeGreaterThan(0)
            for (const ansId of altSet) {
              expect(optIds.has(ansId), `invalid alt answer ${ansId} in ${q.id}`).toBe(true)
            }
          }
        }

        for (const kpId of q.kpIds) {
          expect(kpMap.has(kpId), `missing kpId ${kpId} in question ${q.id}`).toBe(true)
          usedKpIds.add(kpId)
        }

        const assetPaths = [
          ...(q.imagePaths ?? []),
          ...(q.explanationImagePaths ?? []),
          ...q.options.map((opt) => opt.imagePath).filter((p): p is string => Boolean(p)),
        ]
        for (const relPath of assetPaths) {
          const cleanRel = relPath.replace(/^\.\//, '')
          const absImg = path.resolve(PUBLIC_DIR, cleanRel)
          expect(
            absImg.startsWith(PUBLIC_DIR + path.sep),
            `image path ${relPath} escapes public dir in question ${q.id}`,
          ).toBe(true)
          expect(
            fs.existsSync(absImg) && fs.statSync(absImg).isFile(),
            `missing image file ${relPath} in question ${q.id}`,
          ).toBe(true)
        }
      }

      for (const y of subject.years) {
        expect(yearSet.has(y), `missing year ${y} in ${subject.code}`).toBe(true)
      }

      const orphans = pack.knowledgePoints.filter((kp) => !usedKpIds.has(kp.id))
      orphanSummary[subject.code] = orphans.length
    }

    // Track known unreferenced KPs from 2026 lecture syllabus so regressions are caught immediately
    expect(orphanSummary).toEqual({
      fire_technical: 5,
      fire_comprehensive: 4,
      fire_case: 12,
      other_safety: 8,
    })
  })

  it('enforces strict content integrity: cross-subject unique keys, answer counts, isolated substantive issues, and no missing-table/truncated defects', () => {
    const manifestPath = path.resolve(process.cwd(), 'public/data/manifest.json')
    const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')))
    const seenCanonical = new Set<number>()
    const seenSourceKeys = new Set<string>()

    for (const sub of manifest.subjects) {
      const packPath = path.resolve(process.cwd(), 'public', sub.file)
      const pack = validateSubjectPack(JSON.parse(fs.readFileSync(packPath, 'utf-8')), sub)
      const kpIds = new Set(pack.knowledgePoints.map((kp) => kp.id))

      for (const q of pack.questions) {
        expect(seenCanonical.has(q.canonicalId), `duplicate canonicalId ${q.canonicalId}`).toBe(false)
        seenCanonical.add(q.canonicalId)
        expect(seenSourceKeys.has(q.sourceKey), `duplicate sourceKey ${q.sourceKey}`).toBe(false)
        seenSourceKeys.add(q.sourceKey)

        if (q.type === 'single_choice') {
          expect(q.correctOptionIds.length, `single_choice ${q.id} answer count`).toBe(1)
        } else if (q.type === 'multiple_choice') {
          expect(q.correctOptionIds.length, `multiple_choice ${q.id} answer count`).toBeGreaterThanOrEqual(2)
          expect(q.correctOptionIds.length).toBeLessThanOrEqual(q.options.length)
        } else if (q.type === 'indefinite_choice') {
          expect(q.correctOptionIds.length, `indefinite_choice ${q.id} answer count`).toBeGreaterThanOrEqual(1)
          expect(q.correctOptionIds.length).toBeLessThanOrEqual(q.options.length)
        } else {
          expect(q.options.length, `short_answer ${q.id} options`).toBe(0)
          expect(q.correctOptionIds.length, `short_answer ${q.id} correctOptionIds`).toBe(0)
          expect(q.referenceAnswer?.trim().length ?? 0, `short_answer ${q.id} referenceAnswer`).toBeGreaterThan(0)
          if (q.rubric && q.rubric.length > 0 && typeof q.maxScore === 'number') {
            const sum = q.rubric.reduce((acc, item) => acc + item.score, 0)
            expect(Math.abs(sum - q.maxScore), `short_answer ${q.id} rubric sum vs maxScore`).toBeLessThan(1e-6)
          }
        }

        for (const kpId of q.kpIds) {
          expect(kpIds.has(kpId), `orphan kpId ${kpId} in question ${q.id}`).toBe(true)
        }

        if (q.notice?.level === 'substantive_issue') {
          expect(q.isolated, `substantive_issue question ${q.id} must be isolated`).toBe(true)
        }

        const mentionsMissingTable = /(见下表|见下列表|如下表|根据下表|根据下列表|从下表|依据下表)/.test(q.explanation)
        if (mentionsMissingTable && !q.explanation.includes('| --- |')) {
          const hasFallback = Boolean(
            q.notice ||
            (q.imagePaths && q.imagePaths.length > 0) ||
            (q.explanationImagePaths && q.explanationImagePaths.length > 0),
          )
          expect(hasFallback, `question ${q.id} references table without table/image/notice`).toBe(true)
        }

        expect(q.stem.trim().endsWith('('), `question ${q.id} stem truncated at '('`).toBe(false)
      }
    }
  })

  it('guards deep-audit source fixes and limits unresolved notices to historical-standard cases', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const packs = new Map<string, ReturnType<typeof validateSubjectPack>>()
    for (const subject of manifest.subjects) {
      const pack = validateSubjectPack(
        JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'public', subject.file), 'utf-8')),
        subject,
      )
      packs.set(subject.code, pack)
    }

    const technical = new Map(packs.get('fire_technical')!.questions.map((q) => [q.id, q]))
    const comprehensive = new Map(packs.get('fire_comprehensive')!.questions.map((q) => [q.id, q]))

    expect(technical.get(902804)?.stem).toContain('L/(min·m²)')
    expect(technical.get(902867)?.stem).toContain('0.16m²/m³')
    expect(technical.get(902877)?.stem).toContain('最大为（）m²')
    expect(technical.get(902893)?.options.find((o) => o.id === 'D')?.text).toBe('15')
    expect(technical.get(902894)?.stem).toContain('4000m²')
    expect(technical.get(902894)?.explanation).toContain('36m³')
    expect(technical.get(902899)?.options.find((o) => o.id === 'D')?.text).toBe('干式系统')
    expect(technical.get(902900)?.stem).toContain('保护面积应为（）m²')
    expect(technical.get(903126)?.options.find((o) => o.id === 'B')?.text).toContain('(min·m²)')

    expect(comprehensive.get(903170)?.stem).toContain('3200m²')
    expect(comprehensive.get(903178)?.options.find((o) => o.id === 'D')?.text).toBe('演练的最佳顺序建议')
    expect(comprehensive.get(903179)?.stem).toContain('950m²')
    expect(comprehensive.get(903211)?.stem).toContain('20000m²')
    expect(comprehensive.get(903211)?.options.find((o) => o.id === 'D')?.text).toContain('75m²')
    expect(comprehensive.get(903212)?.stem).toContain('2000m²')
    expect(comprehensive.get(903444)?.stem).toContain('3500m²')
    expect(comprehensive.get(903516)?.explanation).toContain('GFC是钢质防火窗')
    expect(comprehensive.get(903409)?.explanation).toContain('既有公共建筑改造')
    expect(comprehensive.get(903614)?.explanation).toContain('自发热食品')
    expect(comprehensive.get(903502)?.explanation).toContain('PHYM')
    expect(comprehensive.get(903639)?.explanation).toContain('吹烟测试')

    const bannedFragments = [
      /m\s+[23](?:[。；，]|$)/,
      /不符合的950m是/,
      /m家标准/,
      /建议2，950m 2/,
      /开口面积为75m²2/,
      /^选项为\d+L\/s。$/,
      /^A：产生火灾报警声$/,
    ]
    for (const pack of packs.values()) {
      for (const q of pack.questions) {
        expect(q.explanation.trim(), `${pack.subject.code} ${q.id} explanation suffix`).not.toMatch(/[，,；;、：:]$/)
        const texts = [q.stem, q.explanation, ...q.options.map((o) => o.text)]
        for (const fragment of bannedFragments) {
          expect(
            texts.some((text) => fragment.test(text)),
            `${pack.subject.code} ${q.id}`,
          ).toBe(false)
        }
      }
    }

    const allQuestions = [...technical.values(), ...comprehensive.values()]
    expect(
      allQuestions
        .filter((q) => q.notice?.level === 'verification_pending')
        .map((q) => q.id)
        .sort((a, b) => a - b),
    ).toEqual([
      902667, 902675, 902677, 902684, 902697, 902709, 902729, 902731, 902738, 902742, 902751, 902754, 902765, 902787,
      902789, 902790, 902798, 902801, 902803, 902806, 902812, 902818, 902821, 902824, 902828, 902845, 902848, 902854,
      902885, 902886, 902888, 902889, 902892, 902896, 902940, 902944, 902947, 902952, 902967, 902973, 902975, 902990,
      902991, 903022, 903047, 903079, 903080, 903090, 903138, 903147, 903166, 903172, 903190, 903192, 903193, 903194,
      903198, 903199, 903202, 903203, 903206, 903207, 903217, 903220, 903224, 903229, 903233, 903234, 903237, 903240,
      903243, 903248, 903249, 903250, 903251, 903256, 903259, 903262, 903263, 903265, 903269, 903271, 903272, 903286,
      903288, 903289, 903293, 903297, 903300, 903305, 903306, 903313, 903321, 903339, 903344, 903350, 903354, 903355,
      903357, 903358, 903377, 903383, 903385, 903390, 903395, 903403, 903407, 903436, 903439, 903442, 903444, 903470,
      903516, 903517, 903521, 903523, 903526, 903527, 903528, 903543, 903558, 903559, 903611, 903622, 903667, 903678,
      903732, 903741, 903746, 903751, 903772, 903796, 903805, 903825, 903826, 903854, 903855, 903858,
    ])
    expect(technical.get(902773)?.notice).toBeUndefined()
    expect(technical.get(902939)?.notice).toBeUndefined()
    expect(comprehensive.get(903242)?.notice).toBeUndefined()
    expect(technical.get(903756)?.notice?.level).toBe('source_pending')
    expect(comprehensive.get(903353)?.notice?.level).toBe('source_pending')
  })

  it('keeps visible notice hints for flagged legal-verification questions without isolating them', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const byId = new Map<number, { id: number; isolated?: boolean; notice?: { label?: string; detail?: string } }>()
    for (const subject of manifest.subjects) {
      const packPath = path.join(DATA_DIR, subject.file.replace(/^data\//, ''))
      const pack = JSON.parse(fs.readFileSync(packPath, 'utf-8')) as {
        questions: Array<{ id: number; isolated?: boolean; notice?: { label?: string; detail?: string } }>
      }
      for (const q of pack.questions) byId.set(q.id, q)
    }
    const flaggedIds = [911231, 903521, 903772, 903250, 903470, 910188, 902952, 902697, 903528, 911090, 911129, 911281]
    for (const id of flaggedIds) {
      const q = byId.get(id)
      expect(q, `question ${id} should exist`).toBeDefined()
      expect(q?.notice?.label?.trim(), `question ${id} notice label`).toBeTruthy()
      expect(q?.notice?.detail?.trim(), `question ${id} notice detail`).toBeTruthy()
      expect(q?.isolated, `question ${id} should stay eligible and rely on its notice`).not.toBe(true)
    }
  })

  it('keeps README question bank baseline counts synchronized with manifest.json', () => {
    const manifestPath = path.join(DATA_DIR, 'manifest.json')
    const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')))
    const readmeText = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf-8')

    for (const sub of manifest.subjects) {
      const isolatedCount = sub.questionCount - sub.eligibleCount
      const lecturePack = JSON.parse(fs.readFileSync(path.resolve(PUBLIC_DIR, sub.lectureFile!), 'utf-8')) as {
        lectures: unknown[]
      }
      const lectureCount = lecturePack.lectures.length
      const escapedName = sub.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      expect(readmeText, `README.md missing synced summary for ${sub.code}`).toMatch(
        new RegExp(
          `《${escapedName}》（${sub.questionCount} 题，${sub.eligibleCount} 可出题 / ${isolatedCount} 题隔离，[^。；》]*?${sub.kpCount}[^。；》]*?(?:知识点\\/考点|考点总数)[^。；》]*?精讲讲次 ${lectureCount} 讲`,
        ),
      )
    }
  })

  it('keeps README aggregate question bank, image, lecture, table and example counts synchronized', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const readmeText = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf-8')
    const imagePaths = new Set<string>()
    let questionTotal = 0
    let lectureTotal = 0
    let tableTotal = 0
    let exampleTotal = 0

    for (const subject of manifest.subjects) {
      const packRel = subject.file.replace(/^data\//, '')
      const pack = JSON.parse(fs.readFileSync(path.join(DATA_DIR, packRel), 'utf-8')) as {
        questions: Array<{
          imagePaths?: string[]
          explanationImagePaths?: string[]
          options: Array<{ imagePath?: string }>
        }>
        caseMaterials?: Array<{ imagePaths?: string[] }>
      }
      questionTotal += pack.questions.length
      for (const question of pack.questions) {
        for (const rel of question.imagePaths ?? []) imagePaths.add(rel)
        for (const rel of question.explanationImagePaths ?? []) imagePaths.add(rel)
        for (const option of question.options) {
          if (option.imagePath) imagePaths.add(option.imagePath)
        }
      }
      for (const material of pack.caseMaterials ?? []) {
        for (const rel of material.imagePaths ?? []) imagePaths.add(rel)
      }
      if (subject.lectureFile) {
        const lecturePack = JSON.parse(
          fs.readFileSync(path.resolve(PUBLIC_DIR, subject.lectureFile.replace(/^\.\//, '')), 'utf-8'),
        ) as { lectures: Array<{ sections: Array<{ blocks: Array<{ kind: string }> }> }> }
        lectureTotal += lecturePack.lectures.length
        for (const lecture of lecturePack.lectures) {
          for (const section of lecture.sections) {
            for (const block of section.blocks) {
              if (block.kind === 'table') tableTotal += 1
              if (block.kind === 'example') exampleTotal += 1
            }
          }
        }
      }
    }

    expect(questionTotal).toBe(1751)
    expect(imagePaths.size).toBe(135)
    expect(lectureTotal).toBe(348)
    expect(tableTotal).toBe(872)
    // 原有 823 道 + 将 23 处题干/选项/答案连续 text 块转换为 example 块（去重后结构化表格 912-40=872）
    expect(exampleTotal).toBe(846)
    expect(readmeText).toContain(`${questionTotal.toLocaleString('en-US')} 题`)
    expect(readmeText).toContain(`${imagePaths.size} 张配图`)
    expect(readmeText).toContain(`${lectureTotal} 讲`)
    expect(readmeText).toContain(`${tableTotal} 张结构化表格`)
    expect(readmeText).toContain(`${exampleTotal} 道随堂例题`)
  })

  it('verifies 2026 lecture packs SHA/LF/schema and pinpoint question lectureRef linkage', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const packs = new Map<string, ReturnType<typeof validateSubjectPack>>()

    for (const sub of manifest.subjects) {
      if (!sub.lectureFile) {
        expect(['fire_technical', 'fire_comprehensive', 'fire_case']).not.toContain(sub.code)
        expect(sub.lectureSha).toBeUndefined()
        continue
      }
      expect(sub.lectureSha, `${sub.code} missing lectureSha`).toBeTruthy()
      const lecPath = path.resolve(PUBLIC_DIR, sub.lectureFile!.replace(/^\.\//, ''))
      const rawBytes = fs.readFileSync(lecPath)
      expect(rawBytes.includes(0x0d), `${sub.lectureFile} must use LF line endings`).toBe(false)
      const actualSha = crypto
        .createHash('sha256')
        .update(normalizeLineEndingsToLfBytes(rawBytes))
        .digest('hex')
        .slice(0, 12)
      expect(actualSha, `${sub.code} lectureSha mismatch`).toBe(sub.lectureSha)

      const lecturePack = validateLecturePack(JSON.parse(rawBytes.toString('utf-8')), sub.code)
      const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.resolve(PUBLIC_DIR, sub.file), 'utf-8')), sub)
      packs.set(sub.code, pack)

      const lectureByKpId = new Map(lecturePack.lectures.map((l) => [l.kpId, l]))
      const kps2026 = pack.knowledgePoints.filter((kp) => kp.group === '2026教材精讲班')
      expect(lectureByKpId.size).toBe(kps2026.length)
      for (const kp of kps2026) {
        expect(lectureByKpId.has(kp.id), `missing lecture entry for kp ${kp.id}`).toBe(true)
        expect(kp.chapter?.trim().length ?? 0).toBeGreaterThan(0)
      }

      // No leftover scattered 高频专题 group
      expect(pack.knowledgePoints.some((kp) => kp.group === '高频专题')).toBe(false)

      for (const q of pack.questions) {
        const primaryKp = pack.knowledgePoints.find((kp) => kp.id === q.kpIds[0])
        if (primaryKp?.group === '2026教材精讲班') {
          expect(q.lectureRef, `2026 lecture question ${q.id} missing lectureRef`).toBeDefined()
          const lec = lectureByKpId.get(q.lectureRef!.kpId)
          expect(lec, `question ${q.id} lectureRef kpId missing from lecture pack`).toBeDefined()
          if (q.lectureRef!.sectionId) {
            expect(
              lec!.sections.some((s) => s.id === q.lectureRef!.sectionId),
              `question ${q.id} invalid sectionId ${q.lectureRef!.sectionId}`,
            ).toBe(true)
          }
        } else {
          expect(q.lectureRef, `supplement question ${q.id} should not carry lectureRef`).toBeUndefined()
        }
      }
    }

    // Lock key remapped questions to prevent regression to pre-audit scrambled 2021-2025 mappings
    const tech = new Map(packs.get('fire_technical')!.questions.map((q) => [q.id, q]))
    const comp = new Map(packs.get('fire_comprehensive')!.questions.map((q) => [q.id, q]))
    const fc = new Map(packs.get('fire_case')!.questions.map((q) => [q.id, q]))

    expect(tech.get(902676)?.kpIds).toEqual([552])
    expect(tech.get(902676)?.lectureRef?.page).toBe(294)
    expect(tech.get(902680)?.kpIds).toEqual([740])
    expect(tech.get(902680)?.lectureRef?.page).toBe(345)
    expect(tech.get(903066)?.kpIds).toEqual([687])
    expect(tech.get(903671)?.kpIds).toEqual([704])
    expect(tech.get(903671)?.lectureRef?.page).toBe(95)
    expect(
      packs.get('fire_technical')!.knowledgePoints.find((kp) => kp.code === 'fire_technical.lecture2026.lesson097')
        ?.title,
    ).toBe('第97讲 消防应急照明和疏散指示系统的分类、组成、工作原理及产品性能要求')

    expect(comp.get(903171)?.kpIds).toEqual([601])
    expect(comp.get(903171)?.lectureRef?.page).toBe(340)
    expect(comp.get(903571)?.kpIds).toEqual([765])
    expect(comp.get(903571)?.lectureRef?.page).toBe(71)
    expect(comp.get(903772)?.kpIds).toEqual([628])
    expect(comp.get(903772)?.lectureRef?.page).toBe(22)

    expect(tech.get(903077)?.options.find((o) => o.id === 'A')?.text).toContain('B1级')
    expect(JSON.stringify(tech.get(903077))).not.toMatch(/Br级/)
    for (const sub of manifest.subjects) {
      if (!sub.lectureFile) continue
      const lecRaw = fs.readFileSync(path.resolve(PUBLIC_DIR, sub.lectureFile.replace(/^\.\//, '')), 'utf-8')
      expect(lecRaw, `${sub.lectureFile} should not contain 粉尘尘`).not.toMatch(/粉尘尘/)
    }

    expect(fc.get(910025)?.kpIds[0]).toBe(901)
    expect(fc.get(910025)?.lectureRef?.page).toBe(6)
    expect(fc.get(910155)?.kpIds).toContain(961)
    expect(fc.get(910197)?.lectureRef?.matchType).toBe('verbatim')
    expect(fc.get(910244)?.lectureRef?.matchType).toBe('verbatim')
  })

  it('guards deep-audit stem/polarity, corpus-typo and lecture-example parity fixes', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const packs = new Map<string, ReturnType<typeof validateSubjectPack>>()
    const lecturePacks = new Map<string, ReturnType<typeof validateLecturePack>>()
    for (const subject of manifest.subjects) {
      packs.set(
        subject.code,
        validateSubjectPack(JSON.parse(fs.readFileSync(path.resolve(PUBLIC_DIR, subject.file), 'utf-8')), subject),
      )
      lecturePacks.set(
        subject.code,
        validateLecturePack(
          JSON.parse(fs.readFileSync(path.resolve(PUBLIC_DIR, subject.lectureFile!), 'utf-8')),
          subject.code,
        ),
      )
    }
    const technical = new Map(packs.get('fire_technical')!.questions.map((q) => [q.id, q]))
    const comprehensive = new Map(packs.get('fire_comprehensive')!.questions.map((q) => [q.id, q]))
    const findLinkedText = (code: string, questionId: number) => {
      for (const lecture of lecturePacks.get(code)!.lectures) {
        for (const section of lecture.sections) {
          for (const block of section.blocks) {
            if (block.linkedQuestionId === questionId) return block.text
          }
        }
      }
      return undefined
    }

    expect(technical.get(903118)?.stem).toContain('自带蓄电池供电方式的集中控制型系统')
    expect(technical.get(903152)?.stem).toContain('某营业厅设置了机械排烟系统')
    expect(comprehensive.get(903398)?.stem).toContain('自动喷水灭火系统')
    expect(comprehensive.get(903398)?.stem).toContain('经验收合格后')
    expect(comprehensive.get(903398)?.stem).toContain('可以排除的原因是')
    expect(comprehensive.get(903467)?.stem).toContain('消防安全管理规定')
    expect(comprehensive.get(903467)?.stem).toContain('公安部令第61号')
    expect(comprehensive.get(903481)?.stem).toContain('化工厂')
    expect(comprehensive.get(903481)?.explanation).toContain('大于5人')
    expect(comprehensive.get(903481)?.explanation).toContain('大于30人')
    expect(comprehensive.get(903481)?.explanation).toContain('大于15人')
    expect(technical.get(903045)?.stem).not.toContain('要求门')
    expect(technical.get(902695)?.stem).not.toContain('消防火栓')
    expect(technical.get(902695)?.stem).toContain('消火栓设置')
    expect(comprehensive.get(903551)?.stem).toContain('雨淋报警阀')
    expect(comprehensive.get(903551)?.stem).not.toContain('雨淋报警器')
    expect(comprehensive.get(903235)?.stem).not.toContain('观众厅A')
    expect(findLinkedText('fire_comprehensive', 903235)).toContain('某电影院观众厅设有150个固定座位')

    expect(comprehensive.get(903657)?.stem).toContain('符合现行国家标准的有')
    const lecture903657 = findLinkedText('fire_comprehensive', 903657)!
    expect(lecture903657.split('\n')[0]).toContain('符合现行国家标准的有')
    expect(lecture903657.split('\n')[0]).not.toContain('不符合现行国家标准的有')

    for (const [questionId, optionId] of [
      [910052, 'C'],
      [910052, 'E'],
      [910053, 'E'],
      [910057, 'B'],
      [910145, 'D'],
      [910146, 'E'],
      [910147, 'E'],
      [910108, 'D'],
    ] as const) {
      const question = packs.get('fire_case')!.questions.find((q) => q.id === questionId)!
      const lectureText = findLinkedText('fire_case', questionId)!
      const option = question.options.find((o) => o.id === optionId)!
      expect(lectureText, `lecture option ${questionId}:${optionId}`).toContain(option.text)
    }
    expect(
      packs
        .get('fire_case')!
        .questions.find((q) => q.id === 910057)
        ?.options.find((o) => o.id === 'B')?.text,
    ).toBe('采用自动启动方式测试')
    expect(findLinkedText('fire_comprehensive', 903261)!.split('\n')[0]).toContain('不符合现行国家标准')
    expect(findLinkedText('fire_comprehensive', 903256)!.split('\n')[0]).toContain('不属于王某应当履行的职责')
    expect(findLinkedText('other_safety', 911266)).toBe('5.简述液化气气瓶间安全检查表的主要内容。')
  })

  it('keeps lecture image reference totals and README 1,775 figure synchronized', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const readmeText = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf-8')
    const perSubject: Record<string, number> = {}
    let total = 0
    for (const subject of manifest.subjects) {
      const lecturePack = JSON.parse(fs.readFileSync(path.resolve(PUBLIC_DIR, subject.lectureFile!), 'utf-8')) as {
        lectures: Array<{ sections: Array<{ blocks: Array<{ imagePaths?: string[] }> }> }>
      }
      let refs = 0
      for (const lecture of lecturePack.lectures) {
        for (const section of lecture.sections) {
          for (const block of section.blocks) refs += block.imagePaths?.length ?? 0
        }
      }
      perSubject[subject.code] = refs
      total += refs
    }
    expect(perSubject).toEqual({
      fire_technical: 703,
      fire_comprehensive: 526,
      fire_case: 360,
      other_safety: 186,
    })
    expect(total).toBe(1775)
    expect(readmeText).toContain('1,775 处离线讲义配图')
  })
})
