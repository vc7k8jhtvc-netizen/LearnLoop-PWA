import type { ManifestSubject, PackManifest, SubjectPack } from '../types'
import {
  isAnswerSetSizeValid,
  isSafeDataImagePath,
  isSafeRelativeDataPath as isSafeRelativePackPath,
  isValidHalfStepScore,
  isValidQuestionType,
} from './dataContract.mjs'
import {
  assertPackCondition,
  computeShortSha256,
  deleteFromDataCache,
  fetchPackBuffer,
  getManifestDataStamp,
  getPackCacheEpoch,
  loadVerifiedJsonPack,
  normalizeLineEndingsToLfBytes,
  notifyPackCacheCleared,
  seedDataCache,
  setManifestDataStamp,
} from './packCache'
import { normalizeOptionIds } from './scoring'

export { computeShortSha256, getManifestDataStamp, normalizeLineEndingsToLfBytes }

const packCache = new Map<string, SubjectPack>()
const inFlightPacks = new Map<string, Promise<SubjectPack>>()
let manifestCache: PackManifest | null = null
let inFlightManifest: Promise<PackManifest> | null = null
const SHORT_SHA_RE = /^[0-9a-f]{12}$/
const DATE_STRING_RE = /^\d{4}-\d{2}-\d{2}$/
const NOTICE_ANSWER_RE =
  /(?:答案(?:应为|应是|应选|选|为|改为)|应选|改为)\s*[:：]?\s*([A-E](?:\s*[、,，/和与及]?\s*[A-E])*)/

function isValidDateString(value: unknown): boolean {
  if (typeof value !== 'string' || !DATE_STRING_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function isValidExamConfigShape(value: unknown): boolean {
  const config = value as Record<string, unknown> | undefined
  return Boolean(
    config &&
    typeof config === 'object' &&
    !Array.isArray(config) &&
    typeof config.fullScore === 'number' &&
    Number.isFinite(config.fullScore) &&
    config.fullScore > 0 &&
    typeof config.durationSec === 'number' &&
    Number.isFinite(config.durationSec) &&
    config.durationSec > 0 &&
    typeof config.paperSummary === 'string' &&
    config.paperSummary.trim().length > 0 &&
    (config.mockPolicy === undefined || (typeof config.mockPolicy === 'string' && config.mockPolicy.trim().length > 0)),
  )
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (typeof left !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqualJson(item, right[index]))
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).sort()
  const rightKeys = Object.keys(rightRecord).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => key === rightKeys[index] && deepEqualJson(leftRecord[key], rightRecord[key]))
}

function validateNoticeFieldsAndConflict(q: NonNullable<SubjectPack['questions'][number]>): void {
  if (q.notice === undefined) return
  assertPackCondition(
    Boolean(
      q.notice &&
      typeof q.notice === 'object' &&
      !Array.isArray(q.notice) &&
      typeof q.notice.level === 'string' &&
      q.notice.level.trim().length > 0 &&
      typeof q.notice.label === 'string' &&
      q.notice.label.trim().length > 0 &&
      typeof q.notice.detail === 'string' &&
      q.notice.detail.trim().length > 0,
    ),
    `题库包题目 ${String(q.id ?? '未知')} 的 notice 缺少有效的 level/label/detail`,
  )
  const noticeText = `${q.notice.label} ${q.notice.detail}`
  const match = noticeText.match(NOTICE_ANSWER_RE)
  if (!match) return
  const recommended = [...new Set(match[1].match(/[A-E]/g) ?? [])].sort().join('')
  const actual = [...new Set(q.correctOptionIds.map((id) => id.trim().toUpperCase()))].sort().join('')
  assertPackCondition(
    !recommended || recommended === actual,
    `题目 ${q.id} notice 明确推荐答案 ${recommended}，与 correctOptionIds ${actual} 不一致`,
  )
}

export function validateManifest(raw: unknown): PackManifest {
  assertPackCondition(raw && typeof raw === 'object', '题库索引格式无效：不是 JSON 对象')
  const obj = raw as Partial<PackManifest>
  assertPackCondition(obj.schemaVersion === 1, `题库索引版本不受支持：${String(obj.schemaVersion)}`)
  assertPackCondition(
    isValidDateString(obj.updatedAt),
    `题库索引 updatedAt 格式无效（需为 YYYY-MM-DD）：${String(obj.updatedAt)}`,
  )
  assertPackCondition(Array.isArray(obj.subjects) && obj.subjects.length > 0, '题库索引缺少有效科目列表')

  const seenCodes = new Set<string>()
  const seenFiles = new Set<string>()
  for (const sub of obj.subjects) {
    if (sub && typeof sub.code === 'string') {
      assertPackCondition(!seenCodes.has(sub.code), `题库索引存在重复科目代码：${sub.code}`)
      seenCodes.add(sub.code)
    }
    if (sub && typeof sub.file === 'string') {
      assertPackCondition(!seenFiles.has(sub.file), `题库索引存在重复文件：${sub.file}`)
      seenFiles.add(sub.file)
    }
    const validLecture =
      sub?.lectureFile === undefined ||
      (typeof sub.lectureFile === 'string' &&
        isSafeRelativePackPath(sub.lectureFile) &&
        typeof sub.lectureSha === 'string' &&
        SHORT_SHA_RE.test(sub.lectureSha))
    assertPackCondition(
      sub &&
        typeof sub.code === 'string' &&
        typeof sub.name === 'string' &&
        typeof sub.shortName === 'string' &&
        typeof sub.file === 'string' &&
        isSafeRelativePackPath(sub.file) &&
        typeof sub.sha === 'string' &&
        SHORT_SHA_RE.test(sub.sha) &&
        validLecture &&
        (sub.examConfig === undefined || isValidExamConfigShape(sub.examConfig)) &&
        typeof sub.questionCount === 'number' &&
        typeof sub.eligibleCount === 'number' &&
        typeof sub.kpCount === 'number' &&
        Array.isArray(sub.years) &&
        sub.years.every((y) => typeof y === 'string'),
      '题库索引存在字段缺失或路径非法的科目项',
    )
  }

  return obj as PackManifest
}

export function validateSubjectPack(raw: unknown, expected?: ManifestSubject): SubjectPack {
  assertPackCondition(raw && typeof raw === 'object', '题库包格式无效：不是 JSON 对象')
  const pack = raw as Partial<SubjectPack>
  assertPackCondition(pack.schemaVersion === 1, `题库包版本不受支持：${String(pack.schemaVersion)}`)
  assertPackCondition(
    pack.subject && typeof pack.subject.code === 'string' && typeof pack.subject.name === 'string',
    '题库包缺少科目元信息',
  )
  assertPackCondition(
    Array.isArray(pack.years) && pack.years.length > 0 && pack.years.every((y) => typeof y === 'string'),
    '题库包缺少有效年份列表',
  )
  assertPackCondition(Array.isArray(pack.knowledgePoints), '题库包缺少考点数据')
  assertPackCondition(Array.isArray(pack.questions) && pack.questions.length > 0, '题库包题目为空')
  assertPackCondition(
    pack.examConfig === undefined || isValidExamConfigShape(pack.examConfig),
    '题库包 examConfig 格式无效',
  )
  if (expected) {
    assertPackCondition(
      deepEqualJson(pack.examConfig, expected.examConfig),
      `题库 examConfig 与 manifest 不一致（${expected.code}）`,
    )
  }

  const kpIds = new Set<number>()
  for (const kp of pack.knowledgePoints) {
    const validPage = (value: unknown) =>
      value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
    const validPages =
      validPage(kp?.pageStart) &&
      validPage(kp?.pageEnd) &&
      (typeof kp?.pageStart !== 'number' || typeof kp?.pageEnd !== 'number' || kp.pageStart <= kp.pageEnd)
    assertPackCondition(
      kp &&
        Number.isInteger(kp.id) &&
        kp.id > 0 &&
        !kpIds.has(kp.id) &&
        typeof kp.code === 'string' &&
        kp.code.trim().length > 0 &&
        typeof kp.title === 'string' &&
        kp.title.trim().length > 0 &&
        typeof kp.kind === 'string' &&
        kp.kind.trim().length > 0 &&
        typeof kp.group === 'string' &&
        validPages,
      '题库包包含无效的考点记录',
    )
    kpIds.add(kp.id)
  }
  const packYears = new Set(pack.years)

  const caseMaterialIds = new Set<string>()
  if (pack.caseMaterials !== undefined) {
    assertPackCondition(Array.isArray(pack.caseMaterials), '题库包 caseMaterials 格式无效')
    for (const cm of pack.caseMaterials) {
      const validCmImages =
        cm?.imagePaths === undefined ||
        (Array.isArray(cm.imagePaths) &&
          cm.imagePaths.every((img) => typeof img === 'string' && isSafeDataImagePath(img)) &&
          (cm.imagePaths.length === 0 ||
            (Array.isArray(cm.imageAltTexts) &&
              cm.imageAltTexts.length === cm.imagePaths.length &&
              cm.imageAltTexts.every((alt) => typeof alt === 'string' && alt.trim().length > 0))))
      assertPackCondition(
        cm &&
          typeof cm.id === 'string' &&
          cm.id.trim().length > 0 &&
          !caseMaterialIds.has(cm.id) &&
          typeof cm.year === 'string' &&
          typeof cm.caseNo === 'number' &&
          (cm.kind === 'objective' || cm.kind === 'subjective') &&
          typeof cm.title === 'string' &&
          cm.title.trim().length > 0 &&
          typeof cm.content === 'string' &&
          cm.content.trim().length > 0 &&
          validCmImages,
        `题库包存在无效案例背景（id=${String((cm as { id?: unknown } | undefined)?.id ?? '未知')}）`,
      )
      caseMaterialIds.add(cm.id)
    }
  }

  let eligibleCount = 0
  const seenQuestionIds = new Set<number>()
  const seenCanonicalIds = new Set<number>()
  const seenSourceKeys = new Set<string>()
  for (const q of pack.questions) {
    const isShortAnswer = q?.type === 'short_answer'
    const validCaseRef = q?.caseId === undefined || (typeof q.caseId === 'string' && caseMaterialIds.has(q.caseId))
    const validMaxScore = q?.maxScore === undefined || (isValidHalfStepScore(q.maxScore) && q.maxScore > 0)
    const validOptions = isShortAnswer
      ? Array.isArray(q?.options) && q.options.length === 0
      : Array.isArray(q?.options) &&
        q.options.length > 0 &&
        q.options.every(
          (opt) =>
            opt &&
            typeof opt.id === 'string' &&
            opt.id.trim().length > 0 &&
            typeof opt.text === 'string' &&
            (opt.imagePath === undefined ||
              (typeof opt.imagePath === 'string' && isSafeDataImagePath(opt.imagePath))) &&
            (opt.imagePath === undefined ||
              (typeof opt.imageAltText === 'string' && opt.imageAltText.trim().length > 0)) &&
            (opt.imageAltText === undefined ||
              (typeof opt.imageAltText === 'string' && opt.imageAltText.trim().length > 0)),
        )
    const validStemImages =
      q?.imagePaths === undefined ||
      (Array.isArray(q.imagePaths) &&
        q.imagePaths.every((p) => typeof p === 'string' && isSafeDataImagePath(p)) &&
        (q.imagePaths.length === 0 ||
          (Array.isArray(q.imageAltTexts) &&
            q.imageAltTexts.length === q.imagePaths.length &&
            q.imageAltTexts.every((alt) => typeof alt === 'string' && alt.trim().length > 0))))
    const validExplanationImages =
      q?.explanationImagePaths === undefined ||
      (Array.isArray(q.explanationImagePaths) &&
        q.explanationImagePaths.every((p) => typeof p === 'string' && isSafeDataImagePath(p)) &&
        (q.explanationImagePaths.length === 0 ||
          (Array.isArray(q.explanationImageAltTexts) &&
            q.explanationImageAltTexts.length === q.explanationImagePaths.length &&
            q.explanationImageAltTexts.every((alt) => typeof alt === 'string' && alt.trim().length > 0))))
    const optionIds = validOptions ? new Set(q.options.map((opt) => opt.id.trim().toUpperCase())) : null
    const hasUniqueOptionIds = isShortAnswer || Boolean(optionIds && optionIds.size === q.options.length)
    const normalizedCorrectIds =
      Array.isArray(q?.correctOptionIds) &&
      q.correctOptionIds.every((cid) => typeof cid === 'string' && Boolean(optionIds?.has(cid.trim().toUpperCase())))
        ? q.correctOptionIds.map((cid) => cid.trim().toUpperCase())
        : null
    const uniqueCorrectIds = normalizedCorrectIds ? new Set(normalizedCorrectIds) : null
    const validCorrectIds = isShortAnswer
      ? Array.isArray(q?.correctOptionIds) && q.correctOptionIds.length === 0
      : Boolean(
          normalizedCorrectIds &&
          uniqueCorrectIds &&
          normalizedCorrectIds.length > 0 &&
          uniqueCorrectIds.size === normalizedCorrectIds.length &&
          ((q?.type === 'single_choice' && normalizedCorrectIds.length === 1) ||
            (q?.type === 'multiple_choice' &&
              normalizedCorrectIds.length >= 2 &&
              normalizedCorrectIds.length <= (q?.options?.length ?? 0)) ||
            (q?.type === 'indefinite_choice' &&
              normalizedCorrectIds.length >= 1 &&
              normalizedCorrectIds.length <= (q?.options?.length ?? 0))),
        )
    let validRubric = !isShortAnswer
    if (isShortAnswer) {
      validRubric = Boolean(
        typeof q?.referenceAnswer === 'string' &&
        q.referenceAnswer.trim().length > 0 &&
        isValidHalfStepScore(q?.maxScore) &&
        (q.maxScore as number) > 0 &&
        Array.isArray(q?.rubric) &&
        q.rubric.length > 0,
      )
    }
    if (validRubric && isShortAnswer && q?.rubric) {
      const rubricIds = new Set<string>()
      let rubricScoreSum = 0
      validRubric = q.rubric.every((r) => {
        const validItem = Boolean(
          r &&
          typeof r.id === 'string' &&
          r.id.trim().length > 0 &&
          !rubricIds.has(r.id.trim()) &&
          typeof r.text === 'string' &&
          r.text.trim().length > 0 &&
          isValidHalfStepScore(r.score) &&
          r.score > 0,
        )
        if (!validItem) return false
        rubricIds.add(r.id.trim())
        rubricScoreSum += r.score
        return true
      })
      if (validRubric) {
        validRubric = Math.abs(rubricScoreSum - (q.maxScore as number)) <= 1e-6
      }
    }
    const rawKpIds = q?.kpIds
    const validKpIds =
      Array.isArray(rawKpIds) &&
      new Set(rawKpIds).size === rawKpIds.length &&
      rawKpIds.every((kpId) => typeof kpId === 'number' && kpIds.has(kpId))
    const lectureRef = q?.lectureRef
    const validLectureRef =
      !q ||
      lectureRef === undefined ||
      (lectureRef !== null &&
        typeof lectureRef === 'object' &&
        typeof lectureRef.kpId === 'number' &&
        kpIds.has(lectureRef.kpId) &&
        Array.isArray(rawKpIds) &&
        rawKpIds.includes(lectureRef.kpId) &&
        Number.isInteger(lectureRef.page) &&
        lectureRef.page > 0 &&
        (lectureRef.matchType === 'verbatim' || lectureRef.matchType === 'topic') &&
        (lectureRef.sectionId === undefined || typeof lectureRef.sectionId === 'string') &&
        (lectureRef.sectionTitle === undefined || typeof lectureRef.sectionTitle === 'string'))
    assertPackCondition(
      q &&
        Number.isSafeInteger(q.id) &&
        q.id > 0 &&
        Number.isSafeInteger(q.canonicalId) &&
        q.canonicalId > 0 &&
        Number.isSafeInteger(q.questionNo) &&
        q.questionNo > 0 &&
        typeof q.sourceKey === 'string' &&
        q.sourceKey.trim().length > 0 &&
        typeof q.year === 'string' &&
        (q.paperKey === undefined || (typeof q.paperKey === 'string' && q.paperKey.trim().length > 0)) &&
        (q.paperLabel === undefined || (typeof q.paperLabel === 'string' && q.paperLabel.trim().length > 0)) &&
        packYears.has(q.year) &&
        typeof q.sourceLabel === 'string' &&
        isValidQuestionType(q.type) &&
        typeof q.stem === 'string' &&
        q.stem.trim().length > 0 &&
        typeof q.explanation === 'string' &&
        q.explanation.trim().length > 0 &&
        validCaseRef &&
        validMaxScore &&
        validOptions &&
        hasUniqueOptionIds &&
        validStemImages &&
        validExplanationImages &&
        validCorrectIds &&
        validRubric &&
        validKpIds &&
        validLectureRef,
      `题库包存在格式错误的题目（id=${String((q as { id?: unknown } | undefined)?.id ?? '未知')}）`,
    )
    validateNoticeFieldsAndConflict(q)
    assertPackCondition(
      !(q.notice?.level === 'substantive_issue' && q.isolated !== true),
      `substantive_issue 题目 ${q.id} 必须标记 isolated 为 true`,
    )
    assertPackCondition(!seenQuestionIds.has(q.id), `题库包存在重复题目 id：${q.id}`)
    seenQuestionIds.add(q.id)
    assertPackCondition(!seenCanonicalIds.has(q.canonicalId), `题库包存在重复 canonicalId：${q.canonicalId}`)
    seenCanonicalIds.add(q.canonicalId)
    assertPackCondition(!seenSourceKeys.has(q.sourceKey), `题库包存在重复 sourceKey：${q.sourceKey}`)
    seenSourceKeys.add(q.sourceKey)
    const rawAccepted = q.acceptedAnswerSets
    if (rawAccepted !== undefined) {
      assertPackCondition(
        Array.isArray(rawAccepted) && rawAccepted.length > 0,
        `题库包题目 ${q.id} 的 acceptedAnswerSets 必须为非空数组`,
      )
      const normalizedSets: string[][] = []
      for (const rawSet of rawAccepted) {
        assertPackCondition(
          Array.isArray(rawSet) && rawSet.length > 0,
          `题库包题目 ${q.id} 的 acceptedAnswerSets 包含空集合或非法项`,
        )
        assertPackCondition(
          rawSet.every((id) => typeof id === 'string' && id.trim().length > 0),
          `题库包题目 ${q.id} 的 acceptedAnswerSets 包含非法选项`,
        )
        const normalized = normalizeOptionIds(rawSet)
        assertPackCondition(
          normalized.length === rawSet.length,
          `题库包题目 ${q.id} 的 acceptedAnswerSets 包含重复选项`,
        )
        assertPackCondition(
          normalized.every((id) => Boolean(optionIds?.has(id))),
          `题库包题目 ${q.id} 的 acceptedAnswerSets 包含不存在的选项`,
        )
        assertPackCondition(
          isAnswerSetSizeValid(q.type, normalized.length),
          `题库包题目 ${q.id} 的 acceptedAnswerSets 选项数量无效`,
        )
        normalizedSets.push(normalized)
      }
      q.acceptedAnswerSets = normalizedSets
    }
    if (!q.isolated) eligibleCount += 1
  }

  if (expected) {
    assertPackCondition(
      pack.subject.code === expected.code,
      `题库科目不匹配：期望 ${expected.code}，实际 ${pack.subject.code}`,
    )
    assertPackCondition(
      pack.questions.length === expected.questionCount,
      `题库总题量校验失败（${expected.code}）：期望 ${expected.questionCount}，实际 ${pack.questions.length}`,
    )
    assertPackCondition(
      eligibleCount === expected.eligibleCount,
      `可出题数量校验失败（${expected.code}）：期望 ${expected.eligibleCount}，实际 ${eligibleCount}`,
    )
    assertPackCondition(
      pack.knowledgePoints.length === expected.kpCount,
      `考点数量校验失败（${expected.code}）：期望 ${expected.kpCount}，实际 ${pack.knowledgePoints.length}`,
    )
    const expectedYears = [...expected.years].sort().join(',')
    const actualYears = [...pack.years].sort().join(',')
    assertPackCondition(
      expectedYears === actualYears,
      `题库年份校验失败（${expected.code}）：期望 [${expectedYears}]，实际 [${actualYears}]`,
    )
  }

  return pack as SubjectPack
}

export async function loadManifest(): Promise<PackManifest> {
  if (manifestCache) return manifestCache
  if (inFlightManifest) return inFlightManifest

  const manifestUrl = './data/manifest.json'
  const startEpoch = getPackCacheEpoch()
  const fetchAndValidate = async (cacheMode: RequestCache) => {
    const buf = await fetchPackBuffer(manifestUrl, '题库索引', cacheMode)
    const stamp = await computeShortSha256(buf)
    if (!stamp) {
      throw new Error('题库索引完整性校验失败：当前环境缺少 Web Crypto 支持，无法完成 SHA-256 校验')
    }
    const rawText = new TextDecoder('utf-8').decode(buf)
    const raw: unknown = JSON.parse(rawText)
    return { buffer: buf, stamp, manifest: validateManifest(raw) }
  }

  const promise = (async () => {
    const controlled = Boolean(typeof navigator !== 'undefined' && navigator.serviceWorker?.controller)
    let usedReload = false
    let result: Awaited<ReturnType<typeof fetchAndValidate>>
    try {
      result = await fetchAndValidate(controlled ? 'default' : 'no-cache')
    } catch (firstError) {
      // A malformed or content-type-poisoned JSON response can otherwise remain
      // permanently pinned in the Cache Storage bucket. Evict and bypass HTTP cache once.
      await deleteFromDataCache(manifestUrl, getManifestDataStamp())
      usedReload = true
      try {
        result = await fetchAndValidate('reload')
      } catch {
        throw firstError
      }
    }
    if (startEpoch === getPackCacheEpoch()) {
      await seedDataCache(manifestUrl, result.buffer, usedReload, result.stamp)
      setManifestDataStamp(result.stamp)
      manifestCache = result.manifest
    }
    return result.manifest
  })().finally(() => {
    if (inFlightManifest === promise) {
      inFlightManifest = null
    }
  })

  inFlightManifest = promise
  return promise
}

export async function loadSubjectPack(file: string, expected?: ManifestSubject): Promise<SubjectPack> {
  return loadVerifiedJsonPack({
    file,
    invalidPathMessage: `题库路径非法：${file}`,
    expectedSha: expected?.sha,
    integrityLabel: expected?.shortName ?? expected?.code ?? file,
    packLabel: '题库',
    cache: packCache,
    inFlight: inFlightPacks,
    validate: (parsed) => validateSubjectPack(parsed, expected),
  })
}

export function clearPackCache(file?: string): void {
  if (file) {
    packCache.delete(file)
    inFlightPacks.delete(file)
    notifyPackCacheCleared(file)
    return
  }
  manifestCache = null
  inFlightManifest = null
  packCache.clear()
  inFlightPacks.clear()
  notifyPackCacheCleared()
}
