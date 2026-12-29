import { describe, expect, it } from 'vitest'
import { parseMarkdown, splitMarkdownTableRow } from '../lib/markdown'
import { countMaskableTableCellsInMarkdown, parseExplanationBlocks } from '../lib/tableMask'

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
})
