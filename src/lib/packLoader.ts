import type { ManifestSubject, PackManifest, SubjectPack } from '../types'
import {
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
  normalizeLineEndingsToLfBytes,
  notifyPackCacheCleared,
  readFromDataCache,
  seedDataCache,
  setManifestDataStamp,
} from './packCache'
import { normalizeAcceptedAnswerSets } from './scoring'

export { computeShortSha256, getManifestDataStamp, normalizeLineEndingsToLfBytes }

const packCache = new Map<string, SubjectPack>()
const inFlightPacks = new Map<string, Promise<SubjectPack>>()
let manifestCache: PackManifest | null = null
let inFlightManifest: Promise<PackManifest> | null = null

export function validateManifest(raw: unknown): PackManifest {
  assertPackCondition(raw && typeof raw === 'object', '题库索引格式无效：不是 JSON 对象')
  const obj = raw as Partial<PackManifest>
  assertPackCondition(obj.schemaVersion === 1, `题库索引版本不受支持：${String(obj.schemaVersion)}`)
  assertPackCondition(Array.isArray(obj.subjects) && obj.subjects.length > 0, '题库索引缺少有效科目列表')

  for (const sub of obj.subjects) {
    const validLecture =
      sub?.lectureFile === undefined ||
      (typeof sub.lectureFile === 'string' &&
        isSafeRelativePackPath(sub.lectureFile) &&
        typeof sub.lectureSha === 'string' &&
        sub.lectureSha.trim().length > 0)
    assertPackCondition(
      sub &&
        typeof sub.code === 'string' &&
        typeof sub.name === 'string' &&
        typeof sub.shortName === 'string' &&
        typeof sub.file === 'string' &&
        isSafeRelativePackPath(sub.file) &&
        typeof sub.sha === 'string' &&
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

  for (const kp of pack.knowledgePoints) {
    assertPackCondition(
      kp && typeof kp.id === 'number' && typeof kp.code === 'string' && typeof kp.title === 'string',
      '题库包包含无效的考点记录',
    )
  }

  const caseMaterialIds = new Set<string>()
  if (pack.caseMaterials !== undefined) {
    assertPackCondition(Array.isArray(pack.caseMaterials), '题库包 caseMaterials 格式无效')
    for (const cm of pack.caseMaterials) {
      const validCmImages =
        cm?.imagePaths === undefined ||
        (Array.isArray(cm.imagePaths) &&
          cm.imagePaths.every((img) => typeof img === 'string' && isSafeRelativePackPath(img)))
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
              (typeof opt.imagePath === 'string' && isSafeRelativePackPath(opt.imagePath))),
        )
    const validStemImages =
      q?.imagePaths === undefined ||
      (Array.isArray(q.imagePaths) && q.imagePaths.every((p) => typeof p === 'string' && isSafeRelativePackPath(p)))
    const validExplanationImages =
      q?.explanationImagePaths === undefined ||
      (Array.isArray(q.explanationImagePaths) &&
        q.explanationImagePaths.every((p) => typeof p === 'string' && isSafeRelativePackPath(p)))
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
    assertPackCondition(
      q &&
        typeof q.id === 'number' &&
        typeof q.canonicalId === 'number' &&
        typeof q.questionNo === 'number' &&
        typeof q.year === 'string' &&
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
        Array.isArray(q.kpIds),
      `题库包存在格式错误的题目（id=${String((q as { id?: unknown } | undefined)?.id ?? '未知')}）`,
    )
    if (q.acceptedAnswerSets !== undefined) {
      const accepted = normalizeAcceptedAnswerSets(q.type, q.acceptedAnswerSets, optionIds ?? undefined)
      if (accepted.length) q.acceptedAnswerSets = accepted
      else delete q.acceptedAnswerSets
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
  assertPackCondition(isSafeRelativePackPath(file), `题库路径非法：${file}`)
  const cached = packCache.get(file)
  if (cached) return cached

  const pending = inFlightPacks.get(file)
  if (pending) return pending

  const startEpoch = getPackCacheEpoch()
  const capturedStamp = getManifestDataStamp()
  const promise = (async () => {
    const url = file.startsWith('./') ? file : `./${file}`
    const cachedBuf = await readFromDataCache(url, capturedStamp)
    let buffer = cachedBuf ?? (await fetchPackBuffer(url, file, undefined, capturedStamp))
    let reloadedFromNetwork = false
    if (expected?.sha) {
      let actualSha = await computeShortSha256(buffer)
      if (actualSha && actualSha !== expected.sha) {
        // Retry once bypassing stale HTTP/proxy cache before surfacing an integrity error
        try {
          const freshBuffer = await fetchPackBuffer(url, file, 'reload', capturedStamp)
          const freshSha = await computeShortSha256(freshBuffer)
          if (!freshSha || freshSha === expected.sha) {
            buffer = freshBuffer
            actualSha = freshSha
            reloadedFromNetwork = true
          } else {
            actualSha = freshSha
          }
        } catch {
          // Keep original SHA mismatch error when offline or reload fails
        }
      }
      if (actualSha && actualSha !== expected.sha) {
        await deleteFromDataCache(url, capturedStamp)
        throw new Error(`题库完整性校验失败（${expected.shortName}）：期望 SHA ${expected.sha}，实际 ${actualSha}`)
      }
    }

    let pack: SubjectPack
    try {
      const rawText = new TextDecoder('utf-8').decode(buffer)
      const parsed: unknown = JSON.parse(rawText)
      pack = validateSubjectPack(parsed, expected)
    } catch (err) {
      await deleteFromDataCache(url, capturedStamp)
      throw err
    }
    if (startEpoch === getPackCacheEpoch()) {
      await seedDataCache(url, buffer, reloadedFromNetwork, capturedStamp)
      packCache.set(file, pack)
    }
    return pack
  })().finally(() => {
    if (inFlightPacks.get(file) === promise) {
      inFlightPacks.delete(file)
    }
  })

  inFlightPacks.set(file, promise)
  return promise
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
