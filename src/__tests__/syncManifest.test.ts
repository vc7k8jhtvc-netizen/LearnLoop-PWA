import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SubjectPack } from '../types'

const ROOT_DIR = path.resolve(__dirname, '../..')
const SCRIPT_PATH = path.join(ROOT_DIR, 'scripts/sync-manifest.mjs')
const tempDirs: string[] = []

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learnloop-sync-manifest-'))
  tempDirs.push(dir)
  return dir
}

function runScript(args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT_PATH, ...args], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, stdout, stderr: '' }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string }
    return { ok: false, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

function makeSamplePack(overrides?: Partial<SubjectPack>): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-11-30',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026', '2025'],
    knowledgePoints: [
      {
        id: 1,
        code: 'kp.1',
        title: '考点一',
        kind: 'section',
        group: '2026教材精讲班',
        sourceTitle: '测试讲义',
        pageStart: 1,
        pageEnd: 2,
      },
    ],
    questions: [
      {
        id: 101,
        canonicalId: 101,
        sourceKey: 'ft|2026|1',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年真题 第1题',
        type: 'single_choice',
        stem: '关于消防设定的说法，正确的是（ ）。',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '参考解析正文',
        kpIds: [1],
      },
      {
        id: 102,
        canonicalId: 102,
        sourceKey: 'ft|2025|1',
        year: '2025',
        questionNo: 1,
        sourceLabel: '2025年真题 第1题',
        type: 'multiple_choice',
        stem: '下列做法正确的有（ ）。',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
          { id: 'C', text: '选项C' },
        ],
        correctOptionIds: ['A', 'B'],
        explanation: '参考解析正文',
        kpIds: [1],
      },
    ],
    ...overrides,
  }
}

describe('scripts/sync-manifest.mjs', () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes --check against repository public/data', () => {
    const res = runScript(['--check'])
    expect(res.ok, res.stderr).toBe(true)
    expect(res.stdout).toContain('[fire_technical]')
    expect(res.stdout).toContain('[fire_comprehensive]')
  })

  it('blocks placeholder explanations and truncated stems before writing any data file', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const pack = makeSamplePack()
    pack.questions[0] = { ...pack.questions[0], explanation: '暂无解析' }
    const packBytes = Buffer.from(JSON.stringify(pack, null, 2) + '\n')
    const packPath = path.join(dataDir, 'fire_technical.json')
    const manifestPath = path.join(dataDir, 'manifest.json')
    fs.writeFileSync(packPath, packBytes)
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          subjects: [
            {
              code: 'fire_technical',
              name: '消防安全技术实务',
              shortName: '技术实务',
              exam: '一级注册消防工程师',
              file: 'data/fire_technical.json',
              sha: '000000000000',
              questionCount: 2,
              eligibleCount: 2,
              kpCount: 1,
              years: ['2026', '2025'],
            },
          ],
        },
        null,
        2,
      ) + '\n',
    )

    const res = runScript(['--write', '--data-dir', dataDir, '--public-dir', tmp])
    expect(res.ok).toBe(false)
    expect(res.stderr).toContain('题库质量门禁失败')
    expect(res.stderr).toContain('占位解析 1 题')
    expect(fs.readFileSync(packPath)).toEqual(packBytes)
  })

  it('validates every input before writing normalized files', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir)
    const pack = makeSamplePack()
    const first = path.join(dataDir, 'first.json')
    const second = path.join(dataDir, 'second.json')
    const manifestPath = path.join(dataDir, 'manifest.json')
    const bytes = Buffer.from(JSON.stringify(pack, null, 2).replace(/\n/g, '\r\n'))
    const corrupt = Buffer.concat([bytes, Buffer.from([0xff])])
    fs.writeFileSync(first, bytes)
    fs.writeFileSync(second, corrupt)
    const subjects = [first, second].map((file, idx) => ({
      ...pack.subject,
      code: idx === 0 ? pack.subject.code : `${pack.subject.code}_2`,
      file: 'data/' + path.basename(file),
    }))
    const originalManifest = JSON.stringify({ schemaVersion: 1, subjects })
    fs.writeFileSync(manifestPath, originalManifest)

    const result = runScript(['--write', '--data-dir', dataDir, '--public-dir', tmp])
    expect(result.ok).toBe(false)
    expect(result.stderr).toMatch(/UTF-8/)
    expect(fs.readFileSync(first)).toEqual(bytes)
    expect(fs.readFileSync(second)).toEqual(corrupt)
    expect(fs.readFileSync(manifestPath, 'utf-8')).toBe(originalManifest)
  })

  it('detects CRLF & drifted manifest in --check, fixes with --write, and stays idempotent on repeat --write', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })

    const packLf = JSON.stringify(makeSamplePack(), null, 2) + '\n'
    const packCrlf = packLf.replace(/\n/g, '\r\r\n')
    const packPath = path.join(dataDir, 'fire_technical.json')
    fs.writeFileSync(packPath, packCrlf, 'utf-8')

    const manifestPath = path.join(dataDir, 'manifest.json')
    const staleManifest =
      JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: '2020-01-01',
          subjects: [
            {
              code: 'fire_technical',
              name: '消防安全技术实务',
              shortName: '技术实务',
              exam: '一级注册消防工程师',
              file: 'data/fire_technical.json',
              sha: '000000000000',
              questionCount: 999,
              eligibleCount: 999,
              kpCount: 999,
              years: ['2025'],
            },
          ],
        },
        null,
        2,
      ) + '\n'
    fs.writeFileSync(manifestPath, staleManifest.replace(/\n/g, '\r\n'), 'utf-8')

    const initialCheck = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(initialCheck.ok).toBe(false)

    const writeRes = runScript(['--write', '--data-dir', dataDir, '--public-dir', tmp])
    expect(writeRes.ok, writeRes.stderr).toBe(true)

    const fixedPackBytes = fs.readFileSync(packPath)
    expect(fixedPackBytes.includes(0x0d)).toBe(false)
    const expectedSha = crypto.createHash('sha256').update(fixedPackBytes).digest('hex').slice(0, 12)

    const fixedManifestBytes = fs.readFileSync(manifestPath)
    expect(fixedManifestBytes.includes(0x0d)).toBe(false)
    const fixedManifest = JSON.parse(fixedManifestBytes.toString('utf-8'))
    expect(fixedManifest.subjects[0]).toMatchObject({
      sha: expectedSha,
      questionCount: 2,
      eligibleCount: 2,
      kpCount: 1,
      years: ['2026', '2025'],
    })

    const secondCheck = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(secondCheck.ok, secondCheck.stderr).toBe(true)

    const repeatWrite = runScript(['--write', '--data-dir', dataDir, '--public-dir', tmp])
    expect(repeatWrite.ok, repeatWrite.stderr).toBe(true)
    expect(repeatWrite.stdout).toContain('无文件变更')
    expect(fs.readFileSync(manifestPath).equals(fixedManifestBytes)).toBe(true)
  })

  it('rejects missing image files, non-isolated substantive issues, duplicate canonicalId, and duplicate correctOptionIds', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })

    const basePack = makeSamplePack()
    const manifestObj = {
      schemaVersion: 1,
      updatedAt: '2026-11-30',
      subjects: [
        {
          code: 'fire_technical',
          name: '消防安全技术实务',
          shortName: '技术实务',
          exam: '一级注册消防工程师',
          file: 'data/fire_technical.json',
          sha: '000000000000',
          questionCount: 2,
          eligibleCount: 2,
          kpCount: 1,
          years: ['2026', '2025'],
        },
      ],
    }

    // 1) Missing image file
    const missingImgPack = makeSamplePack()
    missingImgPack.questions[0] = {
      ...missingImgPack.questions[0],
      imagePaths: ['./data/images/missing.webp'],
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(missingImgPack, null, 2) + '\n')
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifestObj, null, 2) + '\n')
    const missingImgRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(missingImgRes.ok).toBe(false)
    expect(missingImgRes.stderr).toContain('题图文件不存在')

    // 1a) Existing stem image with generic fallback alt is a hard error
    fs.mkdirSync(path.join(tmp, 'data', 'images'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'data', 'images', 'stem.jpg'), 'image')
    const genericStemAltPack = makeSamplePack()
    genericStemAltPack.questions[0] = {
      ...genericStemAltPack.questions[0],
      imagePaths: ['data/images/stem.jpg'],
      imageAltTexts: ['题图 1'],
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(genericStemAltPack, null, 2) + '\n')
    const genericStemAltRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(genericStemAltRes.ok).toBe(false)
    expect(genericStemAltRes.stderr).toContain('题图缺少具体替代文本')

    // 1b) Missing explanation image file
    const missingExpImgPack = makeSamplePack()
    missingExpImgPack.questions[0] = {
      ...missingExpImgPack.questions[0],
      explanationImagePaths: ['data/images/missing_exp.jpg'],
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(missingExpImgPack, null, 2) + '\n')
    const missingExpImgRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(missingExpImgRes.ok).toBe(false)
    expect(missingExpImgRes.stderr).toContain('解析配图文件不存在')

    // 1c) Pure-image explanation without specific alt is a hard error
    fs.writeFileSync(path.join(tmp, 'data', 'images', 'exp.jpg'), 'image')
    const missingExpAltPack = makeSamplePack()
    missingExpAltPack.questions[0] = {
      ...missingExpAltPack.questions[0],
      explanation: '详见下方原卷解析图示/对照表。',
      explanationImagePaths: ['data/images/exp.jpg'],
      explanationImageAltTexts: ['解析配图 1'],
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(missingExpAltPack, null, 2) + '\n')
    const missingExpAltRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(missingExpAltRes.ok).toBe(false)
    expect(missingExpAltRes.stderr).toContain('纯图解析缺少具体替代文本')

    // 2) substantive_issue without isolated: true
    const unisolatedPack = makeSamplePack()
    unisolatedPack.questions[0] = {
      ...unisolatedPack.questions[0],
      notice: { level: 'substantive_issue', label: '原题争议', detail: '缺条件' },
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(unisolatedPack, null, 2) + '\n')
    const unisolatedRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(unisolatedRes.ok).toBe(false)
    expect(unisolatedRes.stderr).toContain('isolated: true')

    // 3) Duplicate canonicalId
    const dupCanonicalPack = makeSamplePack({
      questions: [basePack.questions[0], { ...basePack.questions[1], canonicalId: 101 }],
    })
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(dupCanonicalPack, null, 2) + '\n')
    const dupRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(dupRes.ok).toBe(false)
    expect(dupRes.stderr).toContain('canonicalId')

    // 4) Duplicate correctOptionIds
    const dupCorrectPack = makeSamplePack()
    dupCorrectPack.questions[1] = {
      ...dupCorrectPack.questions[1],
      correctOptionIds: ['A', 'a'],
    }
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(dupCorrectPack, null, 2) + '\n')
    const dupCorrectRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(dupCorrectRes.ok).toBe(false)
    expect(dupCorrectRes.stderr).toContain('重复答案')
  })

  it('blocks fullwidth truncation and placeholder explanations while keeping orphan KPs non-blocking', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })

    const warnPack = makeSamplePack({
      knowledgePoints: [
        {
          id: 1,
          code: 'kp.1',
          title: '考点一',
          kind: 'section',
          group: '2026教材精讲班',
          sourceTitle: '测试讲义',
          pageStart: 1,
          pageEnd: 2,
        },
        {
          id: 2,
          code: 'kp.2',
          title: '孤立考点',
          kind: 'section',
          group: '2026教材精讲班',
          sourceTitle: '测试讲义',
          pageStart: 3,
          pageEnd: 4,
        },
      ],
    })
    warnPack.questions[0].stem = '某建筑耐火等级判定如下（'
    warnPack.questions[1].explanation = '暂无解析'

    const packText = JSON.stringify(warnPack, null, 2) + '\n'
    const packSha = crypto.createHash('sha256').update(packText).digest('hex').slice(0, 12)
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), packText)
    fs.writeFileSync(
      path.join(dataDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: '2026-11-30',
          subjects: [
            {
              code: 'fire_technical',
              name: '消防安全技术实务',
              shortName: '技术实务',
              exam: '一级注册消防工程师',
              file: 'data/fire_technical.json',
              sha: packSha,
              questionCount: 2,
              eligibleCount: 2,
              kpCount: 2,
              years: ['2026', '2025'],
            },
          ],
        },
        null,
        2,
      ) + '\n',
    )

    const res = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(res.ok).toBe(false)
    expect(res.stderr).toContain('中文全角截断 1 题')
    expect(res.stderr).toContain('占位解析 1 题')
    expect(res.stderr).not.toContain('孤立考点 1 个')
  })

  it('strips UTF-8 BOM on --write and rejects invalid examConfig or lecture pack fields', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const pack = makeSamplePack()
    const packText = JSON.stringify(pack, null, 2) + '\n'
    const bomBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(packText, 'utf-8')])
    const packPath = path.join(dataDir, 'fire_technical.json')
    fs.writeFileSync(packPath, bomBytes)

    const manifestBase = {
      schemaVersion: 1,
      updatedAt: '2026-12-20',
      subjects: [
        {
          code: 'fire_technical',
          name: '消防安全技术实务',
          shortName: '技术实务',
          exam: '一级注册消防工程师',
          file: 'data/fire_technical.json',
          sha: '000000000000',
          questionCount: 2,
          eligibleCount: 2,
          kpCount: 1,
          years: ['2026', '2025'],
        },
      ],
    }
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifestBase, null, 2) + '\n')

    const writeRes = runScript(['--write', '--data-dir', dataDir, '--public-dir', tmp])
    expect(writeRes.ok, writeRes.stderr).toBe(true)
    const stripped = fs.readFileSync(packPath)
    expect(stripped.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false)

    // Invalid examConfig rejected
    const badExamConfig = {
      ...manifestBase,
      subjects: [{ ...manifestBase.subjects[0], examConfig: { fullScore: 0, durationSec: 100, paperSummary: 'bad' } }],
    }
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(badExamConfig, null, 2) + '\n')
    const examRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(examRes.ok).toBe(false)
    expect(examRes.stderr).toContain('examConfig')

    // Invalid lecture pack missing sourceTitle rejected
    const withLecture = {
      ...manifestBase,
      subjects: [
        {
          ...manifestBase.subjects[0],
          sha: crypto.createHash('sha256').update(stripped).digest('hex').slice(0, 12),
          lectureFile: 'data/fire_technical_lectures.json',
          lectureSha: '000000000000',
        },
      ],
    }
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(withLecture, null, 2) + '\n')
    fs.writeFileSync(
      path.join(dataDir, 'fire_technical_lectures.json'),
      JSON.stringify({
        schemaVersion: 1,
        subjectCode: 'fire_technical',
        lectures: [
          {
            kpId: 1,
            title: '第一讲',
            sections: [{ id: 's1', blocks: [] }],
          },
        ],
      }),
    )
    const lectureRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(lectureRes.ok).toBe(false)
    expect(lectureRes.stderr).toContain('讲义包格式无效')
  })

  it('rejects notice-answer conflicts, malformed acceptedAnswerSets, and duplicate question ids across subjects', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const manifestBase = {
      schemaVersion: 1,
      updatedAt: '2026-11-30',
      subjects: [
        {
          code: 'fire_technical',
          name: '消防安全技术实务',
          shortName: '技术实务',
          exam: '一级注册消防工程师',
          file: 'data/fire_technical.json',
          sha: '000000000000',
          questionCount: 2,
          eligibleCount: 2,
          kpCount: 1,
          years: ['2026', '2025'],
        },
      ],
    }
    const writePack = (pack: SubjectPack) => {
      fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(pack, null, 2) + '\n')
      fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifestBase, null, 2) + '\n')
    }

    const noticeConflict = makeSamplePack()
    noticeConflict.questions[0] = {
      ...noticeConflict.questions[0],
      notice: { level: 'verification_pending', label: '规范已更新', detail: '按现行规范答案应为B。' },
    }
    writePack(noticeConflict)
    const noticeRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(noticeRes.ok).toBe(false)
    expect(noticeRes.stderr).toContain('notice 明确推荐答案')

    const badAccepted = makeSamplePack()
    badAccepted.questions[0] = { ...badAccepted.questions[0], acceptedAnswerSets: [['A'], ['A']] }
    writePack(badAccepted)
    const acceptedRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(acceptedRes.ok).toBe(false)
    expect(acceptedRes.stderr).toContain('重复备选答案集合')

    const emptyAccepted = makeSamplePack()
    emptyAccepted.questions[0] = { ...emptyAccepted.questions[0], acceptedAnswerSets: [] }
    writePack(emptyAccepted)
    const emptyAcceptedRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(emptyAcceptedRes.ok).toBe(false)
    expect(emptyAcceptedRes.stderr).toContain('必须为非空数组')

    const first = makeSamplePack()
    const second = makeSamplePack({
      subject: {
        code: 'other_safety',
        name: '安全生产专业实务（其他安全）',
        shortName: '其他安全',
        exam: '中级注册安全工程师',
      },
      questions: [
        {
          ...makeSamplePack().questions[0],
          canonicalId: 201,
          sourceKey: 'os|2026|1',
        },
        {
          ...makeSamplePack().questions[1],
          id: 202,
          canonicalId: 202,
          sourceKey: 'os|2025|1',
        },
      ],
    })
    fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(first, null, 2) + '\n')
    fs.writeFileSync(path.join(dataDir, 'other_safety.json'), JSON.stringify(second, null, 2) + '\n')
    fs.writeFileSync(
      path.join(dataDir, 'manifest.json'),
      JSON.stringify(
        {
          ...manifestBase,
          subjects: [
            manifestBase.subjects[0],
            {
              ...manifestBase.subjects[0],
              code: 'other_safety',
              name: '安全生产专业实务（其他安全）',
              shortName: '其他安全',
              exam: '中级注册安全工程师',
              file: 'data/other_safety.json',
            },
          ],
        },
        null,
        2,
      ) + '\n',
    )
    const duplicateRes = runScript(['--check', '--data-dir', dataDir, '--public-dir', tmp])
    expect(duplicateRes.ok).toBe(false)
    expect(duplicateRes.stderr).toContain('重复题目 id 101')
  })
})
