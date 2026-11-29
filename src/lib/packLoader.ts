import type { ManifestSubject, PackManifest, SubjectPack } from '../types'

const packCache = new Map<string, SubjectPack>()
let manifestCache: PackManifest | null = null

function assertCondition(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message)
}

async function computeShortSha256(bytes: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return hex.slice(0, 12)
}

function isSafeRelativePackPath(file: string): boolean {
  const trimmed = file.trim()
  if (!trimmed) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('/')) {
    return false
  }
  const normalized = trimmed.replace(/\\/g, '/')
  return !normalized.split('/').some((seg) => seg === '..')
}

export function validateManifest(raw: unknown): PackManifest {
  assertCondition(raw && typeof raw === 'object', '题库索引格式无效：不是 JSON 对象')
  const obj = raw as Partial<PackManifest>
  assertCondition(obj.schemaVersion === 1, `题库索引版本不受支持：${String(obj.schemaVersion)}`)
  assertCondition(
    Array.isArray(obj.subjects) && obj.subjects.length > 0,
    '题库索引缺少有效科目列表',
  )

  for (const sub of obj.subjects) {
    assertCondition(
      sub &&
        typeof sub.code === 'string' &&
        typeof sub.name === 'string' &&
        typeof sub.shortName === 'string' &&
        typeof sub.file === 'string' &&
        isSafeRelativePackPath(sub.file) &&
        typeof sub.sha === 'string' &&
        typeof sub.questionCount === 'number' &&
        typeof sub.eligibleCount === 'number' &&
        typeof sub.kpCount === 'number' &&
        Array.isArray(sub.years),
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
  assertCondition(Array.isArray(pack.years) && pack.years.length > 0, '题库包缺少有效年份列表')
  assertCondition(Array.isArray(pack.knowledgePoints), '题库包缺少考点数据')
  assertCondition(Array.isArray(pack.questions) && pack.questions.length > 0, '题库包题目为空')

  for (const kp of pack.knowledgePoints) {
    assertCondition(
      kp && typeof kp.id === 'number' && typeof kp.code === 'string' && typeof kp.title === 'string',
      '题库包包含无效的考点记录',
    )
  }

  let eligibleCount = 0
  for (const q of pack.questions) {
    const validOptions =
      Array.isArray(q?.options) &&
      q.options.length > 0 &&
      q.options.every(
        (opt) =>
          opt &&
          typeof opt.id === 'string' &&
          opt.id.trim().length > 0 &&
          typeof opt.text === 'string',
      )
    assertCondition(
      q &&
        typeof q.id === 'number' &&
        typeof q.canonicalId === 'number' &&
        typeof q.year === 'string' &&
        typeof q.sourceLabel === 'string' &&
        (q.type === 'single_choice' || q.type === 'multiple_choice') &&
        typeof q.stem === 'string' &&
        q.stem.trim().length > 0 &&
        typeof q.explanation === 'string' &&
        validOptions &&
        Array.isArray(q.correctOptionIds) &&
        q.correctOptionIds.length > 0 &&
        Array.isArray(q.kpIds),
      `题库包存在格式错误的题目（id=${String((q as { id?: unknown } | undefined)?.id ?? '未知')}）`,
    )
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
  const res = await fetch('./data/manifest.json')
  if (!res.ok) {
    throw new Error(`无法加载题库索引（HTTP ${res.status}）`)
  }
  const raw: unknown = await res.json()
  manifestCache = validateManifest(raw)
  return manifestCache
}

async function fetchPackBuffer(url: string, file: string, cacheMode?: RequestCache): Promise<ArrayBuffer> {
  const res = await fetch(url, cacheMode ? { cache: cacheMode } : undefined)
  if (!res.ok) {
    throw new Error(`无法加载题库包 ${file}（HTTP ${res.status}）`)
  }
  return res.arrayBuffer()
}

export async function loadSubjectPack(
  file: string,
  expected?: ManifestSubject,
): Promise<SubjectPack> {
  assertCondition(isSafeRelativePackPath(file), `题库路径非法：${file}`)
  const cached = packCache.get(file)
  if (cached) return cached

  const url = file.startsWith('./') ? file : `./${file}`
  let buffer = await fetchPackBuffer(url, file)
  if (expected?.sha) {
    let actualSha = await computeShortSha256(buffer)
    if (actualSha && actualSha !== expected.sha) {
      // Retry once bypassing stale HTTP/proxy cache before surfacing an integrity error
      try {
        const freshBuffer = await fetchPackBuffer(url, file, 'reload')
        const freshSha = await computeShortSha256(freshBuffer)
        if (!freshSha || freshSha === expected.sha) {
          buffer = freshBuffer
          actualSha = freshSha
        } else {
          actualSha = freshSha
        }
      } catch {
        // Keep original SHA mismatch error when offline or reload fails
      }
    }
    if (actualSha && actualSha !== expected.sha) {
      throw new Error(
        `题库完整性校验失败（${expected.shortName}）：期望 SHA ${expected.sha}，实际 ${actualSha}`,
      )
    }
  }

  const rawText = new TextDecoder('utf-8').decode(buffer)
  const parsed: unknown = JSON.parse(rawText)
  const pack = validateSubjectPack(parsed, expected)
  packCache.set(file, pack)
  return pack
}

export function clearPackCache(): void {
  manifestCache = null
  packCache.clear()
}
