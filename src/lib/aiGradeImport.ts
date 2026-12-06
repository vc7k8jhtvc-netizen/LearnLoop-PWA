import type { Question, RubricHitState } from '../types'
import { getQuestionMaxScore, roundToHalf, scoreSubjectiveQuestion } from './scoring'

const MAX_INPUT_CHARS = 200_000
const MAX_COMMENT_CODEPOINTS = 1000
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface ParsedAiGradeItem {
  questionId: number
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

/**
 * Extracts JSON text from pasted AI output:
 * 1. Direct JSON object/array
 * 2. Markdown ```json ... ``` or ``` ... ``` fenced blocks (prefers block containing "grades")
 * 3. Balanced top-level `{ ... }` or `[ ... ]` scanner respecting string escapes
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

  // Prefer fenced blocks containing JSON
  const fenceRe = /```(?:json|JSON)?\s*\n([\s\S]*?)```/g
  const fenced: string[] = []
  for (const m of trimmed.matchAll(fenceRe)) {
    if (m[1]) fenced.push(m[1].trim())
  }
  fenced.sort((a, b) => Number(b.includes('grades')) - Number(a.includes('grades')))
  for (const f of fenced) push(f)

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    push(trimmed)
  }

  // Single-pass O(n) stack scanner for embedded JSON inside prose
  const balanced: string[] = []
  const MAX_BALANCED_CANDIDATES = 32
  const stack: Array<{ close: '}' | ']'; start: number }> = []
  let inString = false
  let escaped = false
  for (let i = 0; i < trimmed.length && balanced.length < MAX_BALANCED_CANDIDATES; i++) {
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
          balanced.push(trimmed.slice(top.start, i + 1))
        } else if (c === '}' && stack.length <= 2) {
          const slice = trimmed.slice(top.start, i + 1)
          if (slice.includes('"grades"')) balanced.push(slice)
        }
      } else {
        stack.length = 0
      }
    }
  }
  balanced.sort((a, b) => Number(b.includes('grades')) - Number(a.includes('grades')) || b.length - a.length)
  for (const b of balanced) push(b)

  return candidates
}

function parseRubricHitState(raw: unknown): RubricHitState | null {
  if (raw === 0 || raw === 0.5 || raw === 1) return raw
  if (typeof raw === 'boolean') return raw ? 1 : 0
  return null
}

/**
 * Parses and validates pasted AI grading JSON against the subjective questions
 * available in the current run. Never throws; returns structured items, warnings, and errors.
 */
export function parseAiGradePayload(rawInput: string, allowedQuestions: readonly Question[]): AiGradeParseResult {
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

  const candidates = extractJsonCandidates(rawInput)
  let parsed: unknown = null
  let foundValidJson = false
  for (const cand of candidates) {
    try {
      const obj = safeJsonParse(cand)
      if (
        Array.isArray(obj) ||
        (isPlainRecord(obj) && (Array.isArray(obj.grades) || typeof obj.questionId === 'number'))
      ) {
        parsed = obj
        foundValidJson = true
        break
      }
    } catch {
      // Try next candidate
    }
  }
  if (!foundValidJson) {
    return {
      items: [],
      errors: ['未能识别有效的评分 JSON，请确认 AI 输出包含 {"grades": [...]} 结构且语法完整。'],
      warnings: [],
    }
  }

  let rawEntries: unknown[]
  if (Array.isArray(parsed)) {
    rawEntries = parsed
  } else if (isPlainRecord(parsed) && Array.isArray(parsed.grades)) {
    rawEntries = parsed.grades
  } else if (isPlainRecord(parsed) && typeof parsed.questionId === 'number') {
    rawEntries = [parsed]
  } else {
    return { items: [], errors: ['JSON 缺少 grades 数组。'], warnings: [] }
  }

  if (rawEntries.length === 0) {
    return { items: [], errors: ['grades 数组为空，没有可回填的评分记录。'], warnings: [] }
  }

  const subjById = new Map<number, Question>()
  for (const q of allowedQuestions) {
    if (q.type === 'short_answer') subjById.set(q.id, q)
  }
  const allById = new Map<number, Question>(allowedQuestions.map((q) => [q.id, q]))

  const items: ParsedAiGradeItem[] = []
  const errors: string[] = []
  const globalWarnings: string[] = []
  const seenIds = new Set<number>()

  for (let idx = 0; idx < rawEntries.length; idx++) {
    const entry = rawEntries[idx]
    if (!isPlainRecord(entry)) {
      errors.push(`第 ${idx + 1} 条评分不是对象，已拒绝。`)
      continue
    }
    const qid = entry.questionId
    if (typeof qid !== 'number' || !Number.isInteger(qid) || qid <= 0) {
      errors.push(`第 ${idx + 1} 条缺少合法的整数 questionId。`)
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

    const itemWarnings: string[] = []
    const maxScore = getQuestionMaxScore(subjQ)
    const rubric = subjQ.rubric ?? []
    const validRubricIds = new Set(rubric.map((r) => r.id))
    const rubricScores: Record<string, RubricHitState> = Object.create(null) as Record<string, RubricHitState>

    if (entry.rubricScores !== undefined) {
      if (!isPlainRecord(entry.rubricScores)) {
        errors.push(`题目 ${qid} 的 rubricScores 必须为键值对对象（如 {"r1": 1, "r2": 0.5}）。`)
        continue
      }
      let badState = false
      for (const [rk, rv] of Object.entries(entry.rubricScores)) {
        if (FORBIDDEN_KEYS.has(rk)) continue
        if (!validRubricIds.has(rk)) {
          itemWarnings.push(`忽略不存在的评分要点 ${rk}`)
          continue
        }
        const state = parseRubricHitState(rv)
        if (state === null) {
          errors.push(`题目 ${qid} 要点 ${rk} 的命中值非法（仅支持 0、0.5 或 1）。`)
          badState = true
          break
        }
        rubricScores[rk] = state
      }
      if (badState) continue
    }

    let manualScoreOverride: number | undefined
    if (entry.manualScoreOverride !== undefined && entry.manualScoreOverride !== null) {
      if (typeof entry.manualScoreOverride !== 'number' || !Number.isFinite(entry.manualScoreOverride)) {
        errors.push(`题目 ${qid} 的 manualScoreOverride 必须为数字。`)
        continue
      }
      if (entry.manualScoreOverride < 0 || entry.manualScoreOverride > maxScore + 1e-6) {
        errors.push(`题目 ${qid} 的手动覆盖分 ${entry.manualScoreOverride} 超出 [0, ${maxScore}] 范围。`)
        continue
      }
      if (!isHalfStep(entry.manualScoreOverride)) {
        const snapped = Math.min(maxScore, Math.max(0, roundToHalf(entry.manualScoreOverride)))
        itemWarnings.push(`覆盖分 ${entry.manualScoreOverride} 已按 0.5 步长四舍五入为 ${snapped}`)
        manualScoreOverride = snapped
      } else {
        manualScoreOverride = roundToHalf(entry.manualScoreOverride)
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

    const scored = scoreSubjectiveQuestion({
      rubric,
      maxScore,
      rubricScores: cleanRubricScores,
      manualScoreOverride,
      gradingStatus: 'ai_assisted',
    })

    // Check optional AI-declared score / totalScore consistency
    const declaredScore =
      typeof entry.totalScore === 'number'
        ? entry.totalScore
        : typeof entry.score === 'number'
          ? entry.score
          : undefined
    if (
      declaredScore !== undefined &&
      Number.isFinite(declaredScore) &&
      Math.abs(declaredScore - scored.earnedScore) > 1e-6
    ) {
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

  return { items, errors, warnings: globalWarnings }
}

/** Builds an example strict JSON schema snippet for copying to external AI. */
export function buildAiGradingSchemaSnippet(questions: readonly Question[]): string {
  const sample = questions
    .filter((q) => q.type === 'short_answer')
    .slice(0, 2)
    .map((q) => ({
      questionId: q.id,
      rubricScores: Object.fromEntries((q.rubric ?? []).map((r) => [r.id, 0])),
      comment: '简述命中点与遗漏点（纯文本，<=200字）',
    }))
  return JSON.stringify({ grades: sample }, null, 2)
}
