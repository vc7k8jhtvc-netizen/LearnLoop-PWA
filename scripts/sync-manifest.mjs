import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isAnswerSetSizeValid,
  isSafeRelativeDataPath,
  isValidHalfStepScore,
  isValidQuestionType,
} from '../src/lib/dataContract.mjs'
import { writeFilesAtomically } from './write-files-atomically.mjs'

const MISSING_TABLE_RE = /(见下表|见下列表|如下表|根据下表|根据下列表|从下表|依据下表)/
const FULLWIDTH_TRUNCATED_RE = /[（【《]$/
const PLACEHOLDER_EXPLANATION_RE = /^(暂无解析|无解析|待补充|待完善|略|参考答案|见教材|见规范|解析略)[。．.!！]*$/
const IMAGE_ONLY_EXPLANATION_RE = /^详见下方原卷解析图示\/对照表[。．.!！]*$/
const GENERIC_IMAGE_ALT_RE = /^(题图|解析配图)\s*\d+$/

function hasSpecificImageAlt(value) {
  return typeof value === 'string' && Boolean(value.trim()) && !GENERIC_IMAGE_ALT_RE.test(value.trim())
}

function getBeijingDateString(nowMs = Date.now()) {
  const d = new Date(nowMs + 8 * 3600 * 1000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function resolveInsidePublicDir(publicDir, relPath, label) {
  if (!isSafeRelativeDataPath(relPath)) {
    throw new Error(`${label} 包含非法路径: ${String(relPath)}`)
  }
  const resolvedPublic = path.resolve(publicDir)
  const cleanRel = relPath.replace(/^\.\//, '')
  const resolved = path.resolve(resolvedPublic, cleanRel)
  if (!resolved.startsWith(resolvedPublic + path.sep)) {
    throw new Error(`${label} 越界逃逸出公共目录: ${relPath}`)
  }
  return resolved
}

function normalizeCrLfBytes(bytes, label) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    throw new Error(label + ' 含有非法 UTF-8 字节', { cause: error })
  }
  if (!text.includes('\r')) {
    return bytes
  }
  return Buffer.from(text.replace(/\r+\n/g, '\n').replace(/\r/g, '\n'), 'utf-8')
}

function computeShortSha256(lfBytes) {
  return crypto.createHash('sha256').update(lfBytes).digest('hex').slice(0, 12)
}

function sortYearsDesc(years) {
  return [...years].sort((a, b) => {
    const na = Number(a)
    const nb = Number(b)
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
      return nb - na
    }
    return b.localeCompare(a)
  })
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

function arraysEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
}

function validateAndSummarizePack(pack, sub, publicDir, seenCanonical, seenSourceKeys) {
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    throw new Error(`${sub.code}: 题库包不是有效 JSON 对象`)
  }
  if (pack.schemaVersion !== 1) {
    throw new Error(`${sub.code}: 不受支持的 schemaVersion (${String(pack.schemaVersion)})`)
  }
  if (!pack.subject || pack.subject.code !== sub.code || typeof pack.subject.name !== 'string') {
    throw new Error(`${sub.code}: subject 元信息与 manifest 不匹配`)
  }
  if (!Array.isArray(pack.years) || pack.years.length === 0 || !pack.years.every((y) => typeof y === 'string')) {
    throw new Error(`${sub.code}: 缺少有效 years 列表`)
  }
  if (!Array.isArray(pack.knowledgePoints)) {
    throw new Error(`${sub.code}: 缺少 knowledgePoints 数组`)
  }
  if (!Array.isArray(pack.questions) || pack.questions.length === 0) {
    throw new Error(`${sub.code}: questions 数组为空`)
  }

  const kpMap = new Map()
  for (const kp of pack.knowledgePoints) {
    if (!kp || typeof kp.id !== 'number' || typeof kp.code !== 'string' || typeof kp.title !== 'string') {
      throw new Error(`${sub.code}: 存在无效考点记录`)
    }
    if (kpMap.has(kp.id)) {
      throw new Error(`${sub.code}: 存在重复考点 id ${kp.id}`)
    }
    kpMap.set(kp.id, kp)
  }

  const caseMaterialIds = new Set()
  if (pack.caseMaterials !== undefined) {
    if (!Array.isArray(pack.caseMaterials)) {
      throw new Error(`${sub.code}: caseMaterials 必须为数组`)
    }
    for (const cm of pack.caseMaterials) {
      if (
        !cm ||
        typeof cm.id !== 'string' ||
        !cm.id.trim() ||
        typeof cm.year !== 'string' ||
        !pack.years.includes(cm.year) ||
        typeof cm.caseNo !== 'number' ||
        !Number.isInteger(cm.caseNo) ||
        cm.caseNo <= 0 ||
        (cm.kind !== 'objective' && cm.kind !== 'subjective') ||
        typeof cm.title !== 'string' ||
        !cm.title.trim() ||
        typeof cm.content !== 'string' ||
        !cm.content.trim()
      ) {
        throw new Error(`${sub.code}: 存在无效案例背景记录 (${String(cm?.id ?? 'unknown')})`)
      }
      if (caseMaterialIds.has(cm.id)) {
        throw new Error(`${sub.code}: 存在重复案例背景 id ${cm.id}`)
      }
      caseMaterialIds.add(cm.id)
      if (cm.imagePaths !== undefined) {
        if (!Array.isArray(cm.imagePaths)) {
          throw new Error(`${sub.code}: 案例 ${cm.id} imagePaths 必须为数组`)
        }
        for (const imgPath of cm.imagePaths) {
          const resolvedImg = resolveInsidePublicDir(publicDir, imgPath, `${sub.code} 案例 ${cm.id} 配图`)
          if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
            throw new Error(`${sub.code}: 案例 ${cm.id} 配图文件不存在 (${imgPath})`)
          }
        }
        if (
          cm.imagePaths.length > 0 &&
          (!Array.isArray(cm.imageAltTexts) ||
            cm.imageAltTexts.length < cm.imagePaths.length ||
            cm.imageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
        ) {
          throw new Error(`${sub.code}: 案例 ${cm.id} 配图缺少具体替代文本（禁止空值或“题图 N”占位）`)
        }
      }
    }
  }

  const seenQuestionIds = new Set()
  const usedKpIds = new Set()
  const yearSet = new Set()
  let eligibleCount = 0
  let fullwidthTruncatedCount = 0
  let placeholderExplanationCount = 0

  for (const q of pack.questions) {
    if (
      !q ||
      typeof q.id !== 'number' ||
      typeof q.canonicalId !== 'number' ||
      typeof q.sourceKey !== 'string' ||
      !q.sourceKey.trim() ||
      typeof q.questionNo !== 'number' ||
      typeof q.year !== 'string' ||
      typeof q.sourceLabel !== 'string' ||
      !isValidQuestionType(q.type) ||
      typeof q.stem !== 'string' ||
      typeof q.explanation !== 'string' ||
      !Array.isArray(q.kpIds)
    ) {
      throw new Error(`${sub.code}: 题目格式错误 (id=${String(q?.id ?? 'unknown')})`)
    }
    if (seenQuestionIds.has(q.id)) {
      throw new Error(`${sub.code}: 重复题目 id ${q.id}`)
    }
    seenQuestionIds.add(q.id)

    if (seenCanonical.has(q.canonicalId)) {
      throw new Error(`${sub.code}: 跨科重复 canonicalId ${q.canonicalId}`)
    }
    seenCanonical.add(q.canonicalId)

    if (seenSourceKeys.has(q.sourceKey)) {
      throw new Error(`${sub.code}: 跨科重复 sourceKey ${q.sourceKey}`)
    }
    seenSourceKeys.add(q.sourceKey)

    const trimmedStem = q.stem.trim()
    if (!trimmedStem) {
      throw new Error(`${sub.code}: 题目 ${q.id} 题干为空`)
    }
    if (trimmedStem.endsWith('(')) {
      throw new Error(`${sub.code}: 题目 ${q.id} 题干在 '(' 处截断`)
    }
    if (FULLWIDTH_TRUNCATED_RE.test(trimmedStem)) {
      fullwidthTruncatedCount += 1
    }
    const trimmedExplanation = q.explanation.trim()
    if (!trimmedExplanation) {
      throw new Error(`${sub.code}: 题目 ${q.id} 解析为空`)
    }
    if (PLACEHOLDER_EXPLANATION_RE.test(trimmedExplanation)) {
      placeholderExplanationCount += 1
    }
    if (q.caseId !== undefined) {
      if (typeof q.caseId !== 'string' || !caseMaterialIds.has(q.caseId)) {
        throw new Error(`${sub.code}: 题目 ${q.id} 引用不存在的案例背景 ${String(q.caseId)}`)
      }
    }
    if (q.maxScore !== undefined && (!isValidHalfStepScore(q.maxScore) || q.maxScore <= 0)) {
      throw new Error(`${sub.code}: 题目 ${q.id} maxScore 必须为大于 0 的 0.5 步长数字`)
    }
    const isShortAnswer = q.type === 'short_answer'
    if (
      !Array.isArray(q.options) ||
      (!isShortAnswer && q.options.length === 0) ||
      (isShortAnswer && q.options.length !== 0)
    ) {
      throw new Error(`${sub.code}: 题目 ${q.id} 选项数量与题型不匹配`)
    }
    const optIds = new Set()
    for (const opt of q.options) {
      if (!opt || typeof opt.id !== 'string' || !opt.id.trim() || typeof opt.text !== 'string' || !opt.text.trim()) {
        throw new Error(`${sub.code}: 题目 ${q.id} 存在无效选项`)
      }
      const normOptId = opt.id.trim().toUpperCase()
      if (optIds.has(normOptId)) {
        throw new Error(`${sub.code}: 题目 ${q.id} 存在重复选项 ${opt.id}`)
      }
      optIds.add(normOptId)

      if (opt.imagePath !== undefined) {
        const resolvedImg = resolveInsidePublicDir(
          publicDir,
          opt.imagePath,
          `${sub.code} 题目 ${q.id} 选项 ${opt.id} 配图`,
        )
        if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
          throw new Error(`${sub.code}: 题目 ${q.id} 选项 ${opt.id} 配图文件不存在 (${opt.imagePath})`)
        }
      }
    }

    if (q.imagePaths !== undefined) {
      if (!Array.isArray(q.imagePaths)) {
        throw new Error(`${sub.code}: 题目 ${q.id} imagePaths 必须为数组`)
      }
      for (const imgPath of q.imagePaths) {
        const resolvedImg = resolveInsidePublicDir(publicDir, imgPath, `${sub.code} 题目 ${q.id} 题图`)
        if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
          throw new Error(`${sub.code}: 题目 ${q.id} 题图文件不存在 (${imgPath})`)
        }
      }
      if (
        q.imagePaths.length > 0 &&
        (!Array.isArray(q.imageAltTexts) ||
          q.imageAltTexts.length < q.imagePaths.length ||
          q.imageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
      ) {
        throw new Error(`${sub.code}: 题目 ${q.id} 题图缺少具体替代文本（禁止空值或“题图 N”占位）`)
      }
    }

    if (q.explanationImagePaths !== undefined) {
      if (!Array.isArray(q.explanationImagePaths)) {
        throw new Error(`${sub.code}: 题目 ${q.id} explanationImagePaths 必须为数组`)
      }
      for (const imgPath of q.explanationImagePaths) {
        const resolvedImg = resolveInsidePublicDir(publicDir, imgPath, `${sub.code} 题目 ${q.id} 解析配图`)
        if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
          throw new Error(`${sub.code}: 题目 ${q.id} 解析配图文件不存在 (${imgPath})`)
        }
      }
      if (
        IMAGE_ONLY_EXPLANATION_RE.test(trimmedExplanation) &&
        q.explanationImagePaths.length > 0 &&
        (!Array.isArray(q.explanationImageAltTexts) ||
          q.explanationImageAltTexts.length < q.explanationImagePaths.length ||
          q.explanationImageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
      ) {
        throw new Error(`${sub.code}: 题目 ${q.id} 纯图解析缺少具体替代文本（禁止空值或“解析配图 N”占位）`)
      }
    }

    if (
      !Array.isArray(q.correctOptionIds) ||
      (!isShortAnswer && q.correctOptionIds.length === 0) ||
      (isShortAnswer && q.correctOptionIds.length !== 0)
    ) {
      throw new Error(`${sub.code}: 题目 ${q.id} 答案数组与题型不匹配`)
    }
    if (isShortAnswer) {
      if (typeof q.referenceAnswer !== 'string' || !q.referenceAnswer.trim()) {
        throw new Error(`${sub.code}: 主观题 ${q.id} 缺少参考答案 referenceAnswer`)
      }
      if (!isValidHalfStepScore(q.maxScore) || q.maxScore <= 0) {
        throw new Error(`${sub.code}: 主观题 ${q.id} 缺少有效的 maxScore`)
      }
      if (!Array.isArray(q.rubric) || q.rubric.length === 0) {
        throw new Error(`${sub.code}: 主观题 ${q.id} 缺少评分要点 rubric`)
      }
      const seenRubricIds = new Set()
      for (const r of q.rubric) {
        if (
          !r ||
          typeof r.id !== 'string' ||
          !r.id.trim() ||
          seenRubricIds.has(r.id) ||
          typeof r.text !== 'string' ||
          !r.text.trim() ||
          !isValidHalfStepScore(r.score) ||
          r.score <= 0
        ) {
          throw new Error(`${sub.code}: 主观题 ${q.id} 存在无效或重复评分要点`)
        }
        seenRubricIds.add(r.id)
      }
    }
    const seenCorrectIds = new Set()
    for (const ansId of q.correctOptionIds) {
      if (typeof ansId !== 'string' || !optIds.has(ansId.trim().toUpperCase())) {
        throw new Error(`${sub.code}: 题目 ${q.id} 存在无效答案 ${String(ansId)}`)
      }
      const normAnsId = ansId.trim().toUpperCase()
      if (seenCorrectIds.has(normAnsId)) {
        throw new Error(`${sub.code}: 题目 ${q.id} 存在重复答案 ${ansId}`)
      }
      seenCorrectIds.add(normAnsId)
    }
    if (q.type === 'single_choice' && q.correctOptionIds.length !== 1) {
      throw new Error(`${sub.code}: 单选题 ${q.id} 答案数量必须为 1`)
    }
    if (
      q.type === 'multiple_choice' &&
      (q.correctOptionIds.length < 2 || q.correctOptionIds.length > q.options.length)
    ) {
      throw new Error(`${sub.code}: 多选题 ${q.id} 答案数量异常`)
    }
    if (
      q.type === 'indefinite_choice' &&
      (q.correctOptionIds.length < 1 || q.correctOptionIds.length > q.options.length)
    ) {
      throw new Error(`${sub.code}: 不定项选择题 ${q.id} 答案数量异常`)
    }

    if (q.acceptedAnswerSets !== undefined) {
      if (!Array.isArray(q.acceptedAnswerSets)) {
        throw new Error(`${sub.code}: 题目 ${q.id} acceptedAnswerSets 必须为数组`)
      }
      for (const altSet of q.acceptedAnswerSets) {
        if (!Array.isArray(altSet) || altSet.length === 0) {
          throw new Error(`${sub.code}: 题目 ${q.id} acceptedAnswerSets 包含空集合`)
        }
        const distinct = new Set()
        for (const ansId of altSet) {
          if (typeof ansId !== 'string' || !optIds.has(ansId.trim().toUpperCase())) {
            throw new Error(`${sub.code}: 题目 ${q.id} 备选答案无效 ${String(ansId)}`)
          }
          distinct.add(ansId.trim().toUpperCase())
        }
        if (!isAnswerSetSizeValid(q.type, distinct.size) || distinct.size !== altSet.length) {
          throw new Error(sub.code + ': 题目 ' + q.id + ' 备选答案数量或重复选项无效')
        }
      }
    }

    for (const kpId of q.kpIds) {
      if (!kpMap.has(kpId)) {
        throw new Error(`${sub.code}: 题目 ${q.id} 引用不存在的考点 ${kpId}`)
      }
      usedKpIds.add(kpId)
    }

    if (q.lectureRef !== undefined) {
      if (
        !q.lectureRef ||
        typeof q.lectureRef !== 'object' ||
        typeof q.lectureRef.kpId !== 'number' ||
        !kpMap.has(q.lectureRef.kpId) ||
        !q.kpIds.includes(q.lectureRef.kpId) ||
        typeof q.lectureRef.page !== 'number' ||
        !Number.isInteger(q.lectureRef.page) ||
        q.lectureRef.page <= 0 ||
        (q.lectureRef.matchType !== 'verbatim' && q.lectureRef.matchType !== 'topic')
      ) {
        throw new Error(`${sub.code}: 题目 ${q.id} lectureRef 格式或归属无效`)
      }
    }

    if (q.notice?.level === 'substantive_issue' && q.isolated !== true) {
      throw new Error(`${sub.code}: substantive_issue 题目 ${q.id} 必须标记 isolated: true`)
    }

    if (MISSING_TABLE_RE.test(q.explanation) && !q.explanation.includes('| --- |')) {
      const hasFallback = Boolean(
        q.notice ||
        (Array.isArray(q.imagePaths) && q.imagePaths.length > 0) ||
        (Array.isArray(q.explanationImagePaths) && q.explanationImagePaths.length > 0),
      )
      if (!hasFallback) {
        throw new Error(`${sub.code}: 题目 ${q.id} 解析引用表格但缺少表格、题图或 notice 提示`)
      }
    }

    if (!pack.years.includes(q.year)) {
      throw new Error(`${sub.code}: 题目 ${q.id} 年份 ${q.year} 不在 pack.years 中`)
    }
    yearSet.add(q.year)
    if (!q.isolated) eligibleCount += 1
  }

  for (const y of pack.years) {
    if (!yearSet.has(y)) {
      throw new Error(`${sub.code}: pack.years 声明了无对应题目的年份 ${y}`)
    }
  }

  const orphanKpCount = pack.knowledgePoints.filter((kp) => !usedKpIds.has(kp.id)).length
  const computedYears = sortYearsDesc(yearSet)

  return {
    questionCount: pack.questions.length,
    eligibleCount,
    kpCount: pack.knowledgePoints.length,
    orphanKpCount,
    fullwidthTruncatedCount,
    placeholderExplanationCount,
    years: computedYears,
  }
}

export function runSyncManifest(options = {}) {
  const write = Boolean(options.write)
  const touchDate = Boolean(options.touchDate)
  const dataDir = path.resolve(options.dataDir ?? path.resolve(process.cwd(), 'public/data'))
  const publicDir = path.resolve(options.publicDir ?? path.resolve(dataDir, '..'))
  const manifestPath = path.join(dataDir, 'manifest.json')

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`未找到题库索引文件: ${manifestPath}`)
  }

  const rawManifestBytes = fs.readFileSync(manifestPath)
  const manifestHasCr = rawManifestBytes.includes(0x0d)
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

  const seenCanonical = new Set()
  const seenSourceKeys = new Set()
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

    const packPath = resolveInsidePublicDir(publicDir, sub.file, `${sub.code} file`)
    if (!fs.existsSync(packPath)) {
      throw new Error(`未找到科目包文件: ${packPath}`)
    }

    const rawPackBytes = fs.readFileSync(packPath)
    const packHasCr = rawPackBytes.includes(0x0d)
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
    const stats = validateAndSummarizePack(pack, sub, publicDir, seenCanonical, seenSourceKeys)
    const sha = computeShortSha256(normalizedPackBytes)

    let lectureSha = sub.lectureSha
    if (sub.lectureFile !== undefined) {
      const lecturePath = resolveInsidePublicDir(publicDir, sub.lectureFile, `${sub.code} lectureFile`)
      if (!fs.existsSync(lecturePath)) {
        throw new Error(`未找到讲义包文件: ${lecturePath}`)
      }
      const rawLectureBytes = fs.readFileSync(lecturePath)
      const lectureHasCr = rawLectureBytes.includes(0x0d)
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
      if (
        !lecturePack ||
        typeof lecturePack !== 'object' ||
        lecturePack.schemaVersion !== 1 ||
        lecturePack.subjectCode !== sub.code ||
        !Array.isArray(lecturePack.lectures) ||
        lecturePack.lectures.length === 0
      ) {
        throw new Error(`${sub.code}: 讲义包格式无效 (${sub.lectureFile})`)
      }
      const kpIdSet = new Set(pack.knowledgePoints.map((k) => k.id))
      const lectureKpMap = new Map()
      for (const lec of lecturePack.lectures) {
        if (
          !lec ||
          typeof lec.kpId !== 'number' ||
          !kpIdSet.has(lec.kpId) ||
          typeof lec.title !== 'string' ||
          !Array.isArray(lec.sections) ||
          lec.sections.length === 0
        ) {
          throw new Error(`${sub.code}: 讲义包存在无效或未关联考点的讲次 (kpId=${String(lec?.kpId)})`)
        }
        if (lectureKpMap.has(lec.kpId)) {
          throw new Error(`${sub.code}: 讲义包存在重复 kpId ${lec.kpId}`)
        }
        lectureKpMap.set(lec.kpId, new Set(lec.sections.map((s) => s.id)))
      }
      const questionsById = new Map(pack.questions.map((q) => [q.id, q]))
      const linkedExampleIds = new Set()
      for (const lecture of lecturePack.lectures) {
        for (const section of lecture.sections) {
          for (const block of section.blocks) {
            if (block.table !== undefined && !isValidLectureTableData(block.table)) {
              throw new Error(
                `${sub.code}: 讲义 ${lecture.kpId} 小节 ${section.id} 存在格式无效的结构化表格 table 字段`,
              )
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
              block.kind !== 'example' ||
              linkedExampleIds.has(block.linkedQuestionId) ||
              ref?.matchType !== 'verbatim' ||
              ref.kpId !== lecture.kpId ||
              ref.sectionId !== section.id ||
              ref.page !== block.page
            ) {
              throw new Error(`${sub.code}: 题目 ${block.linkedQuestionId} 与讲义例题关联不一致或重复`)
            }
            linkedExampleIds.add(block.linkedQuestionId)
          }
        }
      }
      for (const q of pack.questions) {
        if (q.lectureRef?.matchType === 'verbatim' && !linkedExampleIds.has(q.id)) {
          throw new Error(`${sub.code}: 题目 ${q.id} 标注为讲义原题，但缺少例题反向关联`)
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
      lectureSha = computeShortSha256(normalizedLectureBytes)
    }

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

  if (!write && driftIssues.length > 0) {
    throw new Error(`发现 manifest.json 同步漂移:\n- ${driftIssues.join('\n- ')}`)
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
