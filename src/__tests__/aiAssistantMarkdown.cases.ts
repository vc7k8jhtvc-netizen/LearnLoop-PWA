import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { describe, expect, it } from 'vitest'
import { MarkdownContent } from '../components/MarkdownContent'
import { parseLatex } from '../lib/latex'
import { parseMarkdown, sanitizeMarkdownHref } from '../lib/markdown'
import { installMiniDom, renderComponent } from './helpers/miniDom'
import { ROOT } from './helpers/aiAssistantTestSupport'

describe('AI Markdown rendering', () => {
  const NL = String.fromCharCode(10)

  it('parses headings, nested lists, emphasis, inline code, fenced code, and tables', () => {
    const source = [
      '## 1. 题眼与考点',
      '',
      '- **真正考的是**：燃烧三要素',
      '  直接减少或消除这一要素。',
      '  - A 看着“极端”',
      '  - C 是常识',
      '- **关键限制词**：不包括',
      '',
      '1. 第一项',
      '2. 第二项',
      '',
      '```json',
      '{"a":1}',
      '```',
      '',
      '| 项目 | 数值 |',
      '| --- | --- |',
      '| **防火分区** | `3h` |',
    ].join(NL)

    const blocks = parseMarkdown(source)
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2 })
    const list = blocks[1]
    expect(list.type).toBe('list')
    if (list.type !== 'list') throw new Error('expected unordered list')
    expect(list.ordered).toBe(false)
    expect(list.items).toHaveLength(2)
    expect(list.items[0].children[0]).toMatchObject({ type: 'paragraph' })
    expect(list.items[0].children[1]).toMatchObject({ type: 'list', ordered: false })
    const firstParagraph = list.items[0].children[0]
    if (firstParagraph.type !== 'paragraph') throw new Error('expected item paragraph')
    expect(firstParagraph.children.some((node) => node.type === 'break')).toBe(true)
    const ordered = blocks[2]
    expect(ordered).toMatchObject({ type: 'list', ordered: true, start: 1 })
    if (ordered.type !== 'list') throw new Error('expected ordered list')
    expect(ordered.items).toHaveLength(2)
    expect(blocks[3]).toMatchObject({ type: 'code', lang: 'json', text: '{"a":1}' })
    const table = blocks[4]
    expect(table).toMatchObject({ type: 'table' })
    if (table.type !== 'table') throw new Error('expected table')
    expect(table.headers).toHaveLength(2)
    expect(table.rows).toHaveLength(1)
  })

  it('renders inline emphasis, code spans, safe links, and keeps unsafe links as text', () => {
    const blocks = parseMarkdown(
      '**加粗** 与 *斜体*、`code`、[安全](https://example.com/a?b=1) 和 [危险](javascript:alert(1))',
    )
    const paragraph = blocks[0]
    expect(paragraph.type).toBe('paragraph')
    if (paragraph.type !== 'paragraph') throw new Error('expected paragraph')
    expect(paragraph.children.some((node) => node.type === 'strong')).toBe(true)
    expect(paragraph.children.some((node) => node.type === 'emphasis')).toBe(true)
    expect(paragraph.children.some((node) => node.type === 'code')).toBe(true)
    const links = paragraph.children.filter((node) => node.type === 'link')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ type: 'link', href: 'https://example.com/a?b=1' })
    expect(paragraph.children.some((node) => node.type === 'text' && node.text.includes('[危险]'))).toBe(true)

    expect(sanitizeMarkdownHref('https://example.com/a')).toBe('https://example.com/a')
    expect(sanitizeMarkdownHref('mailto:study@example.com')).toBe('mailto:study@example.com')
    expect(sanitizeMarkdownHref('javascript:alert(1)')).toBeNull()
    expect(sanitizeMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull()
  })

  it('renders MarkdownContent as semantic DOM without interpreting raw HTML', () => {
    const dom = installMiniDom()
    try {
      renderComponent(
        h(MarkdownContent, {
          text: ['## 标题', '', '- **重点**：内容', '', '<img src=x onerror=alert(1)>'].join(NL),
        }),
        dom.container,
      )
      expect(dom.container.querySelector('h2')?.textContent).toBe('标题')
      expect(dom.container.querySelector('strong')?.textContent).toBe('重点')
      expect(dom.container.querySelector('li')).not.toBeNull()
      expect(dom.container.querySelector('img')).toBeNull()
      expect(dom.container.textContent).toContain('<img src=x onerror=alert(1)>')
    } finally {
      dom.teardown()
    }
  })

  it('keeps the AI modal wired to safe Markdown rendering with typography styles', () => {
    const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')
    const modal = read('src/components/practice/AiAssistantModal.tsx')
    const conversation = read('src/components/practice/AiAssistantConversation.tsx')
    expect(modal).toContain('AiAssistantConversation')
    expect(conversation).toContain('MarkdownContent')
    expect(conversation).toContain('className="aiAssistantResultText"')
    expect(modal).not.toContain('dangerouslySetInnerHTML')
    const css = read('src/styles/practice-ai.css')
    expect(css).toContain('.aiAssistantResultText h2')
    expect(css).toContain('.aiAssistantResultText ul')
    expect(css).toContain('.aiAssistantUserMessage')
    const userMessageRule = css.match(/\.aiAssistantUserMessage\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(userMessageRule).toContain('background: var(--brand-solid)')
    expect(userMessageRule).toContain('color: var(--brand-ink)')
    expect(userMessageRule).toContain('font-weight: 600')
    expect(userMessageRule).not.toMatch(/background:\s*var\(--brand\)/)
    expect(css).toContain('.aiAssistantChatInput')
    expect(css).toContain('.aiAssistantComposer')
    expect(css).toContain('.aiAssistantResultHead .aiAssistantSearchBadge')
    expect(css).toContain('.aiAssistantSources')
    expect(css).toContain('.aiAssistantSourcesList a')
    expect(css).toContain('white-space: normal')
  })

  it('prevents nested links, rejects credentialed URLs, parses trailing hashes linearly, and supports headingOffset (H3)', () => {
    expect(sanitizeMarkdownHref('https://user:pass@example.com/path')).toBeNull()
    const nested = parseMarkdown('[外层 [内层](https://example.com/inner)](https://example.com/outer)')
    const nestedPara = nested[0]
    expect(nestedPara?.type).toBe('paragraph')
    if (nestedPara?.type === 'paragraph') {
      const hasNestedLink = nestedPara.children.some(
        (node) => node.type === 'link' && node.children.some((child) => child.type === 'link'),
      )
      expect(hasNestedLink).toBe(false)
    }

    const hashes = parseMarkdown(`## 标题 ${'#'.repeat(5000)}`)
    expect(hashes[0]).toMatchObject({ type: 'heading', level: 2 })

    const brackets = parseMarkdown(`${'['.repeat(500)}plain`)
    expect(brackets[0]?.type).toBe('paragraph')

    const dom = installMiniDom()
    try {
      renderComponent(h(MarkdownContent, { text: '# 章节标题', headingOffset: 2 }), dom.container)
      expect(dom.container.querySelector('h3')?.textContent).toBe('章节标题')
      expect(dom.container.querySelector('h1')).toBeNull()
    } finally {
      dom.teardown()
    }
  })

  it('converts common LaTeX fragments into readable Unicode math runs', () => {
    const flatten = (runs: ReturnType<typeof parseLatex>): string =>
      runs
        .map((run) =>
          run.type === 'text'
            ? run.text
            : run.type === 'sub'
              ? `_{${flatten(run.children)}}`
              : `^{${flatten(run.children)}}`,
        )
        .join('')
    expect(flatten(parseLatex('R_{串}=R_A \\times R_B', { raw: true }))).toBe('R_{串}=R_{A} × R_{B}')
    expect(flatten(parseLatex('\\frac{R_A R_B}{R_A R_B + R_C R_D}'))).toBe('(R_{A} R_{B})/(R_{A} R_{B} + R_{C} R_{D})')
    expect(flatten(parseLatex('\\sqrt{x^2 + y^2} \\le \\frac{a}{b}'))).toBe('√(x^{2} + y^{2}) ≤ a/b')
    expect(flatten(parseLatex('90^\\circ \\pm 5^{\\circ} \\alpha'))).toBe('90° ± 5° α')
    expect(flatten(parseLatex('\\frac{1}{2}mv^2'))).toBe('(1/2)mv^{2}')
    expect(flatten(parseLatex('\\frac{1}{2mv^2}'))).toBe('1/2mv^{2}')
    expect(flatten(parseLatex('1\\frac{1}{2}'))).toBe('1(1/2)')
    expect(flatten(parseLatex('\\frac{1}{2}\\pi r^2'))).toBe('(1/2)π r^{2}')
    expect(flatten(parseLatex('\\frac{1}{2} \\times mv^2'))).toBe('1/2 × mv^{2}')
    expect(flatten(parseLatex('\\sqrt{2x}'))).toBe('√(2x)')
    expect(flatten(parseLatex('\\sqrt{x^2}'))).toBe('√(x^{2})')
    expect(flatten(parseLatex('\\sqrt{x} + \\sqrt{100}'))).toBe('√x + √100')
    expect(flatten(parseLatex('P(M)=1-(1-R_1)(1-R_2) \\approx 0.99', { raw: true }))).toBe(
      'P(M)=1-(1-R_{1})(1-R_{2}) ≈ 0.99',
    )
    expect(flatten(parseLatex('file_name and C:\\Users', { raw: true }))).toBe('file_name and C:\\Users')
    expect(flatten(parseLatex('\\text{串联} \\left( x \\right)'))).toBe('串联 ( x )')
  })

  it('parses inline/display dollar and backslash math while keeping currency as text', () => {
    const blocks = parseMarkdown(
      [
        '串联公式 $R_{串}=R_A \\times R_B$ 与 \\(x^2\\)',
        '',
        '$$',
        '\\frac{a}{b} = R',
        '$$',
        '',
        '价格 $100 和 $200 不变。',
        '',
        '直接写作 R_{串}=R_A \\times R_B',
      ].join(NL),
    )
    expect(blocks[0]).toMatchObject({ type: 'paragraph' })
    const first = blocks[0]
    if (first.type !== 'paragraph') throw new Error('expected paragraph')
    expect(first.children.filter((node) => node.type === 'math')).toHaveLength(2)
    expect(blocks[1]).toMatchObject({ type: 'math', text: '\\frac{a}{b} = R' })
    const currency = blocks[2]
    expect(currency).toMatchObject({ type: 'paragraph' })
    if (currency.type !== 'paragraph') throw new Error('expected paragraph')
    expect(currency.children.some((node) => node.type === 'math')).toBe(false)
    expect(currency.children.some((node) => node.type === 'text' && node.text.includes('$100'))).toBe(true)
    const rawMath = blocks[3]
    expect(rawMath).toMatchObject({ type: 'paragraph' })
    if (rawMath.type !== 'paragraph') throw new Error('expected paragraph')
    expect(rawMath.children).toEqual([{ type: 'math', text: '直接写作 R_{串}=R_A \\times R_B', raw: true }])
  })

  it('renders LaTeX formulas as sub/sup DOM instead of raw commands', () => {
    const dom = installMiniDom()
    try {
      renderComponent(
        h(MarkdownContent, {
          text: ['可靠度 (R_{串}=R_A \\times R_B)，且 $\\frac{a}{b}$', '', '$$\\sqrt{x^2}$$'].join(NL),
        }),
        dom.container,
      )
      expect(dom.container.querySelector('sub')?.textContent).toBe('串')
      expect(dom.container.querySelector('sup')?.textContent).toBe('2')
      expect(dom.container.textContent).toContain('×')
      expect(dom.container.textContent).toContain('√')
      expect(dom.container.querySelector('.aiMarkdownMathDisplay')).not.toBeNull()
      expect(dom.container.textContent).not.toContain('\\times')
      expect(dom.container.textContent).not.toContain('_{')
    } finally {
      dom.teardown()
    }
  })

  it('adds common math symbols, keeps multi-digit scripts consistent, and exposes accessible math labels', () => {
    const flatten = (runs: ReturnType<typeof parseLatex>): string =>
      runs
        .map((run) =>
          run.type === 'text'
            ? run.text
            : run.type === 'sub'
              ? `_{${flatten(run.children)}}`
              : `^{${flatten(run.children)}}`,
        )
        .join('')
    expect(flatten(parseLatex('\\because \\therefore \\leqslant \\geqslant \\triangle \\cong \\odot'))).toBe(
      '∵ ∴ ⩽ ⩾ △ ≅ ⊙',
    )
    expect(flatten(parseLatex('x^12'))).toBe('x^{12}')
    expect(flatten(parseLatex('x_12'))).toBe('x_{12}')
    expect(flatten(parseLatex('x^12', { raw: true }))).toBe('x^{12}')
    expect(flatten(parseLatex('x_12', { raw: true }))).toBe('x_{12}')
    const para = parseMarkdown('$x^12$')
    expect(para[0]?.type).toBe('paragraph')
    if (para[0]?.type === 'paragraph') {
      const math = para[0].children.find((node) => node.type === 'math')
      expect(math).toMatchObject({ type: 'math', text: 'x^12' })
      if (math?.type === 'math') expect(flatten(parseLatex(math.text))).toBe('x^{12}')
    }

    const dom = installMiniDom()
    try {
      renderComponent(h(MarkdownContent, { text: ['行内 $x^2$ 公式', '', '$$', 'a+b', '$$'].join(NL) }), dom.container)
      const mathNodes = dom.container.querySelectorAll('[role="math"]')
      expect(mathNodes).toHaveLength(2)
      expect(mathNodes[0].getAttribute('aria-label')).toBe('x^2')
      expect(mathNodes[1].getAttribute('aria-label')).toBe('a+b')
      expect(mathNodes[0].querySelector('sup')?.textContent).toBe('2')
    } finally {
      dom.teardown()
    }
  })

  it('guards against currency false positives and pathological LaTeX/Markdown nesting without throwing', () => {
    const currency = parseMarkdown('$100-$200，价格$100和$200元，以及$100.50$与$x_1$、$a+b$')
    const para = currency[0]
    expect(para?.type).toBe('paragraph')
    if (para?.type === 'paragraph') {
      const mathNodes = para.children.filter((node) => node.type === 'math')
      expect(mathNodes.map((node) => node.text)).toEqual(['x_1', 'a+b'])
      const text = para.children
        .filter((node): node is { type: 'text'; text: string } => node.type === 'text')
        .map((node) => node.text)
        .join('')
      expect(text).toContain('$100-$200')
      expect(text).toContain('价格$100和$200元')
      expect(text).toContain('$100.50$')
    }
    const inlineCurrency = parseMarkdown('价格$100和$200元')
    const currencyPara = inlineCurrency[0]
    if (currencyPara?.type === 'paragraph') {
      expect(currencyPara.children.some((node) => node.type === 'math')).toBe(false)
      expect(
        currencyPara.children.every(
          (node) => node.type !== 'text' || !node.text.includes('$100') || !node.text.includes('$200'),
        ) ||
          currencyPara.children.some(
            (node) => node.type === 'text' && node.text.includes('$100') && node.text.includes('$200'),
          ),
      ).toBe(true)
    }

    const deepBraces = `${'{'.repeat(10_000)}x${'}'.repeat(10_000)}`
    expect(() => parseLatex(deepBraces)).not.toThrow()
    const deepFrac = `${'\\frac{1}{'.repeat(3_000)}1${'}'.repeat(3_000)}`
    expect(() => parseLatex(deepFrac)).not.toThrow()
    expect(() => parseLatex(deepFrac, { raw: true })).not.toThrow()

    const dom = installMiniDom()
    try {
      const markdownMath = `$${'\\frac{1}{'.repeat(1_500)}1${'}'.repeat(1_500)}$`
      expect(() => renderComponent(h(MarkdownContent, { text: markdownMath }), dom.container)).not.toThrow()
      expect(dom.container.textContent?.length).toBeGreaterThan(0)
    } finally {
      dom.teardown()
    }
  })

  it('stays linear on repeated unmatched math and malformed link patterns', () => {
    const startedAt = Date.now()
    const dollars = parseMarkdown('$a '.repeat(20_000))
    expect(dollars.length).toBeGreaterThan(0)
    const links = parseMarkdown('[x]((a) '.repeat(20_000))
    expect(links.length).toBeGreaterThan(0)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
  })

  it('handles malformed LaTeX parameters without misleading recovery text', () => {
    const flatten = (runs: ReturnType<typeof parseLatex>): string =>
      runs
        .map((run) =>
          run.type === 'text'
            ? run.text
            : run.type === 'sub'
              ? `_{${flatten(run.children)}}`
              : `^{${flatten(run.children)}}`,
        )
        .join('')
    expect(flatten(parseLatex('x^{} + y_{}'))).toBe('x + y')
    expect(flatten(parseLatex('a x^{ } + b'))).toBe('a x + b')
    expect(flatten(parseLatex('\\sqrt[3]{8}'))).toBe('∛8')
    expect(flatten(parseLatex('\\sqrt[3]{x+1}'))).toBe('∛(x+1)')
    expect(flatten(parseLatex('\\sqrt[3]{x^2}'))).toBe('∛(x^{2})')
    expect(flatten(parseLatex('\\sqrt[2]{x}'))).toBe('√x')
    expect(flatten(parseLatex('\\sqrt[n]{x}'))).toBe('ⁿ√x')
    expect(flatten(parseLatex('\\sqrt[13]{x}'))).toBe('¹³√x')
    expect(flatten(parseLatex('\\sqrt[4]{x}'))).toBe('∜x')
    expect(flatten(parseLatex('\\frac{1} + x'))).toBe('\\frac{1} + x')
    expect(flatten(parseLatex('\\frac{1}'))).toBe('\\frac{1}')
    expect(flatten(parseLatex('\\frac{1} = x'))).toBe('\\frac{1} = x')
    expect(flatten(parseLatex('\\sqrt + 2'))).toBe('\\sqrt + 2')
    expect(flatten(parseLatex('\\sqrt[3] + x'))).toBe('\\sqrt[3] + x')
    expect(flatten(parseLatex('\\sqrt-4'))).toBe('\\sqrt-4')
    expect(flatten(parseLatex('x^ + y'))).toBe('x^ + y')
  })

  it('preserves raw-mode paths, URLs, identifiers and escaped double backslashes while still typesetting math', () => {
    const flatten = (runs: ReturnType<typeof parseLatex>): string =>
      runs
        .map((run) =>
          run.type === 'text'
            ? run.text
            : run.type === 'sub'
              ? `_{${flatten(run.children)}}`
              : `^{${flatten(run.children)}}`,
        )
        .join('')
    expect(flatten(parseLatex('file_1 and a_b', { raw: true }))).toBe('file_1 and a_b')
    expect(flatten(parseLatex('C:\\Users\\pi', { raw: true }))).toBe('C:\\Users\\pi')
    expect(flatten(parseLatex('见 C:\\Users\\pi\\文档', { raw: true }))).toBe('见 C:\\Users\\pi\\文档')
    expect(flatten(parseLatex('\\\\server\\share\\times', { raw: true }))).toBe('\\\\server\\share\\times')
    expect(flatten(parseLatex('\\\\times', { raw: true }))).toBe('\\\\times')
    expect(flatten(parseLatex('https://example.com/a_b?x=\\pi', { raw: true }))).toBe('https://example.com/a_b?x=\\pi')
    expect(flatten(parseLatex('file_1 \\text{ 正常} \\frac{1}{2} x^2', { raw: true }))).toBe('file_1  正常 1/2 x^{2}')
    expect(flatten(parseLatex('R_{串}=R_A \\times R_B', { raw: true }))).toBe('R_{串}=R_{A} × R_{B}')
    expect(flatten(parseLatex('x_1 + y^2', { raw: true }))).toBe('x_{1} + y^{2}')
  })
})
