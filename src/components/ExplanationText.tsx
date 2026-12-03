import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitHighlightSegments } from '../lib/search'
import { resolveStructuredTable, splitMaskableTableCell } from '../lib/tableMask'
import type { LectureTableData } from '../types'
import { ImageLightbox } from './ImageLightbox'

interface TableBlock {
  kind: 'table'
  headers: string[]
  rows: string[][]
}

interface TextBlock {
  kind: 'text'
  text: string
}

type ExplanationBlock = TableBlock | TextBlock

function parsePipeRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isSeparatorRow(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const cells = parsePipeRow(trimmed)
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

export function parseExplanationBlocks(text: string): ExplanationBlock[] {
  const lines = text.split(/\r?\n/)
  const blocks: ExplanationBlock[] = []
  let textBuf: string[] = []

  const flushText = () => {
    const joined = textBuf.join('\n').trim()
    if (joined) {
      blocks.push({ kind: 'text', text: joined })
    }
    textBuf = []
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const nextLine = lines[i + 1]
    if (line.trim().includes('|') && nextLine !== undefined && isSeparatorRow(nextLine)) {
      flushText()
      const headers = parsePipeRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().includes('|')) {
        const row = parsePipeRow(lines[i])
        while (row.length < headers.length) row.push('')
        rows.push(row.slice(0, Math.max(headers.length, row.length)))
        i += 1
      }
      blocks.push({ kind: 'table', headers, rows })
      continue
    }
    textBuf.push(line)
    i += 1
  }

  flushText()
  return blocks.length > 0 ? blocks : [{ kind: 'text', text }]
}

function renderHighlightedContent(value: string, highlightTokens?: readonly string[]) {
  if (!highlightTokens || highlightTokens.length === 0 || !value) {
    return value
  }
  return splitHighlightSegments(value, highlightTokens).map((seg, idx) =>
    seg.hit ? (
      <mark key={idx} className="searchHitMark">
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  )
}

export const ExplanationText = memo(function ExplanationText({
  text,
  structuredTable,
  highlightTokens,
  imagePaths,
  imageAltTexts,
  maskTableNumbers = false,
}: {
  text: string
  structuredTable?: LectureTableData
  highlightTokens?: readonly string[]
  imagePaths?: string[]
  imageAltTexts?: string[]
  maskTableNumbers?: boolean
}) {
  const [zoom, setZoom] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(null)
  const [revealedMasks, setRevealedMasks] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setZoom(null)
  }, [text, structuredTable, imagePaths])

  useEffect(() => {
    setRevealedMasks({})
  }, [text, structuredTable, maskTableNumbers])

  const resolvedTable = useMemo(
    () => (structuredTable && structuredTable.rows.length > 0 ? resolveStructuredTable(structuredTable) : null),
    [structuredTable],
  )
  const blocks = useMemo(() => (resolvedTable ? [] : parseExplanationBlocks(text)), [resolvedTable, text])
  const hasImages = Boolean(imagePaths && imagePaths.length > 0)

  if (!resolvedTable && blocks.length === 1 && blocks[0].kind === 'text' && !hasImages) {
    return <p className="explanationText">{renderHighlightedContent(blocks[0].text, highlightTokens)}</p>
  }

  function renderTableCell(cell: string, cellKey: string, columnHeader = '') {
    if (!maskTableNumbers || !cell) {
      return renderHighlightedContent(cell, highlightTokens)
    }
    const segs = splitMaskableTableCell(cell, columnHeader)
    if (!segs.some((s) => s.masked)) {
      return renderHighlightedContent(cell, highlightTokens)
    }
    return segs.map((seg, sIdx) => {
      if (!seg.masked) {
        return <span key={sIdx}>{renderHighlightedContent(seg.text, highlightTokens)}</span>
      }
      const key = `${cellKey}-${sIdx}`
      const revealed = Boolean(revealedMasks[key])
      return (
        <button
          key={sIdx}
          type="button"
          className={`tableClozeChip${revealed ? ' revealed' : ''}`}
          aria-pressed={revealed}
          aria-label={revealed ? `隐藏规范数值：${seg.text}` : '点击揭晓规范数值'}
          onClick={() =>
            setRevealedMasks((prev) => ({
              ...prev,
              [key]: !prev[key],
            }))
          }
        >
          {revealed ? renderHighlightedContent(seg.text, highlightTokens) : '···'}
        </button>
      )
    })
  }

  return (
    <div className="explanationRich">
      {resolvedTable ? (
        <div
          className="explanationTableWrap"
          role="region"
          aria-label={resolvedTable.caption || '讲义表格'}
          tabIndex={0}
        >
          <table className={`explanationTable${resolvedTable.keyValue ? ' explanationTableKeyValue' : ''}`}>
            {resolvedTable.caption && (
              <caption className="explanationTableCaption">
                {renderHighlightedContent(resolvedTable.caption, highlightTokens)}
              </caption>
            )}
            {resolvedTable.headRows.length > 0 && (
              <thead>
                {resolvedTable.headRows.map((row) => (
                  <tr key={row.rowIndex}>
                    {row.cells.map((c) => (
                      <th
                        key={c.cellIndex}
                        scope={c.colSpan > 1 ? 'colgroup' : 'col'}
                        rowSpan={c.rowSpan > 1 ? c.rowSpan : undefined}
                        colSpan={c.colSpan > 1 ? c.colSpan : undefined}
                      >
                        {c.cell.text ? renderHighlightedContent(c.cell.text, highlightTokens) : null}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
            )}
            {resolvedTable.bodyRows.length > 0 && (
              <tbody>
                {resolvedTable.bodyRows.map((row) => (
                  <tr key={row.rowIndex}>
                    {row.cells.map((c) =>
                      c.isHeaderCell ? (
                        <th
                          key={c.cellIndex}
                          scope={c.rowSpan > 1 ? 'rowgroup' : 'row'}
                          rowSpan={c.rowSpan > 1 ? c.rowSpan : undefined}
                          colSpan={c.colSpan > 1 ? c.colSpan : undefined}
                        >
                          {c.cell.text ? renderHighlightedContent(c.cell.text, highlightTokens) : null}
                        </th>
                      ) : (
                        <td
                          key={c.cellIndex}
                          rowSpan={c.rowSpan > 1 ? c.rowSpan : undefined}
                          colSpan={c.colSpan > 1 ? c.colSpan : undefined}
                        >
                          {renderTableCell(c.cell.text, `st-${row.rowIndex}-${c.cellIndex}`, c.columnHeader)}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      ) : (
        blocks.map((block, idx) =>
          block.kind === 'text' ? (
            <p key={`t-${idx}`} className="explanationText">
              {renderHighlightedContent(block.text, highlightTokens)}
            </p>
          ) : (
            <div
              key={`tbl-${idx}`}
              className="explanationTableWrap"
              role="region"
              aria-label={`解析表格 ${idx + 1}`}
              tabIndex={0}
            >
              <table className="explanationTable">
                <thead>
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx} scope="col">
                        {h ? renderHighlightedContent(h, highlightTokens) : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx}>{renderTableCell(cell, `${idx}-${rIdx}-${cIdx}`, block.headers[cIdx] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ),
        )
      )}
      {imagePaths && imagePaths.length > 0 && (
        <div className="explanationImages">
          {imagePaths.map((src, idx) => {
            const altText = imageAltTexts?.[idx]?.trim() || `解析配图 ${idx + 1}`
            return (
              <button
                key={idx}
                type="button"
                className="explanationImageBtn"
                aria-label={`放大查看：${altText}`}
                onClick={(e) => {
                  setZoom({
                    src,
                    alt: altText,
                    triggerEl: e.currentTarget,
                  })
                }}
              >
                <img src={src} alt={altText} className="explanationImage" loading="lazy" />
              </button>
            )
          })}
        </div>
      )}
      {zoom && <ImageLightbox src={zoom.src} alt={zoom.alt} triggerEl={zoom.triggerEl} onClose={() => setZoom(null)} />}
    </div>
  )
})
