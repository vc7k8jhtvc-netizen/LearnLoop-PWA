import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitHighlightSegments } from '../lib/search'
import {
  parseExplanationBlocks,
  resolveStructuredTable,
  splitMaskableTableCell,
  type ResolvedStructuredTableRow,
} from '../lib/tableMask'
import type { LectureTableData } from '../types'
import { ImageLightbox } from './ImageLightbox'

function isSafeRelativeDataImagePath(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return false
  return /^(?:\.\/)?data\/images\/[A-Za-z0-9_./-]+\.(?:webp|png|jpe?g|gif|svg|avif)$/i.test(trimmed)
}

export { parseExplanationBlocks }
const FIRST_COLUMN_CELL_CLASS = 'explanationTableFirstColumn'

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

  function renderStructuredRow(row: ResolvedStructuredTableRow) {
    return (
      <tr key={row.rowIndex}>
        {row.cells.map((cell) => {
          const Tag = cell.isHeaderCell ? 'th' : 'td'
          const firstColumn = cell.gridCol === 0 && cell.colSpan === 1
          const rowSpan = cell.rowSpan > 1 ? cell.rowSpan : undefined
          const colSpan = cell.colSpan > 1 ? cell.colSpan : undefined
          let scope: string | undefined
          if (cell.isHeaderCell) {
            scope = row.isHeaderRow ? (colSpan ? 'colgroup' : 'col') : rowSpan ? 'rowgroup' : 'row'
          }
          return (
            <Tag
              key={cell.cellIndex}
              className={firstColumn ? FIRST_COLUMN_CELL_CLASS : undefined}
              scope={scope}
              rowSpan={rowSpan}
              colSpan={colSpan}
            >
              {cell.isHeaderCell
                ? renderHighlightedContent(cell.cell.text, highlightTokens)
                : renderTableCell(cell.cell.text, `st-${row.rowIndex}-${cell.cellIndex}`, cell.columnHeader)}
            </Tag>
          )
        })}
      </tr>
    )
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
          <table
            className={`explanationTable${resolvedTable.keyValue ? ' explanationTableKeyValue' : ''}`}
            style={{ '--explanation-table-columns': resolvedTable.columnCount }}
          >
            {resolvedTable.caption && (
              <caption className="explanationTableCaption">
                {renderHighlightedContent(resolvedTable.caption, highlightTokens)}
              </caption>
            )}
            {resolvedTable.headRows.length > 0 && <thead>{resolvedTable.headRows.map(renderStructuredRow)}</thead>}
            {resolvedTable.bodyRows.length > 0 && <tbody>{resolvedTable.bodyRows.map(renderStructuredRow)}</tbody>}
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
              <table
                className="explanationTable"
                style={{
                  '--explanation-table-columns': block.rows.reduce(
                    (count, row) => Math.max(count, row.length),
                    block.headers.length,
                  ),
                }}
              >
                <thead>
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx} className={hIdx === 0 ? FIRST_COLUMN_CELL_CLASS : undefined} scope="col">
                        {h ? renderHighlightedContent(h, highlightTokens) : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className={cIdx === 0 ? FIRST_COLUMN_CELL_CLASS : undefined}>
                          {renderTableCell(cell, `${idx}-${rIdx}-${cIdx}`, block.headers[cIdx] ?? '')}
                        </td>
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
          {imagePaths
            .map((src, idx) => ({ src, idx }))
            .filter((item) => isSafeRelativeDataImagePath(item.src))
            .map(({ src, idx }) => {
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
