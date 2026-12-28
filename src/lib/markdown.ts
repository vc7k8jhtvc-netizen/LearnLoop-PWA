import { hasRawLatexSignal } from './latex'

export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'break' }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'emphasis'; children: MarkdownInline[] }
  | { type: 'strike'; children: MarkdownInline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: MarkdownInline[] }
  | { type: 'math'; text: string; raw?: boolean }

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInline[] }
  | { type: 'paragraph'; children: MarkdownInline[] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'blockquote'; children: MarkdownBlock[] }
  | { type: 'hr' }
  | { type: 'table'; headers: MarkdownInline[][]; rows: MarkdownInline[][][] }
  | { type: 'math'; text: string }

export interface MarkdownListItem {
  children: MarkdownBlock[]
}

const MAX_BLOCK_DEPTH = 8
const MAX_INLINE_DEPTH = 8
const ESCAPABLE_RE = /[\\`*_{}[\]()#+\-.!>~|]/
const SAFE_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:)/i

interface ListMarker {
  indent: number
  ordered: boolean
  start: number
  content: string
}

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

function countIndent(line: string): number {
  let count = 0
  while (count < line.length && line[count] === ' ') count += 1
  return count
}

function matchFence(line: string): { char: '`' | '~'; length: number; info: string } | null {
  const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) return null
  const marker = match[1]
  const char = marker[0] as '`' | '~'
  const info = match[2] ?? ''
  if (char === '`' && info.includes('`')) return null
  return { char, length: marker.length, info: info.trim() }
}

function isClosingFence(line: string, char: '`' | '~', minLength: number): boolean {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line)
  return Boolean(match && match[1][0] === char && match[1].length >= minLength)
}

function stripClosingHashes(raw: string): string {
  let end = raw.length
  while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end -= 1
  let hashStart = end
  while (hashStart > 0 && raw[hashStart - 1] === '#') hashStart -= 1
  if (hashStart < end && hashStart > 0 && (raw[hashStart - 1] === ' ' || raw[hashStart - 1] === '\t')) {
    end = hashStart - 1
    while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end -= 1
  }
  return raw.slice(0, end).trim()
}

function matchHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const match = /^\s{0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line)
  if (!match) return null
  const level = match[1].length as 1 | 2 | 3 | 4 | 5 | 6
  const text = stripClosingHashes(match[2] ?? '')
  return { level, text }
}

function isHorizontalRule(line: string): boolean {
  const compact = line.trim().replace(/[ \t]+/g, '')
  if (compact.length < 3) return false
  const char = compact[0]
  if (char !== '*' && char !== '-' && char !== '_') return false
  for (let i = 1; i < compact.length; i += 1) {
    if (compact[i] !== char) return false
  }
  return true
}

function isBlockquoteLine(line: string): boolean {
  return /^\s{0,3}>\s?/.test(line)
}

function matchListMarker(line: string): ListMarker | null {
  const match = /^([ \t]*)([-+*]|\d{1,9}[.)])(?:[ \t]+(.*)|[ \t]*)$/.exec(line)
  if (!match) return null
  const marker = match[2]
  const ordered = /\d/.test(marker[0])
  const start = ordered ? Number.parseInt(marker, 10) : 1
  return {
    indent: match[1].length,
    ordered,
    start: Number.isFinite(start) && start > 0 ? start : 1,
    content: match[3] ?? '',
  }
}

function splitTableRow(line: string): string[] {
  let source = line.trim()
  if (source.startsWith('|')) source = source.slice(1)
  if (source.endsWith('|') && !source.endsWith('\\|')) source = source.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '\\' && source[i + 1] === '|') {
      cell += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  const separator = lines[index + 1]
  if (!header.includes('|') || !separator.includes('|')) return false
  const headers = splitTableRow(header)
  const separators = splitTableRow(separator)
  return (
    headers.length > 0 &&
    separators.length === headers.length &&
    separators.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
  )
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index]
  if (matchFence(line) || matchHeading(line) || isHorizontalRule(line) || isBlockquoteLine(line)) return true
  const marker = matchListMarker(line)
  if (marker && marker.indent <= 3) return true
  return isTableStart(lines, index)
}

function buildDelimiterMatches(input: string, openChar: string, closeChar: string): Int32Array {
  const matches = new Int32Array(input.length).fill(-1)
  const stack: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch === '\\') {
      i += 1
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

function parseLinkAt(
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

function findClosingDelimiter(input: string, from: number, delimiter: string, char: string, length: number): number {
  let index = input.indexOf(delimiter, from)
  while (index !== -1) {
    if (index > from) {
      const after = index + length < input.length ? input[index + length] : ''
      const before = input[index - 1] ?? ''
      if (char === '_' && /[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after)) {
        index = input.indexOf(delimiter, index + length)
        continue
      }
      if (char === '*' && length === 1 && (before === '*' || after === '*')) {
        index = input.indexOf(delimiter, index + 1)
        continue
      }
      return index
    }
    index = input.indexOf(delimiter, index + length)
  }
  return -1
}

function findUnescaped(input: string, start: number, delimiter: string): number {
  let index = input.indexOf(delimiter, start)
  while (index !== -1) {
    let backslashes = 0
    for (let k = index - 1; k >= start && input[k] === '\\'; k -= 1) backslashes += 1
    if (backslashes % 2 === 0) return index
    index = input.indexOf(delimiter, index + 1)
  }
  return -1
}

interface MathScanCache {
  /** Positions below this bound already failed to find any valid closing `$` on their line. */
  noSingleCloseBefore: number
}

const INLINE_MATH_SIGNAL_RE = /[A-Za-z\\^_=+\-*/<>()[\]{}|×÷·±∓≤≥≈≠≡√∑∫π]/

function hasUnescapedDollar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1
      continue
    }
    if (text[i] === '$') return true
  }
  return false
}

type DollarMathMatch = { kind: 'math'; text: string; end: number } | { kind: 'text'; end: number }

function matchDollarMath(input: string, start: number, cache: MathScanCache): DollarMathMatch | null {
  if (input.startsWith('$$', start)) {
    const close = findUnescaped(input, start + 2, '$$')
    if (close > start + 2) {
      const text = input.slice(start + 2, close).trim()
      if (text) return { kind: 'math', text, end: close + 2 }
    }
    return null
  }
  if (start < cache.noSingleCloseBefore) return null
  if (start + 1 >= input.length || /\s/.test(input[start + 1])) return null
  let lineEnd = input.length
  for (let j = start + 1; j < input.length; j += 1) {
    const ch = input[j]
    if (ch === '\n') {
      lineEnd = j
      break
    }
    if (ch === '\\') {
      j += 1
      continue
    }
    if (ch !== '$') continue
    const after = input[j + 1] ?? ''
    // Pandoc-style currency guard: closing `$` cannot be preceded by whitespace or followed by a digit.
    if (/\s/.test(input[j - 1]) || (after >= '0' && after <= '9')) continue
    const text = input.slice(start + 1, j).trim()
    if (!text) return null
    if (hasUnescapedDollar(text)) return null
    if (/^\d/.test(text) && !INLINE_MATH_SIGNAL_RE.test(text)) {
      // Swallow the whole currency-like span so its closing `$` cannot open later math.
      return { kind: 'text', end: j + 1 }
    }
    return { kind: 'math', text, end: j + 1 }
  }
  cache.noSingleCloseBefore = Math.max(cache.noSingleCloseBefore, lineEnd)
  return null
}

function applyRawLatex(nodes: MarkdownInline[]): MarkdownInline[] {
  const out: MarkdownInline[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      out.push(hasRawLatexSignal(node.text) ? { type: 'math', text: node.text, raw: true } : node)
    } else if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'strike' || node.type === 'link') {
      out.push({ ...node, children: applyRawLatex(node.children) })
    } else {
      out.push(node)
    }
  }
  return out
}

function parseInline(input: string, depth = 0, inLink = false): MarkdownInline[] {
  if (!input) return []
  if (depth > MAX_INLINE_DEPTH) return [{ type: 'text', text: input }]

  const out: MarkdownInline[] = []
  const mathScan: MathScanCache = { noSingleCloseBefore: 0 }
  let bracketMatches: Int32Array | null = null
  let parenMatches: Int32Array | null = null
  let buffer = ''
  const flushText = () => {
    if (!buffer) return
    const last = out[out.length - 1]
    if (last && last.type === 'text') last.text += buffer
    else out.push({ type: 'text', text: buffer })
    buffer = ''
  }
  const pushNode = (node: MarkdownInline) => {
    flushText()
    out.push(node)
  }

  let i = 0
  while (i < input.length) {
    const ch = input[i]

    if (ch === '\\' && i + 1 < input.length) {
      const next = input[i + 1]
      if (next === '(' || next === '[') {
        const close = findUnescaped(input, i + 2, next === '(' ? '\\)' : '\\]')
        if (close !== -1) {
          const text = input.slice(i + 2, close).trim()
          if (text) {
            pushNode({ type: 'math', text })
            i = close + 2
            continue
          }
        }
      } else if (next === '$') {
        buffer += '$'
        i += 2
        continue
      }
    }

    if (ch === '$') {
      const math = matchDollarMath(input, i, mathScan)
      if (math) {
        if (math.kind === 'text') {
          buffer += input.slice(i, math.end)
          i = math.end
          continue
        }
        pushNode({ type: 'math', text: math.text })
        i = math.end
        continue
      }
    }

    if (ch === '\\' && i + 1 < input.length && ESCAPABLE_RE.test(input[i + 1])) {
      buffer += input[i + 1]
      i += 2
      continue
    }

    if (ch === '\n') {
      pushNode({ type: 'break' })
      i += 1
      continue
    }

    if (ch === '`') {
      let run = 1
      while (input[i + run] === '`') run += 1
      const fence = '`'.repeat(run)
      const close = input.indexOf(fence, i + run)
      if (close !== -1) {
        let code = input.slice(i + run, close).replace(/\n/g, ' ')
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
          code = code.slice(1, -1)
        }
        pushNode({ type: 'code', text: code })
        i = close + run
        continue
      }
      buffer += fence
      i += run
      continue
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      let run = 1
      while (input[i + run] === ch) run += 1
      const delimiterLength = ch === '~' ? (run >= 2 ? 2 : 0) : Math.min(run, 3)
      if (delimiterLength > 0) {
        const delimiter = ch.repeat(delimiterLength)
        const leftBoundary = ch !== '_' || i === 0 || /[\s([{]/.test(input[i - 1])
        const nextChar = input[i + delimiterLength] ?? ''
        const singleBoundaryOk = delimiterLength > 1 || (nextChar && !/\s/.test(nextChar))
        if (leftBoundary && singleBoundaryOk) {
          const close = findClosingDelimiter(input, i + delimiterLength, delimiter, ch, delimiterLength)
          if (close !== -1) {
            const beforeClose = input[close - 1] ?? ''
            const inner = input.slice(i + delimiterLength, close)
            const canWrap = inner.trim().length > 0 && (delimiterLength > 1 || !/\s/.test(beforeClose))
            if (canWrap) {
              const children = parseInline(inner, depth + 1, inLink)
              if (delimiterLength === 1) pushNode({ type: 'emphasis', children })
              else if (delimiterLength === 2) {
                pushNode({ type: ch === '~' ? 'strike' : 'strong', children })
              } else {
                pushNode({ type: 'strong', children: [{ type: 'emphasis', children }] })
              }
              i = close + delimiterLength
              continue
            }
          }
        }
      }
      buffer += ch.repeat(run)
      i += run
      continue
    }

    if (!inLink && ch === '[') {
      if (!bracketMatches) bracketMatches = buildDelimiterMatches(input, '[', ']')
      if (!parenMatches) parenMatches = buildDelimiterMatches(input, '(', ')')
      const link = parseLinkAt(input, i, bracketMatches, parenMatches)
      if (link) {
        pushNode({ type: 'link', href: link.href, children: parseInline(link.label, depth + 1, true) })
        i = link.end
        continue
      }
    }

    if (!inLink && ch === '<') {
      const autoLink = /^<((?:https?:\/\/|mailto:)[^<>\s]+)>/i.exec(input.slice(i))
      if (autoLink) {
        const href = sanitizeMarkdownHref(autoLink[1])
        if (href) {
          pushNode({ type: 'link', href, children: [{ type: 'text', text: autoLink[1] }] })
          i += autoLink[0].length
          continue
        }
      }
    }

    buffer += ch
    i += 1
  }

  flushText()
  return depth === 0 ? applyRawLatex(out) : out
}

function matchMathBlock(lines: string[], index: number): { text: string; next: number } | null {
  const trimmed = lines[index].trim()
  const open = trimmed.startsWith('$$') ? '$$' : trimmed.startsWith('\\[') ? '\\[' : null
  if (!open) return null
  const close = open === '$$' ? '$$' : '\\]'
  const afterOpen = trimmed.slice(open.length)
  const sameLine = afterOpen.indexOf(close)
  if (sameLine !== -1) {
    if (afterOpen.slice(sameLine + close.length).trim()) return null
    const text = afterOpen.slice(0, sameLine).trim()
    return text ? { text, next: index + 1 } : null
  }
  const collected: string[] = []
  if (afterOpen.trim()) collected.push(afterOpen.trim())
  let j = index + 1
  while (j < lines.length) {
    const line = lines[j]
    const closeIndex = line.indexOf(close)
    if (closeIndex !== -1) {
      if (line.slice(closeIndex + close.length).trim()) return null
      const before = line.slice(0, closeIndex).trim()
      if (before) collected.push(before)
      const text = collected.join('\n').trim()
      return text ? { text, next: j + 1 } : null
    }
    collected.push(line)
    j += 1
  }
  return null
}

function parseList(
  lines: string[],
  startIndex: number,
  depth: number,
): { block: Extract<MarkdownBlock, { type: 'list' }>; next: number } {
  const first = matchListMarker(lines[startIndex])
  if (!first) {
    return {
      block: { type: 'list', ordered: false, start: 1, items: [] },
      next: startIndex + 1,
    }
  }
  const baseIndent = first.indent
  const ordered = first.ordered
  const start = first.start
  const items: MarkdownListItem[] = []
  let i = startIndex

  while (i < lines.length) {
    const marker = matchListMarker(lines[i])
    if (!marker || marker.indent !== baseIndent || marker.ordered !== ordered) break
    const firstContent = marker.content
    const continuation: string[] = []
    let pendingBlanks: string[] = []
    i += 1

    while (i < lines.length) {
      const line = lines[i]
      if (!line.trim()) {
        pendingBlanks.push('')
        i += 1
        continue
      }
      const indent = countIndent(line)
      const nextMarker = matchListMarker(line)
      if (indent === baseIndent && nextMarker && nextMarker.ordered === ordered) {
        break
      }
      if (indent > baseIndent) {
        if (pendingBlanks.length > 0) {
          continuation.push(...pendingBlanks)
          pendingBlanks = []
        }
        continuation.push(line)
        i += 1
        continue
      }
      if (pendingBlanks.length === 0 && !nextMarker && !isBlockStarter(lines, i)) {
        continuation.push(line.trimStart())
        i += 1
        continue
      }
      break
    }

    let minIndent = Number.POSITIVE_INFINITY
    for (const line of continuation) {
      if (!line.trim()) continue
      const indent = countIndent(line)
      if (indent === 0) {
        minIndent = 0
        break
      }
      minIndent = Math.min(minIndent, indent)
    }
    if (!Number.isFinite(minIndent)) minIndent = 0
    const normalizedContinuation = continuation.map((line) => {
      if (!line.trim()) return ''
      return line.slice(Math.min(minIndent, countIndent(line)))
    })

    const itemLines = [firstContent, ...normalizedContinuation]
    while (itemLines.length > 0 && !itemLines[0].trim()) itemLines.shift()
    while (itemLines.length > 0 && !itemLines[itemLines.length - 1].trim()) itemLines.pop()
    items.push({ children: parseBlocks(itemLines.length > 0 ? itemLines : [''], depth + 1) })
  }

  return {
    block: { type: 'list', ordered, start, items },
    next: i,
  }
}

function parseBlocks(lines: string[], depth: number): MarkdownBlock[] {
  if (depth > MAX_BLOCK_DEPTH) {
    const text = lines.join('\n').trim()
    return text ? [{ type: 'paragraph', children: parseInline(text, MAX_INLINE_DEPTH) }] : []
  }

  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    const mathBlock = matchMathBlock(lines, i)
    if (mathBlock) {
      blocks.push({ type: 'math', text: mathBlock.text })
      i = mathBlock.next
      continue
    }

    const fence = matchFence(line)
    if (fence) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !isClosingFence(lines[i], fence.char, fence.length)) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({
        type: 'code',
        lang: fence.info.split(/\s+/)[0] ?? '',
        text: codeLines.join('\n'),
      })
      continue
    }

    const heading = matchHeading(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, children: parseInline(heading.text, depth) })
      i += 1
      continue
    }

    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        const match = /^\s{0,3}>\s?(.*)$/.exec(lines[i])
        quoteLines.push(match ? match[1] : '')
        i += 1
      }
      blocks.push({ type: 'blockquote', children: parseBlocks(quoteLines, depth + 1) })
      continue
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]).map((cell) => parseInline(cell, depth))
      const rows: MarkdownInline[][][] = []
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]).slice(0, headers.length)
        while (cells.length < headers.length) cells.push('')
        rows.push(cells.map((cell) => parseInline(cell, depth)))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    const marker = matchListMarker(line)
    if (marker && marker.indent <= 3) {
      const result = parseList(lines, i, depth)
      if (result.block.items.length > 0) blocks.push(result.block)
      i = result.next
      continue
    }

    const paragraphLines: string[] = []
    while (i < lines.length) {
      const current = lines[i]
      if (!current.trim()) break
      if (paragraphLines.length > 0 && isBlockStarter(lines, i)) break
      paragraphLines.push(current.trim())
      i += 1
    }
    if (paragraphLines.length > 0) {
      blocks.push({ type: 'paragraph', children: parseInline(paragraphLines.join('\n'), depth) })
    } else {
      i += 1
    }
  }

  return blocks
}

/** Parses a safe subset of Markdown into renderable blocks without interpreting raw HTML. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  if (!source.trim()) return []
  const normalized = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
  return parseBlocks(normalized.split('\n'), 0)
}
