import type { Question, RubricHitState } from '../types'
import { computeAnswerDigest, type AiGradeBinding } from './aiGradeBinding'
import { getQuestionMaxScore, roundToHalf, scoreSubjectiveQuestion } from './scoring'

const MAX_INPUT_CHARS = 200_000
const MAX_COMMENT_CODEPOINTS = 1000
const MAX_IMPORT_ERRORS = 50
export const AI_GRADING_SCHEMA_PLACEHOLDER_COMMENT = '简述命中点与遗漏点（纯文本，<=200字）'
export const AI_DEEPSEEK_GRADING_SAMPLE_COMMENT = '命中点与遗漏点'
const TEMPLATE_PLACEHOLDER_COMMENTS = new Set([
  AI_GRADING_SCHEMA_PLACEHOLDER_COMMENT,
  AI_DEEPSEEK_GRADING_SAMPLE_COMMENT,
  '简要点评命中点与失分点',
])
const TEMPLATE_RUN_IDS = new Set(['本轮 runId', '本轮 runId（原样复制）'])
const TEMPLATE_ANSWER_DIGESTS = new Set(['题目块中的 answerDigest', '该题 answerDigest（原样复制）'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface ParsedAiGradeItem {
  questionId: number
  runId?: string
  answerDigest?: string
  sourceLabel: string
  maxScore: number
  rubricScores: Record<string, RubricHitState>
  manualScoreOverride?: number
  computedScore: number
  comment?: string
  warnings: string[]
}

export interface AiGradeParseResult {
  items: ParsedAiGradeItem[]
  errors: string[]
  warnings: string[]
}

export function findMissingAiGradeQuestionIds(
  expectedQuestionIds: readonly number[],
  returnedItems: readonly Pick<ParsedAiGradeItem, 'questionId'>[],
): number[] {
  const returnedQuestionIds = new Set(returnedItems.map((item) => item.questionId))
  return Array.from(new Set(expectedQuestionIds)).filter((questionId) => !returnedQuestionIds.has(questionId))
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function isHalfStep(val: number): boolean {
  return Number.isFinite(val) && Math.abs(val * 2 - Math.round(val * 2)) < 1e-6
}

/** Surrogate-safe string truncation counting Unicode code points. */
function truncateCodePoints(text: string, maxLen: number): { value: string; truncated: boolean } {
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
  const chars = Array.from(cleaned)
  if (chars.length <= maxLen) return { value: cleaned, truncated: false }
  return { value: `${chars.slice(0, maxLen).join('')}…`, truncated: true }
}

/** JSON.parse reviver that strips prototype-pollution keys safely. */
function safeJsonParse(raw: string): unknown {
  return JSON.parse(raw, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) return undefined
    return value
  })
}

/** Strips single-line // comments, /* block comments * /, and trailing commas outside string literals. */
function stripCommentsAndTrailingCommas(text: string): string {
  const out: string[] = []
  let inString = false
  let escaped = false
  const n = text.length

  for (let i = 0; i < n; i++) {
    const ch = text[i]
    if (inString) {
      out.push(ch)
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out.push(ch)
      continue
    }
    if (ch === '/' && i + 1 < n && text[i + 1] === '/') {
      i += 2
      while (i < n && text[i] !== '\n' && text[i] !== '\r') i++
      if (i < n) out.push(text[i])
      continue
    }
    if (ch === '/' && i + 1 < n && text[i + 1] === '*') {
      i += 2
      while (i + 1 < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 1
      continue
    }
    if (ch === ',') {
      let j = i + 1
      let nextNonWs = ''
      while (j < n) {
        const c = text[j]
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
          j++
          continue
        }
        if (c === '/' && j + 1 < n && text[j + 1] === '/') {
          j += 2
          while (j < n && text[j] !== '\n' && text[j] !== '\r') j++
          continue
        }
        if (c === '/' && j + 1 < n && text[j + 1] === '*') {
          j += 2
          while (j + 1 < n && !(text[j] === '*' && text[j + 1] === '/')) j++
          j += 2
          continue
        }
        nextNonWs = c
        break
      }
      if (nextNonWs === '}' || nextNonWs === ']') {
        continue
      }
    }
    out.push(ch)
  }
  return out.join('')
}

function tryParseJsonCandidate(cand: string): { obj: unknown; repaired: boolean } | null {
  try {
    return { obj: safeJsonParse(cand), repaired: false }
  } catch {
    // Fallback 1: comments + trailing commas with ASCII quotes intact
    try {
      return { obj: safeJsonParse(stripCommentsAndTrailingCommas(cand)), repaired: true }
    } catch {
      // Fallback 2: smart quotes normalized + comments + trailing commas
      try {
        const normalizedQuotes = cand.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
        return { obj: safeJsonParse(stripCommentsAndTrailingCommas(normalizedQuotes)), repaired: true }
      } catch {
        return null
      }
    }
  }
}

function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
    }
  }
  return null
}

function parseNumericField(raw: unknown): { ok: true; value: number } | { ok: false } {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false }
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return { ok: false }
    const num = Number(trimmed)
    return Number.isFinite(num) ? { ok: true, value: num } : { ok: false }
  }
  return { ok: false }
}

/**
 * Extracts JSON text from pasted AI output, preferring the last valid non-template
 * fenced or balanced JSON block containing "grades".
 */
export function extractJsonCandidates(input: string): string[] {
  const trimmed = input.trim()
  if (!trimmed) return []
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (s: string) => {
    const t = s.trim()
    if (t && !seen.has(t)) {
      seen.add(t)
      candidates.push(t)
    }
  }

  // Prefer fenced blocks containing JSON; check later blocks first so copied templates don't shadow AI replies
  const fenceRe = /```(?:json|JSON)?\s*\n([\s\S]*?)```/g
  const fenced: string[] = []
  for (const m of trimmed.matchAll(fenceRe)) {
    if (m[1]) fenced.push(m[1].trim())
  }
  fenced.reverse()
  fenced.sort((a, b) => Number(b.includes('grades')) - Number(a.includes('grades')))
  for (const f of fenced) push(f)

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    push(trimmed)
  }

  // Single-pass O(n) stack scanner for embedded JSON inside prose (reversed for last block preference)
  const balanced: string[] = []
  const MAX_BALANCED_CANDIDATES = 64
  const stack: Array<{ close: '}' | ']'; start: number }> = []
  let inString = false
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      if (stack.length > 0) inString = true
    } else if (c === '{' || c === '[') {
      stack.push({ close: c === '{' ? '}' : ']', start: i })
    } else if ((c === '}' || c === ']') && stack.length > 0) {
      const top = stack[stack.length - 1]
      if (top.close === c) {
        stack.pop()
        if (stack.length === 0) {
          const slice = trimmed.slice(top.start, i + 1)
          if (c === '}' || slice.includes('{')) {
            balanced.push(slice)
            if (balanced.length > MAX_BALANCED_CANDIDATES) balanced.shift()
          }
        } else if (c === '}' && stack.length <= 2) {
          const slice = trimmed.slice(top.start, i + 1)
          if (slice.includes('"grades"') || slice.includes('“grades”')) {
            balanced.push(slice)
            if (balanced.length > MAX_BALANCED_CANDIDATES) balanced.shift()
          }
        }
      } else {
        stack.length = 0
      }
    }
  }
  balanced.reverse()
  balanced.sort((a, b) => Number(b.includes('grades')) - Number(a.includes('grades')) || b.length - a.length)
  for (const b of balanced) push(b)

  return candidates
}

function parseRubricHitState(raw: unknown): RubricHitState | null {
  if (raw === 0 || raw === 0.5 || raw === 1) return raw
  if (typeof raw === 'boolean') return raw ? 1 : 0
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '0') return 0
    if (trimmed === '0.5') return 0.5
    if (trimmed === '1') return 1
  }
  return null
}

function isStructuredGradePayload(obj: unknown): boolean {
  return (
    Array.isArray(obj) ||
    (isPlainRecord(obj) && (Array.isArray(obj.grades) || parsePositiveIntId(obj.questionId) !== null))
  )
}

function extractRawEntries(obj: unknown): unknown[] | null {
  if (Array.isArray(obj)) return obj
  if (isPlainRecord(obj) && Array.isArray(obj.grades)) return obj.grades
  if (isPlainRecord(obj) && parsePositiveIntId(obj.questionId) !== null) return [obj]
  return null
}

function isTemplatePlaceholderPayload(entries: unknown[], rootRunId?: string): boolean {
  if (entries.length === 0) return false
  if (rootRunId && TEMPLATE_RUN_IDS.has(rootRunId.trim())) return true
  return entries.every((e) => {
    if (!isPlainRecord(e)) return false
    const comment = typeof e.comment === 'string' ? e.comment.trim() : ''
    if (comment && TEMPLATE_PLACEHOLDER_COMMENTS.has(comment)) return true
    const digest = typeof e.answerDigest === 'string' ? e.answerDigest.trim() : ''
    return Boolean(digest && TEMPLATE_ANSWER_DIGESTS.has(digest))
  })
}

function isBindingMatchingCandidate(
  obj: unknown,
  entries: unknown[],
  subjById: Map<number, Question>,
  binding: AiGradeBinding,
): boolean {
  if (!isPlainRecord(obj)) return false
  const rootRunId = typeof obj.runId === 'string' ? obj.runId.trim() : ''
  if (!rootRunId || rootRunId !== binding.runId || TEMPLATE_RUN_IDS.has(rootRunId)) return false
  let matchedSubjective = 0
  for (const entry of entries) {
    if (!isPlainRecord(entry)) continue
    const qid = parsePositiveIntId(entry.questionId)
    if (qid === null || !subjById.has(qid)) continue
    matchedSubjective += 1
    const expectedDigest = binding.answerDigests.get(qid)
    const rawDigest = typeof entry.answerDigest === 'string' ? entry.answerDigest.trim() : ''
    if (!expectedDigest || !rawDigest || rawDigest !== expectedDigest) return false
  }
  return matchedSubjective > 0
}

function countMatchedSubjectiveIds(entries: unknown[], subjById: Map<number, Question>): number {
  let hits = 0
  for (const entry of entries) {
    if (!isPlainRecord(entry)) continue
    const qid = parsePositiveIntId(entry.questionId)
    if (qid !== null && subjById.has(qid)) hits += 1
  }
  return hits
}

/**
 * Parses and validates pasted AI grading JSON against the subjective questions
 * available in the current run. Never throws; returns structured items, warnings, and errors.
 */
export function parseAiGradePayload(
  rawInput: string,
  allowedQuestions: readonly Question[],
  binding?: AiGradeBinding,
): AiGradeParseResult {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return { items: [], errors: ['请先粘贴外部 AI 返回的评分 JSON 内容。'], warnings: [] }
  }
  if (rawInput.length > MAX_INPUT_CHARS) {
    return {
      items: [],
      errors: [`粘贴内容过长（超过 ${MAX_INPUT_CHARS.toLocaleString()} 字符上限），请仅保留评分 JSON 代码块。`],
      warnings: [],
    }
  }

  const subjById = new Map<number, Question>()
  for (const q of allowedQuestions) {
    if (q.type === 'short_answer') subjById.set(q.id, q)
  }
  const allById = new Map<number, Question>(allowedQuestions.map((q) => [q.id, q]))

  const candidates = extractJsonCandidates(rawInput)
  interface EvaluatedCandidate {
    obj: unknown
    repaired: boolean
    rawList: unknown[]
    isTemplate: boolean
    matchedCount: number
  }
  let parsed: unknown = null
  let parsedRepaired = false
  let foundValidJson = false
  let genericParsed: EvaluatedCandidate | null = null
  let fallbackParsed: EvaluatedCandidate | null = null
  let bindingMatched: EvaluatedCandidate | null = null

  for (const cand of candidates) {
    const res = tryParseJsonCandidate(cand)
    if (!res || !isStructuredGradePayload(res.obj)) continue
    const rawList = extractRawEntries(res.obj) ?? []
    const rootRunId = isPlainRecord(res.obj) && typeof res.obj.runId === 'string' ? res.obj.runId.trim() : ''
    const isTemplate = isTemplatePlaceholderPayload(rawList, rootRunId)
    const matchedCount = countMatchedSubjectiveIds(rawList, subjById)
    const evaluated: EvaluatedCandidate = {
      obj: res.obj,
      repaired: res.repaired,
      rawList,
      isTemplate,
      matchedCount,
    }
    if (binding && !isTemplate && isBindingMatchingCandidate(res.obj, rawList, subjById, binding)) {
      if (!bindingMatched) bindingMatched = evaluated
    } else if (!isTemplate && (matchedCount > 0 || rawList.length === 0 || subjById.size === 0)) {
      if (!genericParsed) genericParsed = evaluated
    }
    if (
      !fallbackParsed ||
      (!isTemplate && fallbackParsed.isTemplate) ||
      (isTemplate === fallbackParsed.isTemplate && matchedCount > fallbackParsed.matchedCount)
    ) {
      fallbackParsed = evaluated
    }
  }

  const selected = bindingMatched ?? genericParsed ?? fallbackParsed
  if (selected) {
    parsed = selected.obj
    parsedRepaired = selected.repaired
    foundValidJson = true
  }

  if (!foundValidJson) {
    return {
      items: [],
      errors: ['未能识别有效的评分 JSON，请确认 AI 输出包含 {"grades": [...]} 结构且语法完整。'],
      warnings: [],
    }
  }

  const rawEntries = extractRawEntries(parsed)
  if (!rawEntries) {
    return { items: [], errors: ['JSON 缺少 grades 数组。'], warnings: [] }
  }

  const repairWarnings = parsedRepaired
    ? ['检测到非标准 JSON 语法（如尾部逗号、注释或智能引号），已自动容错清洗并解析。']
    : []

  let boundRunId: string | undefined
  if (binding) {
    const rootRunId = isPlainRecord(parsed) && typeof parsed.runId === 'string' ? parsed.runId.trim() : ''
    if (!rootRunId) {
      return {
        items: [],
        errors: ['评分回执缺少顶层 runId，无法确认属于当前练习轮次；请重新运行 AI 自动批改生成完整回执。'],
        warnings: repairWarnings,
      }
    }
    if (rootRunId !== binding.runId) {
      return {
        items: [],
        errors: [
          `评分回执的 runId（${rootRunId}）与当前练习轮次（${binding.runId}）不一致，疑似粘贴了旧轮次或重练前的回执；请重新运行 AI 自动批改后再导入。`,
        ],
        warnings: repairWarnings,
      }
    }
    boundRunId = rootRunId
  }

  if (rawEntries.length === 0) {
    return { items: [], errors: ['grades 数组为空，没有可回填的评分记录。'], warnings: [] }
  }

  const items: ParsedAiGradeItem[] = []
  const errors: string[] = []
  const globalWarnings: string[] = repairWarnings
  const seenIds = new Set<number>()

  for (let idx = 0; idx < rawEntries.length; idx++) {
    const entry = rawEntries[idx]
    if (!isPlainRecord(entry)) {
      errors.push(`第 ${idx + 1} 条评分不是对象，已拒绝。`)
      continue
    }
    const qid = parsePositiveIntId(entry.questionId)
    if (qid === null) {
      errors.push(`第 ${idx + 1} 条缺少合法的正整数 questionId。`)
      continue
    }
    if (seenIds.has(qid)) {
      errors.push(`题目 ID ${qid} 在 JSON 中重复出现，请去重后再导入。`)
      continue
    }
    seenIds.add(qid)

    const subjQ = subjById.get(qid)
    if (!subjQ) {
      const otherQ = allById.get(qid)
      if (otherQ) {
        errors.push(`题目 ${qid}（${otherQ.sourceLabel}）为客观选择题，不允许通过 AI 主观评分覆盖。`)
      } else {
        globalWarnings.push(`已忽略不属于当前练习的主观题 ID：${qid}。`)
      }
      continue
    }

    let itemAnswerDigest: string | undefined
    if (binding) {
      const expectedDigest = binding.answerDigests.get(qid)
      const rawDigest = typeof entry.answerDigest === 'string' ? entry.answerDigest.trim() : ''
      if (!expectedDigest) {
        errors.push(
          `当前练习缺少题目 ${qid} 的作答摘要，无法校验回执；请重新运行 AI 自动批改或重新粘贴匹配当前轮次的回执。`,
        )
        continue
      }
      if (!rawDigest) {
        errors.push(`题目 ${qid} 缺少 answerDigest（作答摘要）；请重新运行 AI 自动批改生成完整回执。`)
        continue
      }
      if (rawDigest !== expectedDigest) {
        errors.push(
          `题目 ${qid} 的 answerDigest 与当前作答不一致（可能粘贴了旧回执或修改过作答），已阻止回填；请重新运行 AI 自动批改或重新粘贴匹配当前轮次的回执。`,
        )
        continue
      }
      itemAnswerDigest = rawDigest
    }

    const itemWarnings: string[] = []
    const maxScore = getQuestionMaxScore(subjQ)
    const rubric = subjQ.rubric ?? []
    const validRubricIds = new Set(rubric.map((r) => r.id))
    const lowerRubricMap = new Map<string, string>()
    for (const r of rubric) {
      const norm = r.id.trim().toLowerCase()
      if (!lowerRubricMap.has(norm)) lowerRubricMap.set(norm, r.id)
    }
    const rubricScores: Record<string, RubricHitState> = Object.create(null) as Record<string, RubricHitState>

    if (entry.rubricScores !== undefined) {
      if (!isPlainRecord(entry.rubricScores)) {
        errors.push(`题目 ${qid} 的 rubricScores 必须为键值对对象（如 {"r1": 1, "r2": 0.5}）。`)
        continue
      }
      let badState = false
      for (const [rk, rv] of Object.entries(entry.rubricScores)) {
        if (FORBIDDEN_KEYS.has(rk)) continue
        const resolvedRk = validRubricIds.has(rk) ? rk : lowerRubricMap.get(rk.trim().toLowerCase())
        if (!resolvedRk) {
          itemWarnings.push(`忽略不存在的评分要点 ${rk}`)
          continue
        }
        const state = parseRubricHitState(rv)
        if (state === null) {
          errors.push(`题目 ${qid} 要点 ${rk} 的命中值非法（仅支持 0、0.5 或 1）。`)
          badState = true
          break
        }
        rubricScores[resolvedRk] = state
      }
      if (badState) continue
    }

    let manualScoreOverride: number | undefined
    if (entry.manualScoreOverride !== undefined && entry.manualScoreOverride !== null) {
      const parsedOverride = parseNumericField(entry.manualScoreOverride)
      if (!parsedOverride.ok) {
        errors.push(`题目 ${qid} 的 manualScoreOverride 必须为数字。`)
        continue
      }
      const rawOverride = parsedOverride.value
      if (rawOverride < 0 || rawOverride > maxScore + 1e-6) {
        errors.push(`题目 ${qid} 的手动覆盖分 ${rawOverride} 超出 [0, ${maxScore}] 范围。`)
        continue
      }
      if (!isHalfStep(rawOverride)) {
        const snapped = Math.min(maxScore, Math.max(0, roundToHalf(rawOverride)))
        itemWarnings.push(`覆盖分 ${rawOverride} 已按 0.5 步长四舍五入为 ${snapped}`)
        manualScoreOverride = snapped
      } else {
        manualScoreOverride = roundToHalf(rawOverride)
      }
    }

    // Create clean plain object with Object.prototype for JSON serialization
    const cleanRubricScores: Record<string, RubricHitState> = {}
    for (const r of rubric) {
      if (Object.prototype.hasOwnProperty.call(rubricScores, r.id)) {
        cleanRubricScores[r.id] = rubricScores[r.id]
      }
    }

    if (Object.keys(cleanRubricScores).length === 0 && manualScoreOverride === undefined) {
      errors.push(`题目 ${qid} 既未提供 rubricScores 也未提供 manualScoreOverride。`)
      continue
    }

    if (
      rubric.length > 0 &&
      Object.keys(cleanRubricScores).length < rubric.length &&
      manualScoreOverride === undefined
    ) {
      const missingIds = rubric.filter((r) => !(r.id in cleanRubricScores)).map((r) => r.id)
      itemWarnings.push(`未涵盖全部评分要点（缺少 ${missingIds.join('、')}，未填项按 0 分计）`)
    }

    const scored = scoreSubjectiveQuestion({
      rubric,
      maxScore,
      rubricScores: cleanRubricScores,
      manualScoreOverride,
      gradingStatus: 'ai_assisted',
    })

    // Check optional AI-declared score / totalScore consistency
    const totalScoreParsed = parseNumericField(entry.totalScore)
    const scoreParsed = parseNumericField(entry.score)
    const declaredScore = totalScoreParsed.ok ? totalScoreParsed.value : scoreParsed.ok ? scoreParsed.value : undefined
    if (declaredScore !== undefined && Math.abs(declaredScore - scored.earnedScore) > 1e-6) {
      itemWarnings.push(`AI 自报总分 ${declaredScore} 与要点核算分 ${scored.earnedScore} 不一致，已以要点核算为准`)
    }

    let comment: string | undefined
    if (typeof entry.comment === 'string' && entry.comment.trim()) {
      const { value, truncated } = truncateCodePoints(entry.comment, MAX_COMMENT_CODEPOINTS)
      if (value) comment = value
      if (truncated) itemWarnings.push(`评语超过 ${MAX_COMMENT_CODEPOINTS} 字已自动截断`)
    }

    items.push({
      questionId: qid,
      ...(binding && boundRunId && itemAnswerDigest ? { runId: boundRunId, answerDigest: itemAnswerDigest } : {}),
      sourceLabel: subjQ.sourceLabel,
      maxScore,
      rubricScores: cleanRubricScores,
      ...(manualScoreOverride !== undefined ? { manualScoreOverride } : {}),
      computedScore: scored.earnedScore,
      ...(comment ? { comment } : {}),
      warnings: itemWarnings,
    })
  }

  if (items.length === 0 && errors.length === 0) {
    errors.push('未匹配到当前练习中的主观题，请检查 JSON 中的 questionId 是否对应当前试卷。')
  }

  const cappedErrors =
    errors.length > MAX_IMPORT_ERRORS
      ? [...errors.slice(0, MAX_IMPORT_ERRORS), `其余 ${errors.length - MAX_IMPORT_ERRORS} 条错误已折叠。`]
      : errors

  return { items, errors: cappedErrors, warnings: globalWarnings }
}

/** Builds a strict JSON response template covering every subjective question for external AI grading. */
export function buildAiGradingSchemaSnippet(questions: readonly Question[], binding?: AiGradeBinding): string {
  const grades = questions
    .filter((q) => q.type === 'short_answer')
    .map((q) => ({
      questionId: q.id,
      ...(binding ? { answerDigest: binding.answerDigests.get(q.id) ?? computeAnswerDigest('') } : {}),
      rubricScores: Object.fromEntries((q.rubric ?? []).map((r) => [r.id, 0])),
      comment: AI_GRADING_SCHEMA_PLACEHOLDER_COMMENT,
    }))
  return JSON.stringify({ ...(binding ? { runId: binding.runId } : {}), grades }, null, 2)
}
