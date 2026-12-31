import { hasRawLatexSignal } from './latex'
import {
  buildDelimiterMatches,
  createFindUnescapedCache,
  findUnescaped,
  parseLinkAt,
  sanitizeMarkdownHref,
  type FindUnescapedCache,
} from './markdownLinks'
import {
  isTableStart,
  parseMarkdownTableAlignments,
  splitMarkdownTableRow,
  type MarkdownTableAlignment,
} from './markdownTable'

export { sanitizeMarkdownHref } from './markdownLinks'
export { splitMarkdownTableRow } from './markdownTable'
export type { MarkdownTableAlignment } from './markdownTable'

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
  | { type: 'table'; headers: MarkdownInline[][]; rows: MarkdownInline[][][]; alignments: MarkdownTableAlignment[] }
  | { type: 'math'; text: string }

export interface MarkdownListItem {
  children: MarkdownBlock[]
}

const MAX_BLOCK_DEPTH = 8
const MAX_INLINE_DEPTH = 8
const ESCAPABLE_RE = /[\\`*_{}[\]()#+\-.!>~|]/

interface ListMarker {
  indent: number
  ordered: boolean
  start: number
  content: string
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

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index]
  if (matchFence(line) || matchHeading(line) || isHorizontalRule(line) || isBlockquoteLine(line)) return true
  const marker = matchListMarker(line)
  if (marker && marker.indent <= 3) return true
  return isTableStart(lines, index)
}

function skipInlineCodeSpan(input: string, start: number): number {
  let run = 1
  while (input[start + run] === '`') run += 1
  const close = input.indexOf('`'.repeat(run), start + run)
  return close === -1 ? start + run : close + run
}

function findClosingDelimiter(
  input: string,
  from: number,
  delimiter: string,
  char: string,
  length: number,
  mathCache: MathScanCache,
  unescapedCache: FindUnescapedCache,
): number {
  let i = from
  while (i < input.length) {
    const ch = input[i]
    if (ch === '\\') {
      if (input[i + 1] === '(' || input[i + 1] === '[') {
        const close = findUnescaped(input, i + 2, input[i + 1] === '(' ? '\\)' : '\\]', {
          skipCodeSpans: true,
          cache: unescapedCache,
        })
        if (close !== -1) {
          i = close + 2
          continue
        }
      }
      i += 2
      continue
    }
    if (ch === '`') {
      i = skipInlineCodeSpan(input, i)
      continue
    }
    if (ch === '$') {
      const math = matchDollarMath(input, i, mathCache, unescapedCache)
      if (math) {
        i = math.end
        continue
      }
    }
    if (input.startsWith(delimiter, i)) {
      if (i > from) {
        const after = i + length < input.length ? input[i + length] : ''
        const before = input[i - 1] ?? ''
        if (char === '_' && /[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after)) {
          i += length
          continue
        }
        if (char === '*' && length === 1 && (before === '*' || after === '*')) {
          i += 1
          continue
        }
        return i
      }
      i += length
      continue
    }
    i += 1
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
    const ch = text[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '`') {
      i = skipInlineCodeSpan(text, i) - 1
      continue
    }
    if (ch === '$') return true
  }
  return false
}

type DollarMathMatch = { kind: 'math'; text: string; end: number } | { kind: 'text'; end: number }

function matchDollarMath(
  input: string,
  start: number,
  cache: MathScanCache,
  unescapedCache: FindUnescapedCache,
): DollarMathMatch | null {
  if (input.startsWith('$$', start)) {
    const close = findUnescaped(input, start + 2, '$$', { skipCodeSpans: true, cache: unescapedCache })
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
    if (ch === '`') {
      const nextNewline = input.indexOf('\n', j)
      const lineLimit = nextNewline === -1 ? input.length : nextNewline
      const codeEnd = skipInlineCodeSpan(input, j)
      if (codeEnd > lineLimit) {
        let run = 1
        while (input[j + run] === '`') run += 1
        j += run - 1
      } else {
        j = codeEnd - 1
      }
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
  const unescapedCache = createFindUnescapedCache()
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
        const close = findUnescaped(input, i + 2, next === '(' ? '\\)' : '\\]', {
          skipCodeSpans: true,
          cache: unescapedCache,
        })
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
      const math = matchDollarMath(input, i, mathScan, unescapedCache)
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
          const close = findClosingDelimiter(
            input,
            i + delimiterLength,
            delimiter,
            ch,
            delimiterLength,
            mathScan,
            unescapedCache,
          )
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
      const headers = splitMarkdownTableRow(lines[i]).map((cell) => parseInline(cell, depth))
      const alignments = parseMarkdownTableAlignments(splitMarkdownTableRow(lines[i + 1]))
      const rows: MarkdownInline[][][] = []
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitMarkdownTableRow(lines[i]).slice(0, headers.length)
        while (cells.length < headers.length) cells.push('')
        rows.push(cells.map((cell) => parseInline(cell, depth)))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows, alignments })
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
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let openFence: { char: '`' | '~'; length: number } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (openFence) {
      if (isClosingFence(line, openFence.char, openFence.length)) openFence = null
      continue
    }
    const fence = matchFence(line)
    if (fence) {
      openFence = { char: fence.char, length: fence.length }
      continue
    }
    if (line.includes('\t')) lines[i] = line.replace(/\t/g, '    ')
  }
  return parseBlocks(lines, 0)
}
