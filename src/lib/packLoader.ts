import type { ManifestSubject, PackManifest, SubjectLecturePack, SubjectPack } from '../types'
import { normalizeAcceptedAnswerSets } from './scoring'
import {
  isSafeRelativeDataPath as isSafeRelativePackPath,
  isValidHalfStepScore,
  isValidQuestionType,
} from './dataContract.mjs'

const DATA_CACHE_PREFIX = 'learnloop-pwa-data-'
const packCache = new Map<string, SubjectPack>()
const inFlightPacks = new Map<string, Promise<SubjectPack>>()
const lecturePackCache = new Map<string, SubjectLecturePack>()
const inFlightLecturePacks = new Map<string, Promise<SubjectLecturePack>>()
let manifestCache: PackManifest | null = null
let manifestDataStamp: string | null = null
let inFlightManifest: Promise<PackManifest> | null = null
let cacheEpoch = 0
let warnedNoSubtleCrypto = false

function assertCondition(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message)
}

export function normalizeLineEndingsToLfBytes(bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const out = new Uint8Array(view.length)
  let writeIdx = 0
  for (let i = 0; i < view.length; i++) {
    if (view[i] === 0x0d) {
      let end = i
      while (view[end + 1] === 0x0d) end += 1
      if (view[end + 1] === 0x0a) {
        i = end + 1
        out[writeIdx++] = 0x0a
      } else {
        out.fill(0x0a, writeIdx, writeIdx + end - i + 1)
        writeIdx += end - i + 1
        i = end
      }
    } else {
      out[writeIdx++] = view[i]
    }
  }
  return out.subarray(0, writeIdx)
}

export async function computeShortSha256(bytes: ArrayBuffer | Uint8Array): Promise<string | null> {
  if (!globalThis.crypto?.subtle) {
    if (!warnedNoSubtleCrypto) {
      warnedNoSubtleCrypto = true
      console.warn('[packLoader] crypto.subtle 不可用，已跳过题库 SHA-256 完整性校验')
    }
    return null
  }
  const normalized = normalizeLineEndingsToLfBytes(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', normalized)
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return hex.slice(0, 12)
}

export function getManifestDataStamp(): string | null {
  return manifestDataStamp
}

export function validateManifest(raw: unknown): PackManifest {
  assertCondition(raw && typeof raw === 'object', '题库索引格式无效：不是 JSON 对象')
  const obj = raw as Partial<PackManifest>
  assertCondition(obj.schemaVersion === 1, `题库索引版本不受支持：${String(obj.schemaVersion)}`)
  assertCondition(Array.isArray(obj.subjects) && obj.subjects.length > 0, '题库索引缺少有效科目列表')

  for (const sub of obj.subjects) {
    const validLecture =
      sub?.lectureFile === undefined ||
      (typeof sub.lectureFile === 'string' &&
        isSafeRelativePackPath(sub.lectureFile) &&
        typeof sub.lectureSha === 'string' &&
        sub.lectureSha.trim().length > 0)
    assertCondition(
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
  assertCondition(raw && typeof raw === 'object', '题库包格式无效：不是 JSON 对象')
  const pack = raw as Partial<SubjectPack>
  assertCondition(pack.schemaVersion === 1, `题库包版本不受支持：${String(pack.schemaVersion)}`)
  assertCondition(
    pack.subject && typeof pack.subject.code === 'string' && typeof pack.subject.name === 'string',
    '题库包缺少科目元信息',
  )
  assertCondition(
    Array.isArray(pack.years) && pack.years.length > 0 && pack.years.every((y) => typeof y === 'string'),
    '题库包缺少有效年份列表',
  )
  assertCondition(Array.isArray(pack.knowledgePoints), '题库包缺少考点数据')
  assertCondition(Array.isArray(pack.questions) && pack.questions.length > 0, '题库包题目为空')

  for (const kp of pack.knowledgePoints) {
    assertCondition(
      kp && typeof kp.id === 'number' && typeof kp.code === 'string' && typeof kp.title === 'string',
      '题库包包含无效的考点记录',
    )
  }

  const caseMaterialIds = new Set<string>()
  if (pack.caseMaterials !== undefined) {
    assertCondition(Array.isArray(pack.caseMaterials), '题库包 caseMaterials 格式无效')
    for (const cm of pack.caseMaterials) {
      const validCmImages =
        cm?.imagePaths === undefined ||
        (Array.isArray(cm.imagePaths) &&
          cm.imagePaths.every((img) => typeof img === 'string' && isSafeRelativePackPath(img)))
      assertCondition(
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
    assertCondition(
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
    assertCondition(
      pack.subject.code === expected.code,
      `题库科目不匹配：期望 ${expected.code}，实际 ${pack.subject.code}`,
    )
    assertCondition(
      pack.questions.length === expected.questionCount,
      `题库总题量校验失败（${expected.code}）：期望 ${expected.questionCount}，实际 ${pack.questions.length}`,
    )
    assertCondition(
      eligibleCount === expected.eligibleCount,
      `可出题数量校验失败（${expected.code}）：期望 ${expected.eligibleCount}，实际 ${eligibleCount}`,
    )
    assertCondition(
      pack.knowledgePoints.length === expected.kpCount,
      `考点数量校验失败（${expected.code}）：期望 ${expected.kpCount}，实际 ${pack.knowledgePoints.length}`,
    )
    const expectedYears = [...expected.years].sort().join(',')
    const actualYears = [...pack.years].sort().join(',')
    assertCondition(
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
  const startEpoch = cacheEpoch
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
      await deleteFromDataCache(manifestUrl, manifestDataStamp)
      usedReload = true
      try {
        result = await fetchAndValidate('reload')
      } catch {
        throw firstError
      }
    }
    if (startEpoch === cacheEpoch) {
      await seedDataCache(manifestUrl, result.buffer, usedReload, result.stamp)
      manifestDataStamp = result.stamp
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

async function fetchPackBuffer(
  url: string,
  file: string,
  cacheMode?: RequestCache,
  stamp?: string | null,
): Promise<ArrayBuffer> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`加载 ${file} 超时，请检查网络后重试`))
      controller?.abort()
    }, 20_000)
  })
  const download = async () => {
    const useStamp = stamp && globalThis.navigator?.serviceWorker?.controller
    const res = await fetch(url, {
      signal: controller?.signal,
      ...(cacheMode ? { cache: cacheMode } : {}),
      ...(useStamp ? { headers: { 'X-LearnLoop-Data-Stamp': stamp } } : {}),
    })
    if (!res.ok) throw new Error(`无法加载 ${file}（HTTP ${res.status}）`)
    return await res.arrayBuffer()
  }
  try {
    return await Promise.race([download(), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function readFromDataCache(url: string, stamp: string | null): Promise<ArrayBuffer | null> {
  if (!stamp || typeof caches === 'undefined' || typeof caches.open !== 'function') {
    return null
  }
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    return null
  }
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  if (!baseUrl) return null
  try {
    const fullUrl = new URL(url, baseUrl).href
    const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
    const hit = await cache.match(fullUrl, { ignoreVary: true })
    return hit ? await hit.arrayBuffer() : null
  } catch {
    return null
  }
}

async function deleteFromDataCache(url: string, stamp: string | null): Promise<void> {
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  const fullUrl = baseUrl ? new URL(url, baseUrl).href : url

  const controller = globalThis.navigator?.serviceWorker?.controller
  if (controller) {
    try {
      if (stamp) {
        controller.postMessage({ type: 'EVICT_DATA_CACHE', url: fullUrl, stamp })
      } else if (url === './data/manifest.json') {
        controller.postMessage({ type: 'EVICT_DATA_CACHE', url: fullUrl })
      }
    } catch {
      // Best-effort SW eviction notification.
    }
    return
  }

  if (stamp && typeof caches !== 'undefined' && typeof caches.open === 'function' && baseUrl) {
    try {
      const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
      await cache.delete(fullUrl, { ignoreVary: true })
    } catch {
      // Best-effort eviction
    }
  }
}

async function seedDataCache(
  url: string,
  buffer: ArrayBuffer,
  forceOverwrite: boolean,
  stamp: string | null,
): Promise<void> {
  if (!stamp || typeof caches === 'undefined' || typeof caches.open !== 'function') {
    return
  }
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  if (!baseUrl) return
  try {
    const fullUrl = new URL(url, baseUrl).href
    const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
    if (!forceOverwrite) {
      const existing = await cache.match(fullUrl, { ignoreVary: true })
      if (existing) return
    }
    await cache.put(
      fullUrl,
      new Response(buffer, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    )
  } catch {
    // Best-effort SW data cache seeding; never block or fail pack loading
  }
}

export async function loadSubjectPack(file: string, expected?: ManifestSubject): Promise<SubjectPack> {
  assertCondition(isSafeRelativePackPath(file), `题库路径非法：${file}`)
  const cached = packCache.get(file)
  if (cached) return cached

  const pending = inFlightPacks.get(file)
  if (pending) return pending

  const startEpoch = cacheEpoch
  const capturedStamp = manifestDataStamp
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
    if (startEpoch === cacheEpoch) {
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

const VALID_LECTURE_BLOCK_KINDS = new Set(['heading', 'text', 'table', 'example', 'note'])

function isValidLectureTableData(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const tbl = raw as Record<string, unknown>
  if (tbl.caption !== undefined && typeof tbl.caption !== 'string') return false
  if (tbl.keyValue !== undefined && typeof tbl.keyValue !== 'boolean') return false
  if (!Array.isArray(tbl.rows) || tbl.rows.length === 0) return false
  for (const row of tbl.rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    const r = row as Record<string, unknown>
    if (r.isHeader !== undefined && typeof r.isHeader !== 'boolean') return false
    if (!Array.isArray(r.cells) || r.cells.length === 0) return false
    for (const cell of r.cells) {
      if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return false
      const c = cell as Record<string, unknown>
      if (typeof c.text !== 'string') return false
      if (c.isHeader !== undefined && typeof c.isHeader !== 'boolean') return false
      if (c.rowSpan !== undefined && (typeof c.rowSpan !== 'number' || !Number.isInteger(c.rowSpan) || c.rowSpan < 1)) {
        return false
      }
      if (c.colSpan !== undefined && (typeof c.colSpan !== 'number' || !Number.isInteger(c.colSpan) || c.colSpan < 1)) {
        return false
      }
    }
  }
  return true
}

export function validateLecturePack(raw: unknown, expectedSubjectCode?: string): SubjectLecturePack {
  assertCondition(raw && typeof raw === 'object', '讲义包格式无效：不是 JSON 对象')
  const pack = raw as Partial<SubjectLecturePack>
  assertCondition(pack.schemaVersion === 1, `讲义包版本不受支持：${String(pack.schemaVersion)}`)
  assertCondition(typeof pack.subjectCode === 'string' && pack.subjectCode.trim().length > 0, '讲义包缺少科目编码')
  if (expectedSubjectCode) {
    assertCondition(
      pack.subjectCode === expectedSubjectCode,
      `讲义包科目不匹配：期望 ${expectedSubjectCode}，实际 ${pack.subjectCode}`,
    )
  }
  assertCondition(typeof pack.sourceTitle === 'string', '讲义包缺少来源标题')
  assertCondition(Array.isArray(pack.lectures) && pack.lectures.length > 0, '讲义包内容为空')

  for (const lec of pack.lectures) {
    assertCondition(
      lec &&
        typeof lec.kpId === 'number' &&
        typeof lec.code === 'string' &&
        typeof lec.lessonNo === 'number' &&
        typeof lec.title === 'string' &&
        typeof lec.chapter === 'string' &&
        typeof lec.pageStart === 'number' &&
        Number.isFinite(lec.pageStart) &&
        typeof lec.pageEnd === 'number' &&
        Number.isFinite(lec.pageEnd) &&
        lec.pageStart <= lec.pageEnd &&
        Array.isArray(lec.outline) &&
        lec.outline.every((item) => typeof item === 'string') &&
        Array.isArray(lec.sections),
      `讲义包存在无效讲次（kpId=${String((lec as { kpId?: unknown } | undefined)?.kpId ?? '未知')}）`,
    )
    for (const sec of lec.sections) {
      assertCondition(
        sec &&
          typeof sec.id === 'string' &&
          typeof sec.title === 'string' &&
          typeof sec.pageStart === 'number' &&
          Number.isFinite(sec.pageStart) &&
          typeof sec.pageEnd === 'number' &&
          Number.isFinite(sec.pageEnd) &&
          sec.pageStart <= sec.pageEnd &&
          Array.isArray(sec.blocks) &&
          sec.blocks.every(
            (b) =>
              b &&
              VALID_LECTURE_BLOCK_KINDS.has(b.kind) &&
              typeof b.page === 'number' &&
              Number.isFinite(b.page) &&
              typeof b.text === 'string' &&
              (b.table === undefined || isValidLectureTableData(b.table)) &&
              (b.linkedQuestionId === undefined ||
                (typeof b.linkedQuestionId === 'number' &&
                  Number.isInteger(b.linkedQuestionId) &&
                  b.linkedQuestionId > 0)),
          ),
        `讲义包存在无效小节（kpId=${lec.kpId}）`,
      )
    }
  }

  return pack as SubjectLecturePack
}

export async function loadSubjectLecturePack(
  file: string,
  expected?: { sha?: string; subjectCode?: string; shortName?: string },
): Promise<SubjectLecturePack> {
  assertCondition(isSafeRelativePackPath(file), `讲义路径非法：${file}`)
  const cached = lecturePackCache.get(file)
  if (cached) return cached

  const pending = inFlightLecturePacks.get(file)
  if (pending) return pending

  const startEpoch = cacheEpoch
  const capturedStamp = manifestDataStamp
  const promise = (async () => {
    const url = file.startsWith('./') ? file : `./${file}`
    const cachedBuf = await readFromDataCache(url, capturedStamp)
    let buffer = cachedBuf ?? (await fetchPackBuffer(url, file, undefined, capturedStamp))
    let reloadedFromNetwork = false
    if (expected?.sha) {
      let actualSha = await computeShortSha256(buffer)
      if (actualSha && actualSha !== expected.sha) {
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
        const label = expected.shortName ?? expected.subjectCode ?? file
        throw new Error(`讲义完整性校验失败（${label}）：期望 SHA ${expected.sha}，实际 ${actualSha}`)
      }
    }

    let pack: SubjectLecturePack
    try {
      const rawText = new TextDecoder('utf-8').decode(buffer)
      const parsed: unknown = JSON.parse(rawText)
      pack = validateLecturePack(parsed, expected?.subjectCode)
    } catch (err) {
      await deleteFromDataCache(url, capturedStamp)
      throw err
    }
    if (startEpoch === cacheEpoch) {
      await seedDataCache(url, buffer, reloadedFromNetwork, capturedStamp)
      lecturePackCache.set(file, pack)
    }
    return pack
  })().finally(() => {
    if (inFlightLecturePacks.get(file) === promise) {
      inFlightLecturePacks.delete(file)
    }
  })

  inFlightLecturePacks.set(file, promise)
  return promise
}

export function clearPackCache(file?: string): void {
  if (file) {
    packCache.delete(file)
    inFlightPacks.delete(file)
    lecturePackCache.delete(file)
    inFlightLecturePacks.delete(file)
    return
  }
  cacheEpoch += 1
  manifestCache = null
  manifestDataStamp = null
  inFlightManifest = null
  warnedNoSubtleCrypto = false
  packCache.clear()
  inFlightPacks.clear()
  lecturePackCache.clear()
  inFlightLecturePacks.clear()
}
