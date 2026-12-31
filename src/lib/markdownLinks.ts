// Inline Markdown scanning helpers: safe link targets, bracket matching, and escapes.

const SAFE_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:)/i

/** Allows only explicit http(s)/mailto links without credentials; everything else renders as plain text. */
export function sanitizeMarkdownHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed) || !SAFE_LINK_PROTOCOL_RE.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      if (parsed.username || parsed.password) return null
      return parsed.href
    }
  } catch {
    return null
  }
  return null
}

export function buildDelimiterMatches(input: string, openChar: string, closeChar: string): Int32Array {
  const matches = new Int32Array(input.length).fill(-1)
  const stack: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '`') {
      let run = 1
      while (input[i + run] === '`') run += 1
      const close = input.indexOf('`'.repeat(run), i + run)
      i = (close === -1 ? i + run : close + run) - 1
      continue
    }
    if (ch === openChar) {
      stack.push(i)
    } else if (ch === closeChar && stack.length > 0) {
      const open = stack.pop()!
      matches[open] = i
    }
  }
  return matches
}

export function parseLinkAt(
  input: string,
  start: number,
  bracketMatches: Int32Array,
  parenMatches: Int32Array,
): { label: string; href: string; end: number } | null {
  const labelEnd = start < bracketMatches.length ? bracketMatches[start] : -1
  if (labelEnd < 0) return null
  const openParen = labelEnd + 1
  if (input[openParen] !== '(') return null
  const targetEnd = openParen < parenMatches.length ? parenMatches[openParen] : -1
  if (targetEnd < 0) return null

  let target = input.slice(labelEnd + 2, targetEnd).trim()
  if (target.startsWith('<')) {
    const angle = /^<([^>]+)>/.exec(target)
    if (!angle) return null
    target = angle[1].trim()
  } else {
    const spaceIndex = target.search(/\s/)
    if (spaceIndex >= 0) target = target.slice(0, spaceIndex)
  }
  target = target.replace(/\\([()\\])/g, '$1')
  const href = sanitizeMarkdownHref(target)
  if (!href) return null
  return {
    label: input.slice(start + 1, labelEnd),
    href,
    end: targetEnd + 1,
  }
}

export interface FindUnescapedCache {
  /** For each delimiter variant, positions at or after which no closing delimiter exists. */
  noMatchFrom: Map<string, number>
}

export function createFindUnescapedCache(): FindUnescapedCache {
  return { noMatchFrom: new Map() }
}

export interface FindUnescapedOptions {
  /** Skip backtick inline code spans while searching. */
  skipCodeSpans?: boolean
  /** Shared per-input cache so repeated failed scans stay linear instead of O(n²). */
  cache?: FindUnescapedCache
}

/**
 * Finds the next unescaped occurrence of `delimiter` at or after `start`.
 * Optional code-span skipping and a failure cache keep unmatched patterns linear.
 */
export function findUnescaped(input: string, start: number, delimiter: string, options?: FindUnescapedOptions): number {
  const cache = options?.cache
  const cacheKey = `${options?.skipCodeSpans ? 'code' : 'raw'}:${delimiter}`
  if (cache) {
    const noMatchFrom = cache.noMatchFrom.get(cacheKey)
    if (noMatchFrom !== undefined && start >= noMatchFrom) return -1
  }
  let i = start
  while (i < input.length) {
    if (options?.skipCodeSpans && input[i] === '`') {
      let run = 1
      while (input[i + run] === '`') run += 1
      const close = input.indexOf('`'.repeat(run), i + run)
      i = close === -1 ? i + run : close + run
      continue
    }
    if (input.startsWith(delimiter, i)) {
      let backslashes = 0
      for (let k = i - 1; k >= start && input[k] === '\\'; k -= 1) backslashes += 1
      if (backslashes % 2 === 0) return i
    }
    i += 1
  }
  if (cache) {
    const previous = cache.noMatchFrom.get(cacheKey)
    cache.noMatchFrom.set(cacheKey, previous === undefined ? start : Math.min(previous, start))
  }
  return -1
}
