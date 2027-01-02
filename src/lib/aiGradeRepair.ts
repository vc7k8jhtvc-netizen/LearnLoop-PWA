// Lenient JSON repair and candidate extraction for AI grading receipts.

export const MAX_INPUT_CHARS = 200_000
export const MAX_COMMENT_CODEPOINTS = 1000
export const MAX_IMPORT_ERRORS = 50
export const AI_GRADING_SCHEMA_PLACEHOLDER_COMMENT = '简述命中点与遗漏点（纯文本，<=200字）'
export const AI_DEEPSEEK_GRADING_SAMPLE_COMMENT = '命中点与遗漏点'
// Only the explicit long schema instruction is a safe template signal. Short plausible
// sample comments may legitimately be echoed by the model in real receipts.
export const TEMPLATE_PLACEHOLDER_COMMENTS = new Set([AI_GRADING_SCHEMA_PLACEHOLDER_COMMENT])
export const TEMPLATE_RUN_IDS = new Set(['本轮 runId', '本轮 runId（原样复制）'])
export const TEMPLATE_ANSWER_DIGESTS = new Set(['题目块中的 answerDigest', '该题 answerDigest（原样复制）'])
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function isHalfStep(val: number): boolean {
  return Number.isFinite(val) && Math.abs(val * 2 - Math.round(val * 2)) < 1e-6
}

/** Surrogate-safe string truncation counting Unicode code points. */
export function truncateCodePoints(text: string, maxLen: number): { value: string; truncated: boolean } {
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
  const chars = Array.from(cleaned)
  if (chars.length <= maxLen) return { value: cleaned, truncated: false }
  return { value: `${chars.slice(0, maxLen).join('')}…`, truncated: true }
}

/** JSON.parse reviver that strips prototype-pollution keys safely. */
export function safeJsonParse(raw: string): unknown {
  return JSON.parse(raw, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) return undefined
    return value
  })
}

/** Strips single-line // comments, /* block comments * /, and trailing commas outside string literals. */
export function stripCommentsAndTrailingCommas(text: string): string {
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

/**
 * Converts smart quotes used as JSON string delimiters into ASCII quotes while keeping
 * curly quotes inside string values (for example Chinese “引号”) intact.
 */
function normalizeSmartQuoteDelimiters(text: string): string {
  let out = ''
  let inString = false
  let quoteStyle: '"' | 'smart' = '"'
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (quoteStyle === 'smart') {
        if (escaped) {
          out += ch
          escaped = false
          continue
        }
        if (ch === '\\') {
          out += ch
          escaped = true
          continue
        }
        if (ch === '”') {
          let j = i + 1
          while (j < text.length && /\s/.test(text[j])) j += 1
          const next = text[j]
          if (j >= text.length || next === ',' || next === '}' || next === ']' || next === ':') {
            out += '"'
            inString = false
            continue
          }
        }
        out += ch
        continue
      }
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '“' || ch === '”') {
      out += '"'
      inString = true
      quoteStyle = 'smart'
      escaped = false
      continue
    }
    if (ch === '"') {
      out += '"'
      inString = true
      quoteStyle = '"'
      escaped = false
      continue
    }
    out += ch
  }
  return out
}

export function tryParseJsonCandidate(cand: string): { obj: unknown; repaired: boolean } | null {
  try {
    return { obj: safeJsonParse(cand), repaired: false }
  } catch {
    // Fallback 1: comments + trailing commas with ASCII quotes intact
    try {
      return { obj: safeJsonParse(stripCommentsAndTrailingCommas(cand)), repaired: true }
    } catch {
      // Fallback 2: smart quote delimiters normalized + comments + trailing commas
      try {
        const normalizedQuotes = normalizeSmartQuoteDelimiters(cand).replace(/[‘’]/g, "'")
        return { obj: safeJsonParse(stripCommentsAndTrailingCommas(normalizedQuotes)), repaired: true }
      } catch {
        return null
      }
    }
  }
}

export function parsePositiveIntId(raw: unknown): number | null {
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

export function parseNumericField(raw: unknown): { ok: true; value: number } | { ok: false } {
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
  const hasGradesField = (text: string) => text.includes('"grades"') || text.includes('“grades”')
  const retainBalancedCandidate = (slice: string) => {
    if (balanced.length >= MAX_BALANCED_CANDIDATES) {
      // Evict the lowest-value candidate (non-grades before grades, then shortest) so a
      // later partial snippet cannot displace an earlier complete grading receipt.
      let dropIndex = 0
      for (let i = 1; i < balanced.length; i += 1) {
        const current = balanced[i]
        const kept = balanced[dropIndex]
        const currentRank = Number(hasGradesField(current)) * 1_000_000 + current.length
        const keptRank = Number(hasGradesField(kept)) * 1_000_000 + kept.length
        if (currentRank < keptRank) dropIndex = i
      }
      balanced.splice(dropIndex, 1)
    }
    balanced.push(slice)
  }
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
            retainBalancedCandidate(slice)
          }
        } else if (c === '}' && stack.length <= 2) {
          const slice = trimmed.slice(top.start, i + 1)
          if (hasGradesField(slice)) {
            retainBalancedCandidate(slice)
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
