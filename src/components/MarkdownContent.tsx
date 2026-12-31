import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { parseLatex, type LatexRun } from '../lib/latex'
import { parseMarkdown, type MarkdownBlock, type MarkdownInline } from '../lib/markdown'

const HEADING_TAGS = {
  1: 'h1',
  2: 'h2',
  3: 'h3',
  4: 'h4',
  5: 'h5',
  6: 'h6',
} as const

function renderLatexRuns(runs: LatexRun[], keyPrefix: string): ComponentChildren[] {
  return runs.map((run, index) => {
    const key = `${keyPrefix}-${index}`
    if (run.type === 'text') return run.text
    const Tag = run.type
    return <Tag key={key}>{renderLatexRuns(run.children, key)}</Tag>
  })
}

function renderMathText(text: string, raw: boolean, keyPrefix: string): ComponentChildren {
  try {
    return renderLatexRuns(parseLatex(text, { raw }), keyPrefix)
  } catch {
    // Last-resort guard: a pathological formula must never crash the whole page.
    return text
  }
}

function renderInline(nodes: MarkdownInline[], keyPrefix: string): ComponentChildren[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`
    switch (node.type) {
      case 'text':
        return node.text
      case 'break':
        return <br key={key} />
      case 'math':
        return (
          <span key={key} className="aiMarkdownMath" role="math" aria-label={node.text}>
            {renderMathText(node.text, node.raw === true, key)}
          </span>
        )
      case 'code':
        return (
          <code key={key} className="aiMarkdownInlineCode">
            {node.text}
          </code>
        )
      case 'strong':
        return <strong key={key}>{renderInline(node.children, key)}</strong>
      case 'emphasis':
        return <em key={key}>{renderInline(node.children, key)}</em>
      case 'strike':
        return <del key={key}>{renderInline(node.children, key)}</del>
      case 'link':
        return (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
            {renderInline(node.children, key)}
          </a>
        )
    }
  })
}

function renderBlocks(blocks: MarkdownBlock[], keyPrefix: string, headingOffset = 0): ComponentChildren[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`
    switch (block.type) {
      case 'heading': {
        const effectiveLevel = Math.min(6, Math.max(1, block.level + headingOffset)) as 1 | 2 | 3 | 4 | 5 | 6
        const Tag = HEADING_TAGS[effectiveLevel]
        return <Tag key={key}>{renderInline(block.children, key)}</Tag>
      }
      case 'paragraph':
        return <p key={key}>{renderInline(block.children, key)}</p>
      case 'list': {
        const items = block.items.map((item, itemIndex) => (
          <li key={`${key}-item-${itemIndex}`}>
            {renderBlocks(item.children, `${key}-item-${itemIndex}`, headingOffset)}
          </li>
        ))
        if (block.ordered) {
          return (
            <ol key={key} start={block.start === 1 ? undefined : block.start}>
              {items}
            </ol>
          )
        }
        return <ul key={key}>{items}</ul>
      }
      case 'code':
        return (
          <pre key={key} className="aiMarkdownCodeBlock" data-lang={block.lang || undefined}>
            <code>{block.text}</code>
          </pre>
        )
      case 'blockquote':
        return <blockquote key={key}>{renderBlocks(block.children, key, headingOffset)}</blockquote>
      case 'hr':
        return <hr key={key} />
      case 'math':
        return (
          <div key={key} className="aiMarkdownMath aiMarkdownMathDisplay" role="math" aria-label={block.text}>
            {renderMathText(block.text, false, key)}
          </div>
        )
      case 'table': {
        const alignments = block.alignments ?? []
        return (
          <div key={key} className="aiMarkdownTableWrap" role="region" aria-label="AI 回复表格" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {block.headers.map((cell, cellIndex) => {
                    const alignment = alignments[cellIndex]
                    return (
                      <th
                        key={`${key}-h-${cellIndex}`}
                        scope="col"
                        style={alignment ? { textAlign: alignment } : undefined}
                      >
                        {renderInline(cell, `${key}-h-${cellIndex}`)}
                      </th>
                    )
                  })}
                </tr>
              </thead>
              {block.rows.length > 0 && (
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={`${key}-r-${rowIndex}`}>
                      {row.map((cell, cellIndex) => {
                        const alignment = alignments[cellIndex]
                        return (
                          <td
                            key={`${key}-r-${rowIndex}-c-${cellIndex}`}
                            style={alignment ? { textAlign: alignment } : undefined}
                          >
                            {renderInline(cell, `${key}-r-${rowIndex}-c-${cellIndex}`)}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        )
      }
    }
  })
}

/**
 * Safely renders the Markdown subset returned by AI replies as Preact nodes.
 * Raw HTML is never interpreted and links are restricted to http(s)/mailto.
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  className,
  headingOffset = 0,
}: {
  text: string
  className?: string
  headingOffset?: number
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  return (
    <div className={className ? `markdownContent ${className}` : 'markdownContent'}>
      {renderBlocks(blocks, 'md', headingOffset)}
    </div>
  )
})
