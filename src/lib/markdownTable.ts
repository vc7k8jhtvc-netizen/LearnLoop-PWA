// Markdown pipe-table row splitting shared by the parser, explanation blocks, and search.

/** Splits a Markdown pipe-table row, honoring `\|` escapes and optional outer pipes. */
export function splitMarkdownTableRow(line: string): string[] {
  let source = line.trim()
  if (source.startsWith('|')) source = source.slice(1)
  if (source.endsWith('|') && !source.endsWith('\\|')) source = source.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '\\' && source[i + 1] === '|') {
      cell += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

export function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  const separator = lines[index + 1]
  if (!header.includes('|') || !separator.includes('|')) return false
  const headers = splitMarkdownTableRow(header)
  const separators = splitMarkdownTableRow(separator)
  return (
    headers.length > 0 &&
    separators.length === headers.length &&
    separators.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
  )
}
