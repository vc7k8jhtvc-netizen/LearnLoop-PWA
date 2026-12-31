import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { isSafeDataImagePath } from '../lib/dataContract.mjs'
import { parseMarkdownTableAlignmentsFromText, type MarkdownTableAlignment } from '../lib/markdownTable'
import { splitHighlightSegments } from '../lib/search'
import {
  parseExplanationBlocks,
  resolveStructuredTable,
  splitMaskableTableCell,
  type ResolvedStructuredTableRow,
} from '../lib/tableMask'
import type { LectureTableData } from '../types'
import { ImageLightbox } from './ImageLightbox'
import { OfflineSafeImage } from './OfflineSafeImage'

export { parseExplanationBlocks }
const FIRST_COLUMN_CELL_CLASS = 'explanationTableFirstColumn'

function markdownTableColumnCount(block: { headers: string[]; rows: string[][] }): number {
  return block.rows.reduce((count, row) => Math.max(count, row.length), block.headers.length)
}

/** 横向可滚动表格容器：溢出时给出渐隐与滑动提示，避免右侧内容被硬切 */
function TableScrollArea({ label, children }: { label: string; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const updateRef = useRef<() => void>(() => {})
  const [edges, setEdges] = useState({ left: false, right: false })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      const left = el.scrollLeft > 2
      const right = max - el.scrollLeft > 2
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }
    updateRef.current = update
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      ro?.disconnect()
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  useEffect(() => {
    updateRef.current()
  })

  const cls = `explanationTableWrap${edges.left ? ' fadeLeft' : ''}${edges.right ? ' fadeRight' : ''}`
  return (
    <div className="explanationTableShell">
      {edges.right && (
        <span className="explanationTableHint" aria-hidden="true">
          左右滑动查看完整表格
        </span>
      )}
      <div ref={ref} className={cls} role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
    </div>
  )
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
  onImageZoom,
}: {
  text: string
  structuredTable?: LectureTableData
  highlightTokens?: readonly string[]
  imagePaths?: string[]
  imageAltTexts?: string[]
  maskTableNumbers?: boolean
  onImageZoom?: () => void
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
  const tableAlignmentsByBlock = useMemo(() => {
    const alignmentsByBlock = new Map<number, MarkdownTableAlignment[]>()
    if (resolvedTable) return alignmentsByBlock
    const alignments = parseMarkdownTableAlignmentsFromText(text)
    let tableIndex = 0
    blocks.forEach((block, blockIndex) => {
      if (block.kind !== 'table') return
      alignmentsByBlock.set(blockIndex, alignments[tableIndex] ?? [])
      tableIndex += 1
    })
    return alignmentsByBlock
  }, [blocks, resolvedTable, text])
  const hasImages = Boolean(imagePaths && imagePaths.length > 0)

  if (!resolvedTable && blocks.length === 1 && blocks[0].kind === 'text' && !hasImages) {
    return <p className="explanationText">{renderHighlightedContent(blocks[0].text, highlightTokens)}</p>
  }

  function renderTableCell(
    cell: string,
    cellKey: string,
    columnHeader = '',
    location?: { rowNumber: number; columnNumber: number },
  ) {
    if (!maskTableNumbers || !cell) {
      return renderHighlightedContent(cell, highlightTokens)
    }
    const segs = splitMaskableTableCell(cell, columnHeader)
    if (!segs.some((s) => s.masked)) {
      return renderHighlightedContent(cell, highlightTokens)
    }
    const locationLabel = location
      ? `第 ${location.rowNumber} 行第 ${location.columnNumber} 列${
          columnHeader.trim() ? `「${columnHeader.trim()}」` : ''
        }`
      : ''
    return segs.map((seg, sIdx) => {
      if (!seg.masked) {
        return <span key={sIdx}>{renderHighlightedContent(seg.text, highlightTokens)}</span>
      }
      const key = `${cellKey}-${sIdx}`
      const revealed = Boolean(revealedMasks[key])
      const segmentLabel = segs.length > 1 ? `第 ${sIdx + 1} 项` : ''
      const context = [locationLabel, segmentLabel].filter(Boolean).join('，')
      const contextSuffix = context ? `（${context}）` : ''
      return (
        <button
          key={sIdx}
          type="button"
          className={`tableClozeChip${revealed ? ' revealed' : ''}`}
          aria-pressed={revealed}
          aria-label={revealed ? `隐藏规范数值：${seg.text}${contextSuffix}` : `点击揭晓规范数值${contextSuffix}`}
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
                : renderTableCell(cell.cell.text, `st-${row.rowIndex}-${cell.cellIndex}`, cell.columnHeader, {
                    rowNumber: row.rowIndex + 1,
                    columnNumber: cell.gridCol + 1,
                  })}
            </Tag>
          )
        })}
      </tr>
    )
  }

  return (
    <div className="explanationRich">
      {resolvedTable ? (
        <TableScrollArea
          label={(() => {
            if (resolvedTable.caption) return resolvedTable.caption
            const textLabel = text.replace(/\s+/g, ' ').trim().slice(0, 18)
            if (textLabel) return `讲义表格：${textLabel}`
            const sampleRow = resolvedTable.headRows[0] ?? resolvedTable.bodyRows[0]
            const cellSummary = sampleRow?.cells
              .map((cell) => cell.cell.text.replace(/\s+/g, ' ').trim())
              .filter(Boolean)
              .join(' / ')
              .slice(0, 24)
            return `讲义表格：${cellSummary || '未命名'}`
          })()}
        >
          <table
            className={`explanationTable${resolvedTable.keyValue ? ' explanationTableKeyValue' : ''}${
              resolvedTable.columnCount <= 2 ? ' explanationTableNarrow' : ''
            }`}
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
        </TableScrollArea>
      ) : (
        blocks.map((block, idx) =>
          block.kind === 'text' ? (
            <p key={`t-${idx}`} className="explanationText">
              {renderHighlightedContent(block.text, highlightTokens)}
            </p>
          ) : (
            <TableScrollArea key={`tbl-${idx}`} label={`解析表格 ${idx + 1}`}>
              {(() => {
                const alignments = tableAlignmentsByBlock.get(idx) ?? []
                return (
                  <table
                    className={`explanationTable${markdownTableColumnCount(block) <= 2 ? ' explanationTableNarrow' : ''}`}
                    style={{
                      '--explanation-table-columns': markdownTableColumnCount(block),
                    }}
                  >
                    <thead>
                      <tr>
                        {block.headers.map((h, hIdx) => (
                          <th
                            key={hIdx}
                            className={hIdx === 0 ? FIRST_COLUMN_CELL_CLASS : undefined}
                            scope="col"
                            style={alignments[hIdx] ? { textAlign: alignments[hIdx]! } : undefined}
                          >
                            {h ? (
                              renderHighlightedContent(h, highlightTokens)
                            ) : (
                              <span className="srOnly">第 {hIdx + 1} 列</span>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className={cIdx === 0 ? FIRST_COLUMN_CELL_CLASS : undefined}
                              style={alignments[cIdx] ? { textAlign: alignments[cIdx]! } : undefined}
                            >
                              {renderTableCell(cell, `${idx}-${rIdx}-${cIdx}`, block.headers[cIdx] ?? '', {
                                rowNumber: rIdx + 1,
                                columnNumber: cIdx + 1,
                              })}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              })()}
            </TableScrollArea>
          ),
        )
      )}
      {imagePaths && imagePaths.length > 0 && (
        <div className="explanationImages">
          {imagePaths
            .map((src, idx) => ({ src, idx }))
            .filter((item) => isSafeDataImagePath(item.src))
            .map(({ src, idx }) => {
              const altText = imageAltTexts?.[idx]?.trim() || `解析配图 ${idx + 1}`
              return (
                <OfflineSafeImage
                  key={`${src}-${idx}`}
                  src={src}
                  alt={altText}
                  buttonClassName="explanationImageBtn"
                  imgClassName="explanationImage"
                  onZoom={(zoomSrc, zoomAlt, triggerEl) => {
                    onImageZoom?.()
                    setZoom({
                      src: zoomSrc,
                      alt: zoomAlt,
                      triggerEl,
                    })
                  }}
                />
              )
            })}
        </div>
      )}
      {zoom && <ImageLightbox src={zoom.src} alt={zoom.alt} triggerEl={zoom.triggerEl} onClose={() => setZoom(null)} />}
    </div>
  )
})
