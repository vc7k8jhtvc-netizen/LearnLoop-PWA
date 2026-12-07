import type { SubjectLecturePack } from '../types'
import { isSafeRelativeDataPath as isSafeRelativePackPath } from './dataContract.mjs'
import {
  assertPackCondition,
  computeShortSha256,
  deleteFromDataCache,
  fetchPackBuffer,
  getManifestDataStamp,
  getPackCacheEpoch,
  readFromDataCache,
  registerPackCacheClearer,
  seedDataCache,
} from './packCache'

const lecturePackCache = new Map<string, SubjectLecturePack>()
const inFlightLecturePacks = new Map<string, Promise<SubjectLecturePack>>()

registerPackCacheClearer((file) => {
  if (file) {
    lecturePackCache.delete(file)
    inFlightLecturePacks.delete(file)
    return
  }
  lecturePackCache.clear()
  inFlightLecturePacks.clear()
})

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
  assertPackCondition(raw && typeof raw === 'object', '讲义包格式无效：不是 JSON 对象')
  const pack = raw as Partial<SubjectLecturePack>
  assertPackCondition(pack.schemaVersion === 1, `讲义包版本不受支持：${String(pack.schemaVersion)}`)
  assertPackCondition(typeof pack.subjectCode === 'string' && pack.subjectCode.trim().length > 0, '讲义包缺少科目编码')
  if (expectedSubjectCode) {
    assertPackCondition(
      pack.subjectCode === expectedSubjectCode,
      `讲义包科目不匹配：期望 ${expectedSubjectCode}，实际 ${pack.subjectCode}`,
    )
  }
  assertPackCondition(typeof pack.sourceTitle === 'string', '讲义包缺少来源标题')
  assertPackCondition(Array.isArray(pack.lectures) && pack.lectures.length > 0, '讲义包内容为空')

  for (const lec of pack.lectures) {
    assertPackCondition(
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
      assertPackCondition(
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
  assertPackCondition(isSafeRelativePackPath(file), `讲义路径非法：${file}`)
  const cached = lecturePackCache.get(file)
  if (cached) return cached

  const pending = inFlightLecturePacks.get(file)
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
    if (startEpoch === getPackCacheEpoch()) {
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
