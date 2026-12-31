export type LatexRun =
  { type: 'text'; text: string } | { type: 'sub'; children: LatexRun[] } | { type: 'sup'; children: LatexRun[] }

import {
  FUNCTIONS,
  GROUP_SKIP_COMMANDS,
  IGNORED_COMMANDS,
  KNOWN_RAW_COMMANDS,
  PASSTHROUGH_COMMANDS,
  SYMBOLS,
  TEXT_COMMANDS,
} from './latexTables'

const MAX_PARSE_DEPTH = 48
const MAX_PARSE_NODES = 20_000
const NON_ATOMIC_RE = /[\s+\-*/=<>×÷·±∓≤≥≈≠≡,;:!?|()[\]−]/

interface ProtectedRange {
  start: number
  end: number
}

interface ParseState {
  src: string
  pos: number
  strict: boolean
  mathSignal: boolean
  /** Guards recursive groups/commands against pathological nesting. */
  depth: number
  /** Bounds the number of commands/scripts processed from one input. */
  nodes: number
  protectedRanges: readonly ProtectedRange[]
}

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')
}

function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isAsciiAlnum(ch: string): boolean {
  return isAsciiLetter(ch) || isAsciiDigit(ch)
}

function collectRawProtectedRanges(src: string): ProtectedRange[] {
  const rawRanges: ProtectedRange[] = []
  const addMatches = (regex: RegExp, requireBoundary: boolean) => {
    regex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(src)) !== null) {
      const start = match.index
      const text = match[0]
      if (!text) {
        regex.lastIndex += 1
        continue
      }
      if (requireBoundary && start > 0) {
        const prev = src[start - 1]
        if (isAsciiAlnum(prev) || prev === '\\') continue
      }
      rawRanges.push({ start, end: start + text.length })
    }
  }
  // URLs, Windows drive paths and UNC paths are prose/code, not LaTeX math.
  addMatches(/(?:https?:\/\/|ftp:\/\/|mailto:)[^\s<>"'\x60，。；、）】》{}]+/gi, false)
  addMatches(/[A-Za-z]:\\[^\s<>"'\x60，。；、）】》|{}]*/g, true)
  addMatches(/\\\\[A-Za-z0-9_.$-]+(?:\\[^\s<>"'\x60，。；、）】》|{}]*)?/g, true)
  if (rawRanges.length === 0) return []
  rawRanges.sort((a, b) => a.start - b.start)
  const merged: ProtectedRange[] = []
  for (const range of rawRanges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

/** Returns the end of a protected range containing/starting at pos, or 0 when none. */
function protectedRangeEndAt(ranges: readonly ProtectedRange[], pos: number): number {
  if (ranges.length === 0) return 0
  let lo = 0
  let hi = ranges.length - 1
  let candidate = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid].start <= pos) {
      candidate = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (candidate < 0) return 0
  const range = ranges[candidate]
  return pos < range.end ? range.end : 0
}

function findAsciiTokenStart(src: string, endExclusive: number): number {
  let start = endExclusive
  while (start > 0 && isAsciiAlnum(src[start - 1])) start -= 1
  return start
}

/** In raw prose, a known LaTeX command only counts when it isn't glued to a longer word/path. */
function isRawCommandBoundary(src: string, backslashPos: number): boolean {
  if (backslashPos <= 0) return true
  const prev = src[backslashPos - 1]
  if (prev === '\\') return false
  if (!isAsciiAlnum(prev)) return true
  const tokenStart = findAsciiTokenStart(src, backslashPos)
  return backslashPos - tokenStart === 1
}

/**
 * Raw mode only treats `_`/`^` as scripts when they follow a plausible math
 * atom, never inside identifiers such as `file_1` or `a_b`.
 */
function isRawScriptContext(src: string, scriptPos: number, ch: '^' | '_', ranges: readonly ProtectedRange[]): boolean {
  if (scriptPos <= 0) return false
  if (protectedRangeEndAt(ranges, scriptPos) > scriptPos) return false
  const prev = src[scriptPos - 1]
  const next = src[scriptPos + 1] ?? ''
  if (prev === ')' || prev === ']' || prev === '}' || prev === '°') return true
  if (isAsciiLetter(prev)) {
    const tokenStart = findAsciiTokenStart(src, scriptPos)
    if (tokenStart > 0 && src[tokenStart - 1] === '\\') return true
    if (scriptPos - tokenStart > 1) return false
    if (prev >= 'A' && prev <= 'Z') return true
    if (ch === '^') return true
    return next === '{' || next === '\\' || isAsciiDigit(next)
  }
  if (isAsciiDigit(prev)) {
    const tokenStart = findAsciiTokenStart(src, scriptPos)
    if (scriptPos - tokenStart > 1) return false
    return ch === '^' || isAsciiDigit(next)
  }
  if (prev.charCodeAt(0) > 127) {
    return ch === '^' || next === '{' || next === '\\' || isAsciiDigit(next) || isAsciiLetter(next)
  }
  return false
}

function readScriptToken(src: string, cursor: number, ch: '^' | '_', allowSpaces: boolean): string | null {
  const next = src[cursor] ?? ''
  if (!next || next === '{' || next === '\\') return null
  let index = cursor
  if ((ch === '^' || allowSpaces) && (next === '-' || next === '+')) {
    if (!isAsciiDigit(src[index + 1] ?? '')) return null
    index += 1
  }
  if (isAsciiDigit(src[index] ?? '')) {
    let end = index
    while (isAsciiDigit(src[end] ?? '')) end += 1
    if (!allowSpaces && isAsciiAlnum(src[end] ?? '')) return null
    return src.slice(cursor, end)
  }
  if (isAsciiAlnum(next)) {
    if (!allowSpaces && isAsciiAlnum(src[cursor + 1] ?? '')) return null
    return next
  }
  return allowSpaces ? next : null
}

function hasRawScriptSignalAt(src: string, pos: number, ranges: readonly ProtectedRange[]): boolean {
  const ch = src[pos]
  if (ch !== '^' && ch !== '_') return false
  if (!isRawScriptContext(src, pos, ch, ranges)) return false
  const next = src[pos + 1] ?? ''
  if (!next) return false
  if (next === '{' || next === '\\') return true
  return readScriptToken(src, pos + 1, ch, false) !== null
}

function textRun(text: string): LatexRun {
  return { type: 'text', text }
}

function pushText(out: LatexRun[], text: string): void {
  if (!text) return
  const last = out[out.length - 1]
  if (last && last.type === 'text') last.text += text
  else out.push({ type: 'text', text })
}

function pushRun(out: LatexRun[], run: LatexRun): void {
  if (run.type === 'text') pushText(out, run.text)
  else out.push(run)
}

function pushRuns(out: LatexRun[], runs: LatexRun[]): void {
  for (const run of runs) pushRun(out, run)
}

function mergeRuns(runs: LatexRun[]): LatexRun[] {
  const out: LatexRun[] = []
  for (const run of runs) {
    if (run.type === 'text') pushText(out, run.text)
    else out.push({ type: run.type, children: mergeRuns(run.children) })
  }
  return out
}

function isAtomicRuns(runs: LatexRun[]): boolean {
  for (const run of runs) {
    if (run.type === 'text') {
      if (NON_ATOMIC_RE.test(run.text)) return false
    } else if (!isAtomicRuns(run.children)) {
      return false
    }
  }
  return true
}

function isEmptyRuns(runs: LatexRun[]): boolean {
  return runs.every((run) => run.type === 'text' && run.text.trim() === '')
}

const OPERAND_TEXT_END_RE = /[A-Za-z0-9)\]]$/

const BINARY_OPERATOR_CHARS = new Set([
  '+',
  '-',
  '*',
  '/',
  '=',
  '<',
  '>',
  '±',
  '∓',
  '×',
  '÷',
  '·',
  '≤',
  '≥',
  '≈',
  '≠',
  '≡',
  '∝',
  ',',
  ';',
])
const BINARY_OPERATOR_COMMANDS = new Set([
  'pm',
  'mp',
  'times',
  'div',
  'cdot',
  'le',
  'leq',
  'ge',
  'geq',
  'leqslant',
  'geqslant',
  'ne',
  'neq',
  'approx',
  'equiv',
  'sim',
  'propto',
  'lt',
  'gt',
])

/** True when the next token cannot be a command argument (end, closing brace, or binary operator). */
function isMissingArgumentStart(src: string, pos: number): boolean {
  if (pos >= src.length) return true
  const ch = src[pos]
  if (ch === '}' || ch === ']' || ch === ')' || ch === '&' || ch === '^' || ch === '_') return true
  if (BINARY_OPERATOR_CHARS.has(ch)) return true
  if (ch === '\\') {
    const match = /^\\([A-Za-z]+)/.exec(src.slice(pos))
    if (match && BINARY_OPERATOR_COMMANDS.has(match[1])) return true
  }
  return false
}

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  x: 'ˣ',
  a: 'ᵃ',
  b: 'ᵇ',
  c: 'ᶜ',
  d: 'ᵈ',
  e: 'ᵉ',
  f: 'ᶠ',
  g: 'ᵍ',
  h: 'ʰ',
  j: 'ʲ',
  k: 'ᵏ',
  l: 'ˡ',
  m: 'ᵐ',
  o: 'ᵒ',
  p: 'ᵖ',
  r: 'ʳ',
  s: 'ˢ',
  t: 'ᵗ',
  u: 'ᵘ',
  v: 'ᵛ',
  w: 'ʷ',
  y: 'ʸ',
  z: 'ᶻ',
}

function toSuperscript(text: string): string | null {
  let out = ''
  for (const ch of text) {
    const mapped = SUPERSCRIPT_DIGITS[ch]
    if (!mapped) return null
    out += mapped
  }
  return out || null
}

/** True when the previous output run ends in an operand that would bind to a following fraction. */
function endsWithOperand(runs: LatexRun[]): boolean {
  const last = runs[runs.length - 1]
  if (!last) return false
  if (last.type !== 'text') return true
  return OPERAND_TEXT_END_RE.test(last.text)
}

const FRACTION_FACTOR_COMMANDS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'left', 'operatorname'])

/** True when the source at pos starts an operand that would bind to a preceding fraction. */
function startsWithOperand(src: string, pos: number): boolean {
  const next = src[pos] ?? ''
  if (!next || /\s/.test(next)) return false
  if (isAsciiAlnum(next) || next === '{' || next === '(' || next === '[' || next === '^' || next === '_') {
    return true
  }
  if (next === '\\') {
    const match = /^\\([A-Za-z]+)/.exec(src.slice(pos))
    if (!match) return false
    const cmd = match[1]
    if (FUNCTIONS.has(cmd) || FRACTION_FACTOR_COMMANDS.has(cmd)) return true
    const symbol = SYMBOLS[cmd]
    return Boolean(symbol && /^[\u0370-\u03ff]$/.test(symbol))
  }
  return false
}

/** A radicand keeps `√x` only for a single letter, number or symbol; compound ones get parentheses. */
function isSimpleRadicand(runs: LatexRun[]): boolean {
  if (runs.length !== 1) return false
  const only = runs[0]
  if (only.type !== 'text') return false
  if (/^[A-Za-z]$/.test(only.text) || /^\d+(?:\.\d+)?$/.test(only.text)) return true
  return [...only.text].length === 1 && !NON_ATOMIC_RE.test(only.text)
}

function readLiteralGroup(state: ParseState): string {
  const { src } = state
  while (state.pos < src.length && /\s/.test(src[state.pos])) state.pos += 1
  if (state.pos >= src.length) return ''
  if (src[state.pos] !== '{') {
    if (src[state.pos] === '\\') {
      state.pos += 1
      const start = state.pos
      while (state.pos < src.length && isAsciiLetter(src[state.pos])) state.pos += 1
      const name = src.slice(start, state.pos)
      return SYMBOLS[name] ?? name
    }
    const ch = src[state.pos]
    state.pos += 1
    return ch
  }
  state.pos += 1
  let depth = 1
  let out = ''
  while (state.pos < src.length && depth > 0) {
    const ch = src[state.pos]
    if (ch === '\\') {
      const next = src[state.pos + 1] ?? ''
      if (next && '{}%$_&#'.includes(next)) {
        out += next
        state.pos += 2
        continue
      }
      out += ch
      state.pos += 1
      continue
    }
    if (ch === '{') {
      depth += 1
      out += ch
      state.pos += 1
      continue
    }
    if (ch === '}') {
      depth -= 1
      state.pos += 1
      if (depth === 0) break
      out += ch
      continue
    }
    out += ch
    state.pos += 1
  }
  return out
}

function parseDelimiter(state: ParseState): string {
  const { src } = state
  while (state.pos < src.length && /\s/.test(src[state.pos])) state.pos += 1
  if (state.pos >= src.length) return ''
  const ch = src[state.pos]
  if (ch !== '\\') {
    state.pos += 1
    return ch === '.' ? '' : ch
  }
  state.pos += 1
  if (state.pos >= src.length) return ''
  if (isAsciiLetter(src[state.pos])) {
    const start = state.pos
    while (state.pos < src.length && isAsciiLetter(src[state.pos])) state.pos += 1
    const name = src.slice(start, state.pos)
    return SYMBOLS[name] ?? ''
  }
  const next = src[state.pos]
  state.pos += 1
  if (next === '.') return ''
  return next
}

function swallowRemaining(state: ParseState, out: LatexRun[]): void {
  if (state.pos < state.src.length) {
    pushText(out, state.src.slice(state.pos))
    state.pos = state.src.length
  }
}

function parseArgument(state: ParseState): LatexRun[] | null {
  const { src } = state
  const argStart = state.pos
  while (state.pos < src.length && /\s/.test(src[state.pos])) state.pos += 1
  if (state.pos >= src.length || isMissingArgumentStart(src, state.pos)) {
    // Leave the separator/remainder untouched so malformed commands stay readable.
    state.pos = argStart
    return null
  }
  if (src[state.pos] === '{') {
    state.pos += 1
    return parseSequence(state, true, true)
  }
  const out: LatexRun[] = []
  if (src[state.pos] === '\\') parseCommand(state, out)
  else {
    pushText(out, src[state.pos])
    state.pos += 1
  }
  return out
}

function pushFraction(out: LatexRun[], numerator: LatexRun[], denominator: LatexRun[]): void {
  const wrap = (runs: LatexRun[]): LatexRun[] => (isAtomicRuns(runs) ? runs : [textRun('('), ...runs, textRun(')')])
  pushRuns(out, wrap(numerator))
  pushText(out, '/')
  pushRuns(out, wrap(denominator))
}

function handleSymbolCommand(state: ParseState, ch: string, out: LatexRun[]): void {
  switch (ch) {
    case '\\':
      pushText(out, ' ')
      return
    case ',':
    case ';':
    case ':':
    case ' ':
      pushText(out, ' ')
      return
    case '!':
      return
    case '{':
    case '}':
    case '%':
    case '$':
    case '&':
    case '#':
    case '_':
      pushText(out, ch)
      return
    case '|':
      pushText(out, '‖')
      return
    default:
      pushText(out, state.strict ? ch : `\\${ch}`)
  }
}

function parseCommand(state: ParseState, out: LatexRun[]): void {
  if (state.depth >= MAX_PARSE_DEPTH || state.nodes >= MAX_PARSE_NODES) {
    swallowRemaining(state, out)
    return
  }
  state.depth += 1
  state.nodes += 1
  const commandStart = state.pos
  try {
    parseCommandBody(state, out, commandStart)
  } finally {
    state.depth -= 1
  }
}

function parseCommandBody(state: ParseState, out: LatexRun[], commandStart: number): void {
  const { src } = state
  state.pos += 1
  if (state.pos >= src.length) {
    pushText(out, '\\')
    return
  }
  const ch = src[state.pos]
  if (!isAsciiLetter(ch)) {
    state.pos += 1
    handleSymbolCommand(state, ch, out)
    return
  }
  let end = state.pos
  while (end < src.length && isAsciiLetter(src[end])) end += 1
  const name = src.slice(state.pos, end)
  state.pos = end
  if (name === 'operatorname' && src[state.pos] === '*') state.pos += 1

  if (name === 'left' || name === 'right') {
    pushText(out, parseDelimiter(state))
    return
  }
  if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
    const numeratorStart = state.pos
    const numerator = parseArgument(state)
    if (numerator === null) {
      pushText(out, src.slice(commandStart, numeratorStart))
      return
    }
    const denominatorStart = state.pos
    const denominator = parseArgument(state)
    if (denominator === null) {
      pushText(out, src.slice(commandStart, denominatorStart))
      return
    }
    if (endsWithOperand(out) || startsWithOperand(src, state.pos)) {
      pushText(out, '(')
      pushFraction(out, numerator, denominator)
      pushText(out, ')')
    } else {
      pushFraction(out, numerator, denominator)
    }
    return
  }
  if (name === 'sqrt') {
    let indexText = ''
    if (src[state.pos] === '[') {
      const close = src.indexOf(']', state.pos + 1)
      if (close !== -1) {
        indexText = src.slice(state.pos + 1, close).trim()
        state.pos = close + 1
      }
    }
    const argumentStart = state.pos
    const arg = parseArgument(state)
    if (arg === null) {
      pushText(out, src.slice(commandStart, argumentStart))
      return
    }
    let rootPrefix = ''
    let rootSymbol = '√'
    if (indexText) {
      if (indexText === '2') {
        rootSymbol = '√'
      } else if (indexText === '3') {
        rootSymbol = '∛'
      } else if (indexText === '4') {
        rootSymbol = '∜'
      } else {
        rootPrefix = toSuperscript(indexText) ?? `(${indexText})`
      }
    }
    pushText(out, `${rootPrefix}${rootSymbol}`)
    if (arg.length === 0) return
    if (isSimpleRadicand(arg)) pushRuns(out, arg)
    else {
      pushText(out, '(')
      pushRuns(out, arg)
      pushText(out, ')')
    }
    return
  }
  if (TEXT_COMMANDS.has(name)) {
    pushText(out, readLiteralGroup(state))
    return
  }
  if (PASSTHROUGH_COMMANDS.has(name)) {
    const argumentStart = state.pos
    const arg = parseArgument(state)
    if (arg === null) {
      pushText(out, src.slice(commandStart, argumentStart))
      return
    }
    pushRuns(out, arg)
    return
  }
  if (name === 'textcolor') {
    readLiteralGroup(state)
    const argumentStart = state.pos
    const arg = parseArgument(state)
    if (arg === null) {
      pushText(out, src.slice(commandStart, argumentStart))
      return
    }
    pushRuns(out, arg)
    return
  }
  if (GROUP_SKIP_COMMANDS.has(name)) {
    readLiteralGroup(state)
    return
  }
  if (IGNORED_COMMANDS.has(name)) return
  if (name === 'not') {
    while (state.pos < src.length && /\s/.test(src[state.pos])) state.pos += 1
    const next = src[state.pos] ?? ''
    if (next === '=') {
      state.pos += 1
      pushText(out, '≠')
    } else if (next === '<') {
      state.pos += 1
      pushText(out, '≮')
    } else if (next === '>') {
      state.pos += 1
      pushText(out, '≯')
    } else {
      pushText(out, '¬')
    }
    return
  }
  const symbol = SYMBOLS[name]
  if (symbol !== undefined) {
    pushText(out, symbol)
    return
  }
  if (FUNCTIONS.has(name)) {
    pushText(out, name)
    return
  }
  pushText(out, state.strict ? name : `\\${name}`)
}

function parseScript(state: ParseState, out: LatexRun[], ch: '^' | '_', inGroup: boolean): void {
  const { src } = state
  const start = state.pos
  if (state.nodes >= MAX_PARSE_NODES) {
    swallowRemaining(state, out)
    return
  }
  if (!state.strict && !isRawScriptContext(src, start, ch, state.protectedRanges)) {
    pushText(out, ch)
    state.pos = start + 1
    return
  }
  state.nodes += 1
  const allowSpaces = state.strict || inGroup
  let cursor = start + 1
  if (allowSpaces) while (cursor < src.length && /\s/.test(src[cursor])) cursor += 1
  if (cursor >= src.length) {
    pushText(out, ch)
    state.pos = start + 1
    return
  }
  if (!allowSpaces && !state.mathSignal) {
    pushText(out, ch)
    state.pos = start + 1
    return
  }
  if (ch === '^' && src.startsWith('\\circ', cursor) && !isAsciiLetter(src[cursor + 5] ?? '')) {
    state.pos = cursor + 5
    pushText(out, '°')
    return
  }
  let arg: LatexRun[]
  if (src[cursor] === '{' || src[cursor] === '\\') {
    if (isMissingArgumentStart(src, cursor)) {
      pushText(out, ch)
      state.pos = start + 1
      return
    }
    state.pos = cursor
    const parsedArg = parseArgument(state)
    if (parsedArg === null) {
      pushText(out, ch)
      state.pos = start + 1
      return
    }
    arg = parsedArg
    // Empty/whitespace-only groups such as `x^{}` must not leak a stray `^`/`_` into the output.
    if (isEmptyRuns(arg)) return
  } else {
    const token = readScriptToken(src, cursor, ch, allowSpaces)
    if (token === null) {
      pushText(out, ch)
      state.pos = start + 1
      return
    }
    state.pos = cursor + token.length
    arg = [textRun(token)]
  }
  if (ch === '^' && arg.length === 1 && arg[0].type === 'text' && (arg[0].text === '∘' || arg[0].text === '°')) {
    pushText(out, '°')
    return
  }
  pushRun(out, { type: ch === '_' ? 'sub' : 'sup', children: mergeRuns(arg) })
}

function parseSequence(state: ParseState, stopAtBrace: boolean, inGroup: boolean): LatexRun[] {
  const { src } = state
  const out: LatexRun[] = []
  if (state.depth >= MAX_PARSE_DEPTH) {
    swallowRemaining(state, out)
    return out
  }
  state.depth += 1
  try {
    while (state.pos < src.length) {
      const rangeEnd = protectedRangeEndAt(state.protectedRanges, state.pos)
      if (rangeEnd > state.pos) {
        pushText(out, src.slice(state.pos, rangeEnd))
        state.pos = rangeEnd
        continue
      }
      const ch = src[state.pos]
      if (stopAtBrace && ch === '}') {
        state.pos += 1
        break
      }
      if (ch === '\\') {
        if (!state.strict && src[state.pos + 1] === '\\') {
          // Raw prose keeps escaped double backslashes literal instead of turning them into spaces.
          pushText(out, src.slice(state.pos, state.pos + 2))
          state.pos += 2
          continue
        }
        if (!state.strict && !isRawCommandBoundary(src, state.pos)) {
          pushText(out, '\\')
          state.pos += 1
          continue
        }
        parseCommand(state, out)
        continue
      }
      if (ch === '{') {
        if (state.strict || inGroup) {
          state.pos += 1
          pushRuns(out, parseSequence(state, true, true))
        } else {
          pushText(out, '{')
          state.pos += 1
        }
        continue
      }
      if (ch === '}') {
        pushText(out, '}')
        state.pos += 1
        continue
      }
      if (ch === '^' || ch === '_') {
        parseScript(state, out, ch, inGroup)
        continue
      }
      if ((ch === '~' || ch === '&') && (state.strict || inGroup)) {
        pushText(out, ' ')
        state.pos += 1
        continue
      }
      pushText(out, ch)
      state.pos += 1
    }
  } finally {
    state.depth -= 1
  }
  return out
}

/** Detects whether plain AI text contains raw LaTeX fragments that should be typeset. */
export function hasRawLatexSignal(text: string): boolean {
  if (!text) return false
  const protectedRanges = collectRawProtectedRanges(text)
  let pos = 0
  while (pos < text.length) {
    const rangeEnd = protectedRangeEndAt(protectedRanges, pos)
    if (rangeEnd > pos) {
      pos = rangeEnd
      continue
    }
    const ch = text[pos]
    if (ch === '\\') {
      if (text[pos + 1] === '\\') {
        pos += 2
        continue
      }
      if (!isRawCommandBoundary(text, pos)) {
        pos += 1
        continue
      }
      let end = pos + 1
      while (end < text.length && isAsciiLetter(text[end])) end += 1
      if (end > pos + 1) {
        if (KNOWN_RAW_COMMANDS.has(text.slice(pos + 1, end))) return true
        pos = end
        continue
      }
    }
    if ((ch === '^' || ch === '_') && hasRawScriptSignalAt(text, pos, protectedRanges)) return true
    pos += 1
  }
  return false
}

/**
 * Converts a small LaTeX subset into readable Unicode text with sub/superscript runs.
 * Raw mode preserves ordinary prose/unknown commands and only rewrites recognized math syntax.
 */
export function parseLatex(source: string, options: { raw?: boolean } = {}): LatexRun[] {
  if (!source) return []
  const raw = options.raw === true
  const protectedRanges = raw ? collectRawProtectedRanges(source) : []
  const mathSignal = raw ? hasRawLatexSignal(source) : true
  if (raw && !mathSignal) return [textRun(source)]
  const state: ParseState = {
    src: source,
    pos: 0,
    strict: !raw,
    mathSignal,
    depth: 0,
    nodes: 0,
    protectedRanges,
  }
  return mergeRuns(parseSequence(state, false, false))
}
