import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSafePackDataPath } from '../src/lib/dataContract.mjs'
import {
  resolveInsidePublicDir,
  validateAndSummarizePack,
  validateLectureBlockImages,
  validateLectureTables,
  validateLectureExampleBlocks,
} from './lib/packValidator.mjs'
import { writeFilesAtomically } from './write-files-atomically.mjs'

function getBeijingDateString(nowMs = Date.now()) {
  const d = new Date(nowMs + 8 * 3600 * 1000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function hasUtf8Bom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

function normalizeCrLfBytes(bytes, label) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch (error) {
    throw new Error(label + ' 含有非法 UTF-8 字节', { cause: error })
  }
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  if (!hasBom && !text.includes('\r')) {
    return bytes
  }
  return Buffer.from(text.replace(/\r+\n/g, '\n').replace(/\r/g, '\n'), 'utf-8')
}

function computeShortSha256(lfBytes) {
  return crypto.createHash('sha256').update(lfBytes).digest('hex').slice(0, 12)
}

function isValidLectureTableData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  if (raw.caption !== undefined && typeof raw.caption !== 'string') return false
  if (raw.keyValue !== undefined && typeof raw.keyValue !== 'boolean') return false
  if (!Array.isArray(raw.rows) || raw.rows.length === 0) return false
  for (const row of raw.rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (row.isHeader !== undefined && typeof row.isHeader !== 'boolean') return false
    if (!Array.isArray(row.cells) || row.cells.length === 0) return false
    for (const cell of row.cells) {
      if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return false
      if (typeof cell.text !== 'string') return false
      if (cell.isHeader !== undefined && typeof cell.isHeader !== 'boolean') return false
      if (cell.rowSpan !== undefined && (!Number.isInteger(cell.rowSpan) || cell.rowSpan < 1)) return false
      if (cell.colSpan !== undefined && (!Number.isInteger(cell.colSpan) || cell.colSpan < 1)) return false
    }
  }
  return true
}

const VALID_LECTURE_BLOCK_KINDS = new Set(['heading', 'text', 'table', 'example', 'note'])
const EXPECTED_SUBJECT_CODES = ['fire_technical', 'fire_comprehensive', 'fire_case', 'other_safety']

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function collectImageRefsFromPack(pack, out) {
  const add = (relPath) => {
    if (typeof relPath === 'string') out.add(relPath.replace(/^\.\//, ''))
  }
  for (const q of pack.questions ?? []) {
    for (const img of q.imagePaths ?? []) add(img)
    for (const img of q.explanationImagePaths ?? []) add(img)
    for (const option of q.options ?? []) add(option.imagePath)
  }
  for (const cm of pack.caseMaterials ?? []) {
    for (const img of cm.imagePaths ?? []) add(img)
  }
}

function collectImageRefsFromLecturePack(lecturePack, out) {
  for (const lecture of lecturePack.lectures) {
    for (const section of lecture.sections) {
      for (const block of section.blocks) {
        for (const img of block.imagePaths ?? []) {
          if (typeof img === 'string') out.add(img.replace(/^\.\//, ''))
        }
      }
    }
  }
}

function listFilesRecursive(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'Thumbs.db') continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      listFilesRecursive(fullPath, base, out)
    } else if (entry.isFile()) {
      out.push(path.relative(base, fullPath).split(path.sep).join('/'))
    }
  }
  return out
}

function arraysEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
}

function validateLecturePackLinks(lecturePack, pack, sub, publicDir) {
  if (
    !lecturePack ||
    typeof lecturePack !== 'object' ||
    lecturePack.schemaVersion !== 1 ||
    lecturePack.subjectCode !== sub.code ||
    typeof lecturePack.sourceTitle !== 'string' ||
    !Array.isArray(lecturePack.lectures) ||
    lecturePack.lectures.length === 0
  ) {
    throw new Error(`${sub.code}: 讲义包格式无效 (${sub.lectureFile})`)
  }
  const kpIdSet = new Set(pack.knowledgePoints.map((k) => k.id))
  const lectureKpMap = new Map()
  const seenPositiveLessonNos = new Set()
  let previousLessonNo = -1
  let previousIntroSuffix = -1
  let seenPositiveLesson = false
  for (const lec of lecturePack.lectures) {
    if (
      !lec ||
      !Number.isInteger(lec.kpId) ||
      lec.kpId <= 0 ||
      !kpIdSet.has(lec.kpId) ||
      typeof lec.code !== 'string' ||
      !Number.isInteger(lec.lessonNo) ||
      lec.lessonNo < 0 ||
      typeof lec.title !== 'string' ||
      typeof lec.chapter !== 'string' ||
      typeof lec.pageStart !== 'number' ||
      !Number.isFinite(lec.pageStart) ||
      typeof lec.pageEnd !== 'number' ||
      !Number.isFinite(lec.pageEnd) ||
      lec.pageStart > lec.pageEnd ||
      !Array.isArray(lec.outline) ||
      !lec.outline.every((item) => typeof item === 'string') ||
      !Array.isArray(lec.sections) ||
      lec.sections.length === 0
    ) {
      throw new Error(`${sub.code}: 讲义包存在无效或未关联考点的讲次 (kpId=${String(lec?.kpId)})`)
    }
    if (lec.lessonNo < previousLessonNo) {
      throw new Error(`${sub.code}: 讲义包讲次顺序必须按 lessonNo 递增 (kpId=${lec.kpId})`)
    }
    previousLessonNo = lec.lessonNo
    if (lec.lessonNo > 0) {
      if (seenPositiveLessonNos.has(lec.lessonNo)) {
        throw new Error(`${sub.code}: 讲义包存在重复 lessonNo ${lec.lessonNo} (kpId=${lec.kpId})`)
      }
      seenPositiveLessonNos.add(lec.lessonNo)
      seenPositiveLesson = true
    } else {
      if (seenPositiveLesson) {
        throw new Error(`${sub.code}: 导学讲次 lessonNo=0 必须排在正课之前 (kpId=${lec.kpId})`)
      }
      if (!lec.title.includes('导学') && !lec.chapter.includes('导学')) {
        throw new Error(`${sub.code}: lessonNo=0 仅允许用于导学讲次 (kpId=${lec.kpId})`)
      }
      const suffixMatch = lec.title.match(/第0-(\d+)讲/)
      if (suffixMatch) {
        const suffix = Number(suffixMatch[1])
        if (suffix < previousIntroSuffix) {
          throw new Error(`${sub.code}: 导学讲次必须按第0-2、0-3、0-4讲顺序排列 (kpId=${lec.kpId})`)
        }
        previousIntroSuffix = suffix
      }
    }
    if (lectureKpMap.has(lec.kpId)) {
      throw new Error(`${sub.code}: 讲义包存在重复 kpId ${lec.kpId}`)
    }
    const secIdSet = new Set()
    for (const sec of lec.sections) {
      if (
        !sec ||
        typeof sec.id !== 'string' ||
        !sec.id.trim() ||
        typeof sec.title !== 'string' ||
        typeof sec.pageStart !== 'number' ||
        !Number.isFinite(sec.pageStart) ||
        typeof sec.pageEnd !== 'number' ||
        !Number.isFinite(sec.pageEnd) ||
        sec.pageStart > sec.pageEnd ||
        !Array.isArray(sec.blocks)
      ) {
        throw new Error(`${sub.code}: 讲义 ${lec.kpId} 存在无效小节定义`)
      }
      if (secIdSet.has(sec.id)) {
        throw new Error(`${sub.code}: 讲义 ${lec.kpId} 存在重复小节 id ${sec.id}`)
      }
      secIdSet.add(sec.id)
    }
    lectureKpMap.set(lec.kpId, secIdSet)
  }
  const questionsById = new Map(pack.questions.map((q) => [q.id, q]))
  const linkableReverseBlockKinds = new Set(['example', 'text', 'note', 'table'])
  const linkedQuestionIds = new Set()
  for (const lecture of lecturePack.lectures) {
    for (const section of lecture.sections) {
      for (const block of section.blocks) {
        if (
          !block ||
          !VALID_LECTURE_BLOCK_KINDS.has(block.kind) ||
          typeof block.page !== 'number' ||
          !Number.isFinite(block.page) ||
          typeof block.text !== 'string'
        ) {
          throw new Error(`${sub.code}: 讲义 ${lecture.kpId} 小节 ${section.id} 存在格式无效的内容块`)
        }
        if (block.table !== undefined && !isValidLectureTableData(block.table)) {
          throw new Error(`${sub.code}: 讲义 ${lecture.kpId} 小节 ${section.id} 存在格式无效的结构化表格 table 字段`)
        }
        if (block.linkedQuestionId === undefined) continue
        if (
          !Number.isInteger(block.linkedQuestionId) ||
          block.linkedQuestionId <= 0 ||
          !questionsById.has(block.linkedQuestionId)
        ) {
          throw new Error(
            `${sub.code}: 讲义随堂例题 linkedQuestionId (${String(block.linkedQuestionId)}) 在题库中不存在`,
          )
        }
        const ref = questionsById.get(block.linkedQuestionId).lectureRef
        if (
          !linkableReverseBlockKinds.has(block.kind) ||
          linkedQuestionIds.has(block.linkedQuestionId) ||
          ref?.matchType !== 'verbatim' ||
          ref.kpId !== lecture.kpId ||
          ref.sectionId !== section.id ||
          ref.page !== block.page
        ) {
          throw new Error(`${sub.code}: 题目 ${block.linkedQuestionId} 与讲义内容块关联不一致或重复`)
        }
        linkedQuestionIds.add(block.linkedQuestionId)
      }
    }
  }
  for (const q of pack.questions) {
    if (q.lectureRef?.matchType === 'verbatim' && !linkedQuestionIds.has(q.id)) {
      throw new Error(`${sub.code}: 题目 ${q.id} 标注为讲义原题，但缺少内容块反向关联`)
    }
    if (q.lectureRef) {
      const secIds = lectureKpMap.get(q.lectureRef.kpId)
      if (!secIds) {
        throw new Error(`${sub.code}: 题目 ${q.id} lectureRef.kpId (${q.lectureRef.kpId}) 在讲义包中不存在`)
      }
      if (q.lectureRef.sectionId && !secIds.has(q.lectureRef.sectionId)) {
        throw new Error(
          `${sub.code}: 题目 ${q.id} lectureRef.sectionId (${q.lectureRef.sectionId}) 在讲义 ${q.lectureRef.kpId} 中不存在`,
        )
      }
    }
  }
  validateLectureBlockImages(lecturePack, sub.code, publicDir)
  validateLectureExampleBlocks(lecturePack, pack, sub.code)
}

export function runSyncManifest(options = {}) {
  const write = Boolean(options.write)
  const touchDate = Boolean(options.touchDate)
  const skipLayout = Boolean(options.skipLayout)
  const dataDir = path.resolve(options.dataDir ?? path.resolve(process.cwd(), 'public/data'))
  const publicDir = path.resolve(options.publicDir ?? path.resolve(dataDir, '..'))
  const manifestPath = path.join(dataDir, 'manifest.json')

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`未找到题库索引文件: ${manifestPath}`)
  }

  const rawManifestBytes = fs.readFileSync(manifestPath)
  const manifestHasCr = rawManifestBytes.includes(0x0d)
  if (!write && hasUtf8Bom(rawManifestBytes)) {
    throw new Error('manifest.json 包含 UTF-8 BOM，请使用 --write 移除 BOM 与 CRLF')
  }
  if (!write && manifestHasCr) {
    throw new Error('manifest.json 包含 CR/CRLF 行尾，请使用 --write 归一化为 LF')
  }

  const manifestText = normalizeCrLfBytes(rawManifestBytes, manifestPath).toString('utf-8')
  if (manifestText.includes('\r')) {
    throw new Error('manifest.json 包含孤立 CR 字符')
  }
  const manifest = JSON.parse(manifestText)
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1) {
    throw new Error(`manifest.json schemaVersion 无效: ${String(manifest?.schemaVersion)}`)
  }
  if (!Array.isArray(manifest.subjects) || manifest.subjects.length === 0) {
    throw new Error('manifest.json 缺少有效的 subjects 数组')
  }
  if (!isValidDateString(manifest.updatedAt)) {
    throw new Error(`manifest.json updatedAt 格式无效（需为 YYYY-MM-DD）: ${String(manifest.updatedAt)}`)
  }

  if (!skipLayout) {
    const actualCodes = manifest.subjects
      .map((subject) => (subject && typeof subject.code === 'string' ? subject.code : ''))
      .filter(Boolean)
    const missingCodes = EXPECTED_SUBJECT_CODES.filter((code) => !actualCodes.includes(code))
    const unexpectedCodes = [...new Set(actualCodes)].filter((code) => !EXPECTED_SUBJECT_CODES.includes(code))
    if (missingCodes.length > 0 || unexpectedCodes.length > 0 || actualCodes.length !== EXPECTED_SUBJECT_CODES.length) {
      throw new Error(
        `manifest.json 科目集合与固定 4 科不一致（缺少: ${missingCodes.join(',') || '无'}；未登记: ${unexpectedCodes.join(',') || '无'}）`,
      )
    }
  }
  const referencedFiles = new Set(['manifest.json'])
  const referencedImages = new Set()

  const seenCanonical = new Set()
  const seenSourceKeys = new Set()
  const seenQuestionIds = new Set()
  const seenSubjectCodes = new Set()
  const seenDataFiles = new Set()
  const nextSubjects = []
  const summaries = []
  const driftIssues = []
  const replacements = new Map()
  let anySubjectChanged = false

  for (const sub of manifest.subjects) {
    if (
      !sub ||
      typeof sub.code !== 'string' ||
      !sub.code.trim() ||
      typeof sub.name !== 'string' ||
      typeof sub.shortName !== 'string' ||
      typeof sub.file !== 'string'
    ) {
      throw new Error('manifest.json 存在缺少基础字段的科目条目')
    }
    if (seenSubjectCodes.has(sub.code)) {
      throw new Error(`manifest.json 存在重复科目代码: ${sub.code}`)
    }
    seenSubjectCodes.add(sub.code)
    if (
      sub.examConfig !== undefined &&
      (!sub.examConfig ||
        typeof sub.examConfig !== 'object' ||
        typeof sub.examConfig.fullScore !== 'number' ||
        sub.examConfig.fullScore <= 0 ||
        typeof sub.examConfig.durationSec !== 'number' ||
        sub.examConfig.durationSec <= 0 ||
        typeof sub.examConfig.paperSummary !== 'string' ||
        !sub.examConfig.paperSummary.trim() ||
        !Number.isFinite(sub.examConfig.fullScore) ||
        !Number.isFinite(sub.examConfig.durationSec) ||
        (sub.examConfig.mockPolicy !== undefined &&
          (typeof sub.examConfig.mockPolicy !== 'string' || !sub.examConfig.mockPolicy.trim())))
    ) {
      throw new Error(`manifest.json 科目 ${sub.code} 的 examConfig 无效`)
    }
    if (!skipLayout) {
      if (
        typeof sub.lectureFile !== 'string' ||
        !sub.lectureFile.trim() ||
        typeof sub.lectureSha !== 'string' ||
        !/^[0-9a-f]{12}$/.test(sub.lectureSha)
      ) {
        throw new Error(`manifest.json 科目 ${sub.code} 缺少必填 lectureFile/lectureSha`)
      }
    }

    if (!isSafePackDataPath(sub.file)) {
      throw new Error(`manifest.json 科目 ${sub.code} file 必须直接位于 data/ 下且为 .json 文件: ${String(sub.file)}`)
    }
    const packPath = resolveInsidePublicDir(publicDir, sub.file, `${sub.code} file`)
    referencedFiles.add(path.basename(packPath))
    if (seenDataFiles.has(packPath)) {
      throw new Error(`manifest.json 存在重复引用的题库/讲义文件: ${sub.file}`)
    }
    seenDataFiles.add(packPath)
    if (!fs.existsSync(packPath)) {
      throw new Error(`未找到科目包文件: ${packPath}`)
    }

    const rawPackBytes = fs.readFileSync(packPath)
    const packHasCr = rawPackBytes.includes(0x0d)
    if (!write && hasUtf8Bom(rawPackBytes)) {
      throw new Error(`${sub.file} 包含 UTF-8 BOM，请使用 --write 移除 BOM 与 CRLF`)
    }
    if (!write && packHasCr) {
      throw new Error(`${sub.file} 包含 CR/CRLF 行尾，请使用 --write 归一化为 LF`)
    }

    const normalizedPackBytes = normalizeCrLfBytes(rawPackBytes, packPath)
    if (normalizedPackBytes.includes(0x0d)) {
      throw new Error(`${sub.file} 包含孤立 CR 字符`)
    }

    let packFileUpdated = false
    if (write && !rawPackBytes.equals(normalizedPackBytes)) {
      replacements.set(packPath, normalizedPackBytes)
      packFileUpdated = true
    }

    const pack = JSON.parse(normalizedPackBytes.toString('utf-8'))
    const stats = validateAndSummarizePack(pack, sub, publicDir, seenCanonical, seenSourceKeys, seenQuestionIds)
    const sha = computeShortSha256(normalizedPackBytes)

    let lectureSha = sub.lectureSha
    if (sub.lectureFile !== undefined) {
      if (!isSafePackDataPath(sub.lectureFile)) {
        throw new Error(
          `manifest.json 科目 ${sub.code} lectureFile 必须直接位于 data/ 下且为 .json 文件: ${String(sub.lectureFile)}`,
        )
      }
      const lecturePath = resolveInsidePublicDir(publicDir, sub.lectureFile, `${sub.code} lectureFile`)
      referencedFiles.add(path.basename(lecturePath))
      if (seenDataFiles.has(lecturePath)) {
        throw new Error(`manifest.json 存在重复引用的题库/讲义文件: ${sub.lectureFile}`)
      }
      seenDataFiles.add(lecturePath)
      if (!fs.existsSync(lecturePath)) {
        throw new Error(`未找到讲义包文件: ${lecturePath}`)
      }
      const rawLectureBytes = fs.readFileSync(lecturePath)
      const lectureHasCr = rawLectureBytes.includes(0x0d)
      if (!write && hasUtf8Bom(rawLectureBytes)) {
        throw new Error(`${sub.lectureFile} 包含 UTF-8 BOM，请使用 --write 移除 BOM 与 CRLF`)
      }
      if (!write && lectureHasCr) {
        throw new Error(`${sub.lectureFile} 包含 CR/CRLF 行尾，请使用 --write 归一化为 LF`)
      }
      const normalizedLectureBytes = normalizeCrLfBytes(rawLectureBytes, lecturePath)
      if (normalizedLectureBytes.includes(0x0d)) {
        throw new Error(`${sub.lectureFile} 包含孤立 CR 字符`)
      }
      if (write && !rawLectureBytes.equals(normalizedLectureBytes)) {
        replacements.set(lecturePath, normalizedLectureBytes)
        packFileUpdated = true
      }
      const lecturePack = JSON.parse(normalizedLectureBytes.toString('utf-8'))
      validateLecturePackLinks(lecturePack, pack, sub, publicDir)
      validateLectureTables(lecturePack, sub.code)
      collectImageRefsFromLecturePack(lecturePack, referencedImages)
      lectureSha = computeShortSha256(normalizedLectureBytes)
    }
    collectImageRefsFromPack(pack, referencedImages)

    const subjectDrifted =
      sub.sha !== sha ||
      (sub.lectureFile !== undefined && sub.lectureSha !== lectureSha) ||
      sub.questionCount !== stats.questionCount ||
      sub.eligibleCount !== stats.eligibleCount ||
      sub.kpCount !== stats.kpCount ||
      !arraysEqual(sub.years, stats.years)

    if (subjectDrifted) {
      anySubjectChanged = true
      driftIssues.push(
        `${sub.code}: manifest 元数据不一致 (sha: ${String(sub.sha)} -> ${sha}${sub.lectureFile !== undefined ? `, lectureSha: ${String(sub.lectureSha)} -> ${String(lectureSha)}` : ''}, count: ${String(sub.questionCount)} -> ${stats.questionCount}, eligible: ${String(sub.eligibleCount)} -> ${stats.eligibleCount}, kp: ${String(sub.kpCount)} -> ${stats.kpCount}, years: [${Array.isArray(sub.years) ? sub.years.join(',') : ''}] -> [${stats.years.join(',')}])`,
      )
    }

    nextSubjects.push({
      ...sub,
      sha,
      ...(sub.lectureFile !== undefined ? { lectureSha } : {}),
      questionCount: stats.questionCount,
      eligibleCount: stats.eligibleCount,
      kpCount: stats.kpCount,
      years: stats.years,
    })

    summaries.push({
      code: sub.code,
      name: sub.name,
      questionCount: stats.questionCount,
      eligibleCount: stats.eligibleCount,
      kpCount: stats.kpCount,
      orphanKpCount: stats.orphanKpCount,
      fullwidthTruncatedCount: stats.fullwidthTruncatedCount,
      placeholderExplanationCount: stats.placeholderExplanationCount,
      years: stats.years,
      sha,
      ...(sub.lectureFile !== undefined ? { lectureSha } : {}),
      packFileUpdated,
      manifestChanged: subjectDrifted,
    })
  }

  if (!skipLayout) {
    const extraDataFiles = fs
      .readdirSync(dataDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .filter((name) => !referencedFiles.has(name))
    if (extraDataFiles.length > 0) {
      throw new Error(`public/data 存在未在 manifest 登记的 JSON 文件: ${extraDataFiles.sort().join(', ')}`)
    }
    const imagesDir = path.join(dataDir, 'images')
    const imageFiles = listFilesRecursive(imagesDir)
    const orphanImages = imageFiles.map((rel) => `data/images/${rel}`).filter((rel) => !referencedImages.has(rel))
    if (orphanImages.length > 0) {
      throw new Error(`public/data/images 存在未被引用的孤儿图片: ${orphanImages.slice(0, 20).join(', ')}`)
    }
  }

  if (!write && driftIssues.length > 0) {
    throw new Error(`发现 manifest.json 同步漂移:\n- ${driftIssues.join('\n- ')}`)
  }

  const qualityGateIssues = summaries.flatMap((item) => {
    const issues = []
    if (item.fullwidthTruncatedCount > 0) issues.push(`${item.code}: 中文全角截断 ${item.fullwidthTruncatedCount} 题`)
    if (item.placeholderExplanationCount > 0) {
      issues.push(`${item.code}: 占位解析 ${item.placeholderExplanationCount} 题`)
    }
    return issues
  })
  if (qualityGateIssues.length > 0) {
    throw new Error(`题库质量门禁失败（孤立考点仅告警，截断与占位解析必须修复）:\n- ${qualityGateIssues.join('\n- ')}`)
  }

  let manifestUpdated = false
  if (write) {
    const nextManifest = {
      ...manifest,
      updatedAt:
        anySubjectChanged || touchDate || typeof manifest.updatedAt !== 'string'
          ? getBeijingDateString()
          : manifest.updatedAt,
      subjects: nextSubjects,
    }
    const nextManifestBytes = Buffer.from(JSON.stringify(nextManifest, null, 2) + '\n', 'utf-8')
    if (!rawManifestBytes.equals(nextManifestBytes)) {
      replacements.set(manifestPath, nextManifestBytes)
      manifestUpdated = true
    }
  }
  if (replacements.size) writeFilesAtomically(replacements)

  return {
    mode: write ? 'write' : 'check',
    manifestUpdated,
    summaries,
  }
}

function parseArgs(argv) {
  const opts = {
    write: false,
    touchDate: false,
    skipLayout: false,
    dataDir: undefined,
    publicDir: undefined,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--write') {
      opts.write = true
    } else if (arg === '--check') {
      opts.write = false
    } else if (arg === '--touch-date') {
      opts.touchDate = true
    } else if (arg === '--skip-layout') {
      opts.skipLayout = true
    } else if (arg === '--data-dir') {
      const val = argv[++i]
      if (!val) throw new Error('--data-dir 需要提供路径参数')
      opts.dataDir = val
    } else if (arg === '--public-dir') {
      const val = argv[++i]
      if (!val) throw new Error('--public-dir 需要提供路径参数')
      opts.publicDir = val
    } else {
      throw new Error(`未知参数: ${arg}`)
    }
  }
  return opts
}

const isCliEntry = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])

if (isCliEntry) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = runSyncManifest(opts)
    for (const item of result.summaries) {
      const statusTags = [item.packFileUpdated ? 'LF已修复' : null, item.manifestChanged ? 'manifest已更新' : null]
        .filter(Boolean)
        .join(', ')
      console.log(
        `[${item.code}] 总题数=${item.questionCount} 可出题=${item.eligibleCount} 考点=${item.kpCount} 孤立考点=${item.orphanKpCount} 年份=${item.years.join(',')} sha=${item.sha}${statusTags ? ` (${statusTags})` : ''}`,
      )
      const warnings = []
      if (item.fullwidthTruncatedCount > 0) {
        warnings.push(`中文全角截断=${item.fullwidthTruncatedCount}`)
      }
      if (item.placeholderExplanationCount > 0) {
        warnings.push(`占位解析=${item.placeholderExplanationCount}`)
      }
      if (item.orphanKpCount > 0) {
        warnings.push(`孤立考点=${item.orphanKpCount}`)
      }
      if (warnings.length > 0) {
        console.log(`[WARN] [${item.code}] 质量统计告警: ${warnings.join('，')}`)
      }
    }
    if (result.mode === 'write') {
      console.log(
        result.manifestUpdated
          ? '已完成题库校验并同步更新 manifest.json'
          : '题库与 manifest.json 已是最新状态（无文件变更）',
      )
    } else {
      console.log('题库与 manifest.json 校验全部通过')
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  }
}
