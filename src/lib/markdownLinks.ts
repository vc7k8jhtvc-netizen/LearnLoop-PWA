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

export function findUnescaped(input: string, start: number, delimiter: string): number {
  let index = input.indexOf(delimiter, start)
  while (index !== -1) {
    let backslashes = 0
    for (let k = index - 1; k >= start && input[k] === '\\'; k -= 1) backslashes += 1
    if (backslashes % 2 === 0) return index
    index = input.indexOf(delimiter, index + 1)
  }
  return -1
}
