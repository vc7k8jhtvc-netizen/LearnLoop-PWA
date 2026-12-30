import fs from 'node:fs'
import path from 'node:path'
import {
  isAnswerSetSizeValid,
  isSafeDataImagePath,
  isSafeRelativeDataPath,
  isValidHalfStepScore,
  isValidQuestionType,
} from '../../src/lib/dataContract.mjs'

const MISSING_TABLE_RE = /(见下表|见下列表|如下表|根据下表|根据下列表|从下表|依据下表)/
const FULLWIDTH_TRUNCATED_RE = /[（【《]$/
const PLACEHOLDER_EXPLANATION_RE = /^(暂无解析|无解析|待补充|待完善|略|参考答案|见教材|见规范|解析略)[。．.!！]*$/
const IMAGE_ONLY_EXPLANATION_RE = /^详见下方原卷解析图示\/对照表[。．.!！]*$/
const GENERIC_IMAGE_ALT_RE = /^(题图|解析配图|讲义配图|配图)\s*\d+$/
const NOTICE_ANSWER_RE = /答案应为\s*([A-E](?:\s*[、,，/和与及]?\s*[A-E])*)/
const EXAMPLE_OPTION_RE = /(?:^|\n|\s)([A-E])\s*[．.、]\s*/g
const EXAMPLE_EXPLANATION_END_RE = /[。！？]$/
const OPTION_COMPARE_IGNORE_RE = /[\s，,。.．、；;：:（）()【】[\]“”"'‘’·\-—_/~～]/g

function hasSpecificImageAlt(value) {
  return typeof value === 'string' && Boolean(value.trim()) && !GENERIC_IMAGE_ALT_RE.test(value.trim())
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

function resolveImageInsidePublicDir(publicDir, relPath, label) {
  if (!isSafeDataImagePath(relPath)) {
    throw new Error(`${label} 必须位于 data/images/ 下且为受支持的图片格式: ${String(relPath)}`)
  }
  return resolveInsidePublicDir(publicDir, relPath, label)
}

export function resolveInsidePublicDir(publicDir, relPath, label) {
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

function validateCaseMaterials(caseMaterials, packYears, subCode, publicDir) {
  const caseMaterialIds = new Set()
  if (caseMaterials === undefined) return caseMaterialIds
  if (!Array.isArray(caseMaterials)) {
    throw new Error(`${subCode}: caseMaterials 必须为数组`)
  }
  for (const cm of caseMaterials) {
    if (
      !cm ||
      typeof cm.id !== 'string' ||
      !cm.id.trim() ||
      typeof cm.year !== 'string' ||
      !packYears.includes(cm.year) ||
      typeof cm.caseNo !== 'number' ||
      !Number.isInteger(cm.caseNo) ||
      cm.caseNo <= 0 ||
      (cm.kind !== 'objective' && cm.kind !== 'subjective') ||
      typeof cm.title !== 'string' ||
      !cm.title.trim() ||
      typeof cm.content !== 'string' ||
      !cm.content.trim()
    ) {
      throw new Error(`${subCode}: 存在无效案例背景记录 (${String(cm?.id ?? 'unknown')})`)
    }
    if (caseMaterialIds.has(cm.id)) {
      throw new Error(`${subCode}: 存在重复案例背景 id ${cm.id}`)
    }
    caseMaterialIds.add(cm.id)
    if (cm.imagePaths !== undefined) {
      if (!Array.isArray(cm.imagePaths)) {
        throw new Error(`${subCode}: 案例 ${cm.id} imagePaths 必须为数组`)
      }
      for (const imgPath of cm.imagePaths) {
        const resolvedImg = resolveImageInsidePublicDir(publicDir, imgPath, `${subCode} 案例 ${cm.id} 配图`)
        if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
          throw new Error(`${subCode}: 案例 ${cm.id} 配图文件不存在 (${imgPath})`)
        }
      }
      if (
        cm.imagePaths.length > 0 &&
        (!Array.isArray(cm.imageAltTexts) ||
          cm.imageAltTexts.length < cm.imagePaths.length ||
          cm.imageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
      ) {
        throw new Error(`${subCode}: 案例 ${cm.id} 配图缺少具体替代文本（禁止空值或“题图 N”占位）`)
      }
    }
  }
  return caseMaterialIds
}

function validateQuestionOptions(q, subCode, publicDir) {
  const isShortAnswer = q.type === 'short_answer'
  if (
    !Array.isArray(q.options) ||
    (!isShortAnswer && q.options.length === 0) ||
    (isShortAnswer && q.options.length !== 0)
  ) {
    throw new Error(`${subCode}: 题目 ${q.id} 选项数量与题型不匹配`)
  }
  const optIds = new Set()
  for (const opt of q.options) {
    if (!opt || typeof opt.id !== 'string' || !opt.id.trim() || typeof opt.text !== 'string' || !opt.text.trim()) {
      throw new Error(`${subCode}: 题目 ${q.id} 存在无效选项`)
    }
    const normOptId = opt.id.trim().toUpperCase()
    if (optIds.has(normOptId)) {
      throw new Error(`${subCode}: 题目 ${q.id} 存在重复选项 ${opt.id}`)
    }
    optIds.add(normOptId)

    if (opt.imagePath !== undefined) {
      const resolvedImg = resolveImageInsidePublicDir(
        publicDir,
        opt.imagePath,
        `${subCode} 题目 ${q.id} 选项 ${opt.id} 配图`,
      )
      if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
        throw new Error(`${subCode}: 题目 ${q.id} 选项 ${opt.id} 配图文件不存在 (${opt.imagePath})`)
      }
    }
    if (opt.imagePath !== undefined && !hasSpecificImageAlt(opt.imageAltText)) {
      throw new Error(`${subCode}: 题目 ${q.id} 选项 ${opt.id} 配图缺少具体替代文本`)
    }
    if (opt.imageAltText !== undefined && !hasSpecificImageAlt(opt.imageAltText)) {
      throw new Error(`${subCode}: 题目 ${q.id} 选项 ${opt.id} 配图替代文本无效`)
    }
  }
  return optIds
}

function validateQuestionImages(q, trimmedExplanation, subCode, publicDir) {
  if (q.imagePaths !== undefined) {
    if (!Array.isArray(q.imagePaths)) {
      throw new Error(`${subCode}: 题目 ${q.id} imagePaths 必须为数组`)
    }
    for (const imgPath of q.imagePaths) {
      const resolvedImg = resolveImageInsidePublicDir(publicDir, imgPath, `${subCode} 题目 ${q.id} 题图`)
      if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
        throw new Error(`${subCode}: 题目 ${q.id} 题图文件不存在 (${imgPath})`)
      }
    }
    if (
      q.imagePaths.length > 0 &&
      (!Array.isArray(q.imageAltTexts) ||
        q.imageAltTexts.length < q.imagePaths.length ||
        q.imageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
    ) {
      throw new Error(`${subCode}: 题目 ${q.id} 题图缺少具体替代文本（禁止空值或“题图 N”占位）`)
    }
  }

  if (q.explanationImagePaths !== undefined) {
    if (!Array.isArray(q.explanationImagePaths)) {
      throw new Error(`${subCode}: 题目 ${q.id} explanationImagePaths 必须为数组`)
    }
    for (const imgPath of q.explanationImagePaths) {
      const resolvedImg = resolveImageInsidePublicDir(publicDir, imgPath, `${subCode} 题目 ${q.id} 解析配图`)
      if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
        throw new Error(`${subCode}: 题目 ${q.id} 解析配图文件不存在 (${imgPath})`)
      }
    }
    if (
      IMAGE_ONLY_EXPLANATION_RE.test(trimmedExplanation) &&
      q.explanationImagePaths.length > 0 &&
      (!Array.isArray(q.explanationImageAltTexts) ||
        q.explanationImageAltTexts.length < q.explanationImagePaths.length ||
        q.explanationImageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
    ) {
      throw new Error(`${subCode}: 题目 ${q.id} 纯图解析缺少具体替代文本（禁止空值或“解析配图 N”占位）`)
    }
  }
}

function validateQuestionAnswersAndRubric(q, optIds, subCode) {
  const isShortAnswer = q.type === 'short_answer'
  if (
    !Array.isArray(q.correctOptionIds) ||
    (!isShortAnswer && q.correctOptionIds.length === 0) ||
    (isShortAnswer && q.correctOptionIds.length !== 0)
  ) {
    throw new Error(`${subCode}: 题目 ${q.id} 答案数组与题型不匹配`)
  }
  if (isShortAnswer) {
    if (typeof q.referenceAnswer !== 'string' || !q.referenceAnswer.trim()) {
      throw new Error(`${subCode}: 主观题 ${q.id} 缺少参考答案 referenceAnswer`)
    }
    if (!isValidHalfStepScore(q.maxScore) || q.maxScore <= 0) {
      throw new Error(`${subCode}: 主观题 ${q.id} 缺少有效的 maxScore`)
    }
    if (!Array.isArray(q.rubric) || q.rubric.length === 0) {
      throw new Error(`${subCode}: 主观题 ${q.id} 缺少评分要点 rubric`)
    }
    const seenRubricIds = new Set()
    let rubricScoreSum = 0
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
        throw new Error(`${subCode}: 主观题 ${q.id} 存在无效或重复评分要点`)
      }
      seenRubricIds.add(r.id)
      rubricScoreSum += r.score
    }
    if (Math.abs(rubricScoreSum - q.maxScore) > 1e-6) {
      throw new Error(`${subCode}: 主观题 ${q.id} 评分要点总分 (${rubricScoreSum}) 与 maxScore (${q.maxScore}) 不一致`)
    }
  }
  const seenCorrectIds = new Set()
  for (const ansId of q.correctOptionIds) {
    if (typeof ansId !== 'string' || !optIds.has(ansId.trim().toUpperCase())) {
      throw new Error(`${subCode}: 题目 ${q.id} 存在无效答案 ${String(ansId)}`)
    }
    const normAnsId = ansId.trim().toUpperCase()
    if (seenCorrectIds.has(normAnsId)) {
      throw new Error(`${subCode}: 题目 ${q.id} 存在重复答案 ${ansId}`)
    }
    seenCorrectIds.add(normAnsId)
  }
  if (q.type === 'single_choice' && q.correctOptionIds.length !== 1) {
    throw new Error(`${subCode}: 单选题 ${q.id} 答案数量必须为 1`)
  }
  if (q.type === 'multiple_choice' && (q.correctOptionIds.length < 2 || q.correctOptionIds.length > q.options.length)) {
    throw new Error(`${subCode}: 多选题 ${q.id} 答案数量异常`)
  }
  if (
    q.type === 'indefinite_choice' &&
    (q.correctOptionIds.length < 1 || q.correctOptionIds.length > q.options.length)
  ) {
    throw new Error(`${subCode}: 不定项选择题 ${q.id} 答案数量异常`)
  }

  if (q.acceptedAnswerSets !== undefined) {
    if (!Array.isArray(q.acceptedAnswerSets) || q.acceptedAnswerSets.length === 0) {
      throw new Error(`${subCode}: 题目 ${q.id} acceptedAnswerSets 必须为非空数组`)
    }
    const seenAltSets = new Set()
    for (const altSet of q.acceptedAnswerSets) {
      if (!Array.isArray(altSet) || altSet.length === 0) {
        throw new Error(`${subCode}: 题目 ${q.id} acceptedAnswerSets 包含空集合`)
      }
      const normalized = []
      for (const ansId of altSet) {
        if (typeof ansId !== 'string' || !ansId.trim()) {
          throw new Error(`${subCode}: 题目 ${q.id} acceptedAnswerSets 包含非法选项 ${String(ansId)}`)
        }
        const normAnsId = ansId.trim().toUpperCase()
        if (!optIds.has(normAnsId)) {
          throw new Error(`${subCode}: 题目 ${q.id} 备选答案无效 ${String(ansId)}`)
        }
        if (normalized.includes(normAnsId)) {
          throw new Error(`${subCode}: 题目 ${q.id} 备选答案包含重复选项 ${String(ansId)}`)
        }
        normalized.push(normAnsId)
      }
      if (!isAnswerSetSizeValid(q.type, normalized.length)) {
        throw new Error(subCode + ': 题目 ' + q.id + ' 备选答案数量无效')
      }
      const key = [...normalized].sort().join(',')
      if (seenAltSets.has(key)) {
        throw new Error(`${subCode}: 题目 ${q.id} acceptedAnswerSets 包含重复备选答案集合`)
      }
      seenAltSets.add(key)
    }
  }
}

function validateNoticeAnswerConsistency(q, subCode) {
  if (!q.notice || typeof q.notice !== 'object') return
  const noticeText = `${String(q.notice.label ?? '')} ${String(q.notice.detail ?? '')}`
  const match = noticeText.match(NOTICE_ANSWER_RE)
  if (!match) return
  const recommended = [...new Set(match[1].match(/[A-E]/g) ?? [])].sort().join('')
  const actual = [...new Set(q.correctOptionIds.map((id) => id.trim().toUpperCase()))].sort().join('')
  if (recommended && recommended !== actual) {
    throw new Error(`${subCode}: 题目 ${q.id} notice 明确推荐答案 ${recommended}，与 correctOptionIds ${actual} 不一致`)
  }
}

function normalizeOptionTextForCompare(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(OPTION_COMPARE_IGNORE_RE, '')
}

function optionTextsEquivalent(lectureText, questionText) {
  const left = normalizeOptionTextForCompare(lectureText)
  const right = normalizeOptionTextForCompare(questionText)
  if (!left || !right) return left === right
  return (
    left === right || left.startsWith(right) || right.startsWith(left) || left.includes(right) || right.includes(left)
  )
}

function parseExerciseExample(blockText) {
  const lines = blockText.split('\n')
  const answerIdx = lines.findIndex((line) => /^\s*(?:【答案】|答案[：:])/.test(line))
  if (answerIdx < 0) return { missingAnswer: true, optionLabels: [], optionTexts: {}, answerLetters: '' }
  const beforeAnswer = lines.slice(0, answerIdx).join('\n')
  const optionMatches = [...beforeAnswer.matchAll(EXAMPLE_OPTION_RE)]
  const optionLabels = optionMatches.map((match) => match[1])
  const optionTexts = {}
  optionMatches.forEach((match, index) => {
    const start = match.index + match[0].length
    const end = index + 1 < optionMatches.length ? optionMatches[index + 1].index : beforeAnswer.length
    optionTexts[match[1]] = beforeAnswer.slice(start, end).trim()
  })
  const answerMarker = lines[answerIdx].replace(/^\s*(?:【答案】|答案[：:])\s*/, '')
  const answerMatch = answerMarker.match(/^([A-E](?:\s*[、,，]?\s*[A-E])*)/)
  const answerLetters = answerMatch ? [...new Set(answerMatch[1].match(/[A-E]/g) ?? [])].sort().join('') : ''
  return { missingAnswer: false, optionLabels, optionTexts, answerLetters }
}

export function validateLectureBlockImages(lecturePack, subCode, publicDir) {
  for (const lecture of lecturePack.lectures) {
    for (const section of lecture.sections) {
      for (const block of section.blocks) {
        if (block.imagePaths === undefined) continue
        const location = `${subCode}: 讲义 ${lecture.kpId}/${section.id} 内容块`
        if (!Array.isArray(block.imagePaths)) {
          throw new Error(`${location} imagePaths 必须为数组`)
        }
        for (const imgPath of block.imagePaths) {
          const resolvedImg = resolveImageInsidePublicDir(publicDir, imgPath, `${location} 配图`)
          if (!fs.existsSync(resolvedImg) || !fs.statSync(resolvedImg).isFile()) {
            throw new Error(`${location} 配图文件不存在 (${imgPath})`)
          }
        }
        if (
          block.imagePaths.length > 0 &&
          (!Array.isArray(block.imageAltTexts) ||
            block.imageAltTexts.length < block.imagePaths.length ||
            block.imageAltTexts.some((alt) => !hasSpecificImageAlt(alt)))
        ) {
          throw new Error(`${location} 配图缺少具体替代文本（禁止空值或“配图 N”占位）`)
        }
      }
    }
  }
}

export function validateLectureExampleBlocks(lecturePack, pack, subCode) {
  const questionsById = new Map(pack.questions.map((q) => [q.id, q]))
  let exampleIndex = 0
  for (const lecture of lecturePack.lectures) {
    for (const section of lecture.sections) {
      for (const block of section.blocks) {
        if (block.kind !== 'example') continue
        exampleIndex += 1
        const location = `${subCode}: 讲义 ${lecture.kpId}/${section.id} 第 ${exampleIndex} 个随堂例题`
        const { missingAnswer, optionLabels, optionTexts, answerLetters } = parseExerciseExample(block.text)
        if (missingAnswer) {
          throw new Error(`${location}缺少【答案】`)
        }
        if (block.text.includes('【解析】')) {
          const explanation = block.text.slice(block.text.indexOf('【解析】') + '【解析】'.length).trim()
          if (!explanation) {
            throw new Error(`${location}【解析】为空`)
          }
          if (/[：:]\s*$/.test(explanation)) {
            throw new Error(`${location}【解析】以冒号结尾，疑似解析续写溢出例题卡片`)
          }
          if (!EXAMPLE_EXPLANATION_END_RE.test(explanation)) {
            throw new Error(`${location}【解析】未以完整句子结尾，疑似解析续写溢出例题卡片`)
          }
        }
        const hasOptions = optionLabels.length > 0
        if (subCode !== 'fire_case' || hasOptions) {
          if (optionLabels.length < 2) {
            throw new Error(`${location}选项少于两个`)
          }
          const expectedLabels = optionLabels.map((_, index) => String.fromCharCode(65 + index)).join('')
          if (optionLabels.join('') !== expectedLabels) {
            throw new Error(`${location}选项字母必须为 A–E 递增且无重复`)
          }
        }
        if (block.linkedQuestionId !== undefined) {
          const question = questionsById.get(block.linkedQuestionId)
          if (!question) {
            throw new Error(`${location}关联的题目 ${block.linkedQuestionId} 不存在`)
          }
          if (question.correctOptionIds.length > 0) {
            if (!hasOptions) {
              throw new Error(`${location}关联客观题 ${question.id} 但缺少选项`)
            }
            const expectedAnswer = [...new Set(question.correctOptionIds.map((id) => id.trim().toUpperCase()))]
              .sort()
              .join('')
            if (answerLetters !== expectedAnswer) {
              throw new Error(
                `${location}【答案】${answerLetters || '空'} 与题库题目 ${question.id} 答案 ${expectedAnswer} 不一致`,
              )
            }
          }
          if (question.options.length > 0) {
            if (!hasOptions) {
              throw new Error(`${location}关联题目 ${question.id} 但缺少选项`)
            }
            const questionOptionsById = new Map(
              question.options.map((option) => [option.id.trim().toUpperCase(), option.text]),
            )
            const questionLabels = [...questionOptionsById.keys()].sort().join('')
            if (questionLabels !== [...optionLabels].sort().join('')) {
              throw new Error(`${location}选项字母与题库题目 ${question.id} 不一致`)
            }
            const mismatchedLabels = []
            for (const [label, questionText] of questionOptionsById) {
              if (!optionTextsEquivalent(optionTexts[label], questionText)) {
                mismatchedLabels.push(label)
              }
            }
            // 历史例题选项可能与题库存在个别 OCR/字形漂移；多数选项已被整体替换时必须降级为考点关联。
            if (mismatchedLabels.length >= 2 && mismatchedLabels.length * 2 >= questionOptionsById.size) {
              throw new Error(
                `${location}选项文本与题库题目 ${question.id} 不一致（${mismatchedLabels.join('、')}），已替换选项的例题应降级为考点关联`,
              )
            }
          }
        }
      }
    }
  }
}

function validatePackQuestion(q, ctx) {
  const { subCode, publicDir, packYears, kpMap, caseMaterialIds, seenQuestionIds, seenCanonical, seenSourceKeys } = ctx
  if (
    !q ||
    !Number.isSafeInteger(q.id) ||
    q.id <= 0 ||
    !Number.isSafeInteger(q.canonicalId) ||
    q.canonicalId <= 0 ||
    !Number.isSafeInteger(q.questionNo) ||
    q.questionNo <= 0 ||
    typeof q.sourceKey !== 'string' ||
    !q.sourceKey.trim() ||
    !Number.isInteger(q.questionNo) ||
    q.questionNo <= 0 ||
    typeof q.year !== 'string' ||
    typeof q.sourceLabel !== 'string' ||
    !isValidQuestionType(q.type) ||
    typeof q.stem !== 'string' ||
    typeof q.explanation !== 'string' ||
    !Array.isArray(q.kpIds) ||
    new Set(q.kpIds).size !== q.kpIds.length ||
    !q.kpIds.every((kpId) => kpMap.has(kpId)) ||
    (q.paperKey !== undefined && (typeof q.paperKey !== 'string' || !q.paperKey.trim())) ||
    (q.paperLabel !== undefined && (typeof q.paperLabel !== 'string' || !q.paperLabel.trim()))
  ) {
    throw new Error(`${subCode}: 题目格式错误 (id=${String(q?.id ?? 'unknown')})`)
  }
  if (seenQuestionIds.has(q.id)) {
    throw new Error(`${subCode}: 重复题目 id ${q.id}`)
  }
  seenQuestionIds.add(q.id)

  if (seenCanonical.has(q.canonicalId)) {
    throw new Error(`${subCode}: 跨科重复 canonicalId ${q.canonicalId}`)
  }
  seenCanonical.add(q.canonicalId)

  if (seenSourceKeys.has(q.sourceKey)) {
    throw new Error(`${subCode}: 跨科重复 sourceKey ${q.sourceKey}`)
  }
  seenSourceKeys.add(q.sourceKey)

  const trimmedStem = q.stem.trim()
  if (!trimmedStem) {
    throw new Error(`${subCode}: 题目 ${q.id} 题干为空`)
  }
  if (trimmedStem.endsWith('(')) {
    throw new Error(`${subCode}: 题目 ${q.id} 题干在 '(' 处截断`)
  }
  const trimmedExplanation = q.explanation.trim()
  if (!trimmedExplanation) {
    throw new Error(`${subCode}: 题目 ${q.id} 解析为空`)
  }
  if (q.caseId !== undefined) {
    if (typeof q.caseId !== 'string' || !caseMaterialIds.has(q.caseId)) {
      throw new Error(`${subCode}: 题目 ${q.id} 引用不存在的案例背景 ${String(q.caseId)}`)
    }
  }
  if (q.maxScore !== undefined && (!isValidHalfStepScore(q.maxScore) || q.maxScore <= 0)) {
    throw new Error(`${subCode}: 题目 ${q.id} maxScore 必须为大于 0 的 0.5 步长数字`)
  }

  const optIds = validateQuestionOptions(q, subCode, publicDir)
  validateQuestionImages(q, trimmedExplanation, subCode, publicDir)
  validateQuestionAnswersAndRubric(q, optIds, subCode)
  validateNoticeAnswerConsistency(q, subCode)

  for (const kpId of q.kpIds) {
    if (!kpMap.has(kpId)) {
      throw new Error(`${subCode}: 题目 ${q.id} 引用不存在的考点 ${kpId}`)
    }
    ctx.usedKpIds.add(kpId)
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
      throw new Error(`${subCode}: 题目 ${q.id} lectureRef 格式或归属无效`)
    }
  }

  if (q.notice?.level === 'substantive_issue' && q.isolated !== true) {
    throw new Error(`${subCode}: substantive_issue 题目 ${q.id} 必须标记 isolated: true`)
  }

  if (MISSING_TABLE_RE.test(q.explanation) && !q.explanation.includes('| --- |')) {
    const hasFallback = Boolean(
      q.notice ||
      (Array.isArray(q.imagePaths) && q.imagePaths.length > 0) ||
      (Array.isArray(q.explanationImagePaths) && q.explanationImagePaths.length > 0),
    )
    if (!hasFallback) {
      throw new Error(`${subCode}: 题目 ${q.id} 解析引用表格但缺少表格、题图或 notice 提示`)
    }
  }

  if (!packYears.includes(q.year)) {
    throw new Error(`${subCode}: 题目 ${q.id} 年份 ${q.year} 不在 pack.years 中`)
  }

  return {
    fullwidthTruncated: FULLWIDTH_TRUNCATED_RE.test(trimmedStem),
    placeholderExplanation: PLACEHOLDER_EXPLANATION_RE.test(trimmedExplanation),
  }
}

export function validateAndSummarizePack(
  pack,
  sub,
  publicDir,
  seenCanonical,
  seenSourceKeys,
  seenQuestionIds = new Set(),
) {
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

  const caseMaterialIds = validateCaseMaterials(pack.caseMaterials, pack.years, sub.code, publicDir)
  const usedKpIds = new Set()
  const yearSet = new Set()
  let eligibleCount = 0
  let fullwidthTruncatedCount = 0
  let placeholderExplanationCount = 0

  for (const q of pack.questions) {
    const flags = validatePackQuestion(q, {
      subCode: sub.code,
      publicDir,
      packYears: pack.years,
      kpMap,
      caseMaterialIds,
      seenQuestionIds,
      seenCanonical,
      seenSourceKeys,
      usedKpIds,
    })
    if (flags.fullwidthTruncated) fullwidthTruncatedCount += 1
    if (flags.placeholderExplanation) placeholderExplanationCount += 1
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
