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

export function validateManifest(raw: unknown): PackManifest {
  assertPackCondition(raw && typeof raw === 'object', '题库索引格式无效：不是 JSON 对象')
  const obj = raw as Partial<PackManifest>
  assertPackCondition(obj.schemaVersion === 1, `题库索引版本不受支持：${String(obj.schemaVersion)}`)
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
        (sub.examConfig === undefined ||
          (sub.examConfig &&
            typeof sub.examConfig === 'object' &&
            typeof sub.examConfig.fullScore === 'number' &&
            sub.examConfig.fullScore > 0 &&
            typeof sub.examConfig.durationSec === 'number' &&
            sub.examConfig.durationSec > 0 &&
            typeof sub.examConfig.paperSummary === 'string')) &&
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
          cm.imagePaths.every((img) => typeof img === 'string' && isSafeDataImagePath(img)))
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
      (Array.isArray(q.imagePaths) && q.imagePaths.every((p) => typeof p === 'string' && isSafeDataImagePath(p)))
    const validExplanationImages =
      q?.explanationImagePaths === undefined ||
      (Array.isArray(q.explanationImagePaths) &&
        q.explanationImagePaths.every((p) => typeof p === 'string' && isSafeDataImagePath(p)))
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
    const validRubric =
      !isShortAnswer ||
      (typeof q?.referenceAnswer === 'string' &&
        q.referenceAnswer.trim().length > 0 &&
        isValidHalfStepScore(q?.maxScore) &&
        (q.maxScore as number) > 0 &&
        Array.isArray(q?.rubric) &&
        q.rubric.length > 0 &&
        q.rubric.every(
          (r) =>
            r &&
            typeof r.id === 'string' &&
            r.id.trim().length > 0 &&
            typeof r.text === 'string' &&
            r.text.trim().length > 0 &&
            isValidHalfStepScore(r.score) &&
            r.score > 0,
        ))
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
