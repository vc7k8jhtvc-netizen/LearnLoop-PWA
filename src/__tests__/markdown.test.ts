import { h } from 'preact'
import { describe, expect, it } from 'vitest'
import { MarkdownContent } from '../components/MarkdownContent'
import { parseMarkdown, splitMarkdownTableRow } from '../lib/markdown'
import { countMaskableTableCellsInMarkdown, parseExplanationBlocks } from '../lib/tableMask'
import { installMiniDom, renderComponent } from './helpers/miniDom'

describe('markdown inline delimiter scanning', () => {
  it('treats backslash-escaped delimiters as literal text when locating a closing delimiter', () => {
    const blocks = parseMarkdown('*a\\*b*')
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      children: [{ type: 'emphasis', children: [{ type: 'text', text: 'a*b' }] }],
    })
  })

  it('does not close emphasis inside an inline code span', () => {
    const blocks = parseMarkdown('*a `x*y` b*')
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'emphasis',
          children: [
            { type: 'text', text: 'a ' },
            { type: 'code', text: 'x*y' },
            { type: 'text', text: ' b' },
          ],
        },
      ],
    })
  })

  it('pairs link brackets that appear around a code span containing bracket characters', () => {
    const blocks = parseMarkdown('[`a]b`](https://example.com)')
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'link',
          href: 'https://example.com/',
          children: [{ type: 'code', text: 'a]b' }],
        },
      ],
    })
  })

  it('keeps math/emphasis scans aware of code spans and formula segments', () => {
    const codeDollar = parseMarkdown('`$not math$`')
    expect(codeDollar[0]).toEqual({
      type: 'paragraph',
      children: [{ type: 'code', text: '$not math$' }],
    })

    const emphasisMath = parseMarkdown('*x $a*b$ y*')
    expect(emphasisMath[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'emphasis',
          children: [
            { type: 'text', text: 'x ' },
            { type: 'math', text: 'a*b' },
            { type: 'text', text: ' y' },
          ],
        },
      ],
    })

    const strongMath = parseMarkdown('**$a**b$**')
    expect(strongMath[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'strong',
          children: [{ type: 'math', text: 'a**b' }],
        },
      ],
    })

    const strikeMath = parseMarkdown('~~$a~~b$~~')
    expect(strikeMath[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'strike',
          children: [{ type: 'math', text: 'a~~b' }],
        },
      ],
    })

    const backslashMath = parseMarkdown('*x \\(a*b\\) y*')
    expect(backslashMath[0]).toEqual({
      type: 'paragraph',
      children: [
        {
          type: 'emphasis',
          children: [
            { type: 'text', text: 'x ' },
            { type: 'math', text: 'a*b' },
            { type: 'text', text: ' y' },
          ],
        },
      ],
    })

    const dollarWithCode = parseMarkdown('$a `$` b$')
    expect(dollarWithCode[0]).toEqual({
      type: 'paragraph',
      children: [{ type: 'math', text: 'a `$` b' }],
    })
  })

  it('stays linear on ~200k unmatched backslash math delimiters', () => {
    const startedAt = Date.now()
    const parens = parseMarkdown('\\(x '.repeat(50_000))
    const brackets = parseMarkdown('\\[x '.repeat(50_000))
    expect(parens.length).toBeGreaterThan(0)
    expect(brackets.length).toBeGreaterThan(0)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
  })
})

describe('shared Markdown table row parsing', () => {
  it('keeps escaped pipes inside a cell', () => {
    expect(splitMarkdownTableRow('| 1\\|2 | 20 |')).toEqual(['1|2', '20'])
  })

  it('rejects tables whose separator column count differs from the header', () => {
    expect(parseExplanationBlocks('| a | b |\n| --- |\n| 1 | 2 |')).toEqual([
      { kind: 'text', text: '| a | b |\n| --- |\n| 1 | 2 |' },
    ])
  })

  it('truncates extra body cells to the header width', () => {
    const blocks = parseExplanationBlocks('| a | b |\n| --- | --- |\n| 1 | 2 | 3 |')
    expect(blocks).toEqual([{ kind: 'table', headers: ['a', 'b'], rows: [['1', '2']] }])
  })

  it('counts maskable cells consistently with the rendered table columns', () => {
    const md = ['| 项目 | 数值 |', '| --- | --- |', '| 1\\|2 | 20 |'].join('\n')
    expect(countMaskableTableCellsInMarkdown(md)).toBe(1)
  })

  it('treats escaped pipes by backslash parity instead of always escaping the next pipe', () => {
    expect(splitMarkdownTableRow('| a \\| b | c |')).toEqual(['a | b', 'c'])
    expect(splitMarkdownTableRow('| a \\\\| b |')).toEqual(['a \\\\', 'b'])
    expect(splitMarkdownTableRow('| a \\\\\\| b |')).toEqual(['a \\\\| b'])
    expect(splitMarkdownTableRow('| a | b \\|')).toEqual(['a', 'b |'])
  })

  it('preserves column alignment and renders text-align styles', () => {
    const blocks = parseMarkdown(
      ['| 左 | 右 | 中 | 默认 |', '| :--- | ---: | :---: | --- |', '| 1 | 2 | 3 | 4 |'].join('\n'),
    )
    const table = blocks[0]
    expect(table).toMatchObject({ type: 'table', alignments: ['left', 'right', 'center', null] })
    const dom = installMiniDom()
    try {
      renderComponent(
        h(MarkdownContent, {
          text: ['| 左 | 右 | 中 |', '| :--- | ---: | :---: |', '| 1 | 2 | 3 |'].join('\n'),
        }),
        dom.container,
      )
      const headers = Array.from(dom.container.querySelectorAll('th')) as unknown as Array<{
        style: { textAlign: string }
      }>
      const cells = Array.from(dom.container.querySelectorAll('td')) as unknown as Array<{
        style: { textAlign: string }
      }>
      expect(headers.map((el) => el.style.textAlign)).toEqual(['left', 'right', 'center'])
      expect(cells.map((el) => el.style.textAlign)).toEqual(['left', 'right', 'center'])
    } finally {
      dom.teardown()
    }
  })

  it('expands tabs only outside fenced code blocks', () => {
    const source = ['```ts', '\tconst x = 1\t+ 2', '```', '', '段落\t缩进'].join('\n')
    const blocks = parseMarkdown(source)
    expect(blocks[0]).toMatchObject({ type: 'code', lang: 'ts', text: '\tconst x = 1\t+ 2' })
    const paragraph = blocks[1]
    expect(paragraph).toMatchObject({ type: 'paragraph' })
    if (paragraph.type === 'paragraph') {
      expect(paragraph.children).toEqual([{ type: 'text', text: '段落    缩进' }])
    }
  })
})
