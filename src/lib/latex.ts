export type LatexRun =
  { type: 'text'; text: string } | { type: 'sub'; children: LatexRun[] } | { type: 'sup'; children: LatexRun[] }

const SYMBOLS: Record<string, string> = {
  times: '×',
  div: '÷',
  cdot: '·',
  ast: '∗',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  propto: '∝',
  lt: '<',
  gt: '>',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  angle: '∠',
  perp: '⊥',
  parallel: '∥',
  degree: '°',
  sum: '∑',
  prod: '∏',
  int: '∫',
  iint: '∬',
  iiint: '∭',
  oint: '∮',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  implies: '⇒',
  iff: '⇔',
  mapsto: '↦',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊆',
  subseteq: '⊆',
  supset: '⊇',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  land: '∧',
  lor: '∨',
  wedge: '∧',
  vee: '∨',
  oplus: '⊕',
  otimes: '⊗',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  circ: '∘',
  bullet: '•',
  prime: '′',
  ell: 'ℓ',
  hbar: 'ℏ',
  ldots: '…',
  cdots: '⋯',
  vdots: '⋮',
  ddots: '⋱',
  dots: '…',
  langle: '⟨',
  rangle: '⟩',
  lceil: '⌈',
  rceil: '⌉',
  lfloor: '⌊',
  rfloor: '⌋',
  lvert: '|',
  rvert: '|',
  vert: '|',
  Vert: '‖',
  quad: ' ',
  qquad: '  ',
}

const FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'ln',
  'log',
  'lg',
  'exp',
  'lim',
  'max',
  'min',
  'sup',
  'inf',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'mod',
  'bmod',
])

const TEXT_COMMANDS = new Set([
  'text',
  'textrm',
  'textbf',
  'textit',
  'textsf',
  'texttt',
  'mbox',
  'hbox',
  'operatorname',
])
const PASSTHROUGH_COMMANDS = new Set([
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'mathcal',
  'mathbb',
  'mathfrak',
  'boldsymbol',
  'bm',
  'pmb',
  'overline',
  'underline',
  'vec',
  'hat',
  'widehat',
  'bar',
  'tilde',
  'widetilde',
  'dot',
  'ddot',
  'boxed',
])
const IGNORED_COMMANDS = new Set([
  'limits',
  'nolimits',
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'scriptscriptstyle',
  'mathstrut',
  'phantom',
  'rm',
  'it',
  'bf',
])
const GROUP_SKIP_COMMANDS = new Set(['begin', 'end', 'color', 'hspace', 'vspace', 'kern', 'mkern', 'mskip', 'label'])
const STRUCTURAL_COMMANDS = ['frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'left', 'right', 'textcolor', 'not']

const KNOWN_RAW_COMMANDS = new Set<string>([
  ...Object.keys(SYMBOLS),
  ...FUNCTIONS,
  ...TEXT_COMMANDS,
  ...PASSTHROUGH_COMMANDS,
  ...IGNORED_COMMANDS,
  ...GROUP_SKIP_COMMANDS,
  ...STRUCTURAL_COMMANDS,
])

const RAW_UNDERSCORE_SCRIPT_RE = /[A-Za-z0-9)\]]_[A-Za-z0-9](?![A-Za-z0-9])/
const RAW_CARET_SCRIPT_RE = /[A-Za-z0-9)\]]\^(?:\{|[-+]?[A-Za-z0-9])/
const RAW_BRACE_SCRIPT_RE = /[_^]\{/
const COMMAND_NAME_RE = /\\([A-Za-z]+)/g
const NON_ATOMIC_RE = /[\s+\-*/=<>×÷·±∓≤≥≈≠≡,;:!?|()[\]−]/

interface ParseState {
  src: string
  pos: number
  strict: boolean
  mathSignal: boolean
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

function parseArgument(state: ParseState): LatexRun[] {
  const { src } = state
  while (state.pos < src.length && /\s/.test(src[state.pos])) state.pos += 1
  if (state.pos >= src.length) return []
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
    const numerator = parseArgument(state)
    const denominator = parseArgument(state)
    pushFraction(out, numerator, denominator)
    return
  }
  if (name === 'sqrt') {
    if (src[state.pos] === '[') {
      const close = src.indexOf(']', state.pos + 1)
      if (close !== -1) {
        const index = src.slice(state.pos + 1, close).trim()
        if (index) pushText(out, index)
        state.pos = close + 1
      }
    }
    const arg = parseArgument(state)
    pushText(out, '√')
    if (isAtomicRuns(arg)) pushRuns(out, arg)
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
    pushRuns(out, parseArgument(state))
    return
  }
  if (name === 'textcolor') {
    readLiteralGroup(state)
    pushRuns(out, parseArgument(state))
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
  let rawChunk: string | null = null
  if (!allowSpaces) {
    const next = src[cursor]
    if (next !== '{') {
      if (ch === '^' && (next === '-' || next === '+' || isAsciiDigit(next))) {
        let end = cursor + 1
        if (next === '-' || next === '+') {
          if (!isAsciiDigit(src[end] ?? '')) {
            pushText(out, ch)
            state.pos = start + 1
            return
          }
          end += 1
        }
        while (isAsciiDigit(src[end] ?? '')) end += 1
        rawChunk = src.slice(cursor, end)
      } else if (isAsciiAlnum(next) && !isAsciiAlnum(src[cursor + 1] ?? '')) {
        rawChunk = next
      } else {
        pushText(out, ch)
        state.pos = start + 1
        return
      }
    }
  }
  state.pos = cursor
  let arg: LatexRun[]
  if (rawChunk !== null) {
    state.pos = cursor + rawChunk.length
    arg = [textRun(rawChunk)]
  } else {
    arg = parseArgument(state)
  }
  if (arg.length === 0) {
    pushText(out, ch)
    return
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
  while (state.pos < src.length) {
    const ch = src[state.pos]
    if (stopAtBrace && ch === '}') {
      state.pos += 1
      break
    }
    if (ch === '\\') {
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
  return out
}

/** Detects whether plain AI text contains raw LaTeX fragments that should be typeset. */
export function hasRawLatexSignal(text: string): boolean {
  if (RAW_BRACE_SCRIPT_RE.test(text) || RAW_UNDERSCORE_SCRIPT_RE.test(text) || RAW_CARET_SCRIPT_RE.test(text)) {
    return true
  }
  COMMAND_NAME_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMMAND_NAME_RE.exec(text)) !== null) {
    if (KNOWN_RAW_COMMANDS.has(match[1])) return true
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
  const state: ParseState = { src: source, pos: 0, strict: !raw, mathSignal: raw ? hasRawLatexSignal(source) : true }
  if (raw && !state.mathSignal) return [textRun(source)]
  return mergeRuns(parseSequence(state, false, false))
}
