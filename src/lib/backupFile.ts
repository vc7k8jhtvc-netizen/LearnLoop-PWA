/** Conservative upper bound matching the largest accepted decrypted sync payload. */
export const MAX_BACKUP_IMPORT_BYTES = 32 * 1024 * 1024

export function assertBackupFileSize(size: number): void {
  if (!Number.isFinite(size) || size < 0) {
    throw new Error('无法读取备份文件大小，请重新选择文件')
  }
  if (size > MAX_BACKUP_IMPORT_BYTES) {
    const maxMiB = Math.round(MAX_BACKUP_IMPORT_BYTES / (1024 * 1024))
    throw new Error(`备份文件过大（上限 ${maxMiB} MiB），请选择有效的 LearnLoop 备份文件`)
  }
}

export const MAX_BACKUP_BUNDLE_BYTES = 128 * 1024 * 1024
export function assertBackupBundleSize(size: number): void {
  if (!Number.isFinite(size) || size < 0) {
    throw new Error('无法读取备份总大小，请重新选择文件')
  }
  if (size > MAX_BACKUP_BUNDLE_BYTES) throw new Error('备份超过 128 MiB，请缩小范围后分批导出。')
}

const BACKUP_PART_PATTERN = /^(learnloop-[a-z0-9-]+)\.part-(\d+)-of-(\d+)\.llpart$/i

export interface BackupDownload {
  name: string
  blob: Blob
}

/** Splits the original UTF-8 bytes so even one unusually large record can round-trip. */
export function prepareBackupDownloads(filename: string, content: string): BackupDownload[] {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  if (blob.size <= MAX_BACKUP_IMPORT_BYTES) return [{ name: filename, blob }]
  assertBackupBundleSize(blob.size)
  const count = Math.ceil(blob.size / MAX_BACKUP_IMPORT_BYTES)
  const base = filename.replace(/\.json$/i, '')
  const id = crypto.getRandomValues(new Uint32Array(2)).join('-')
  return Array.from({ length: count }, (_, i) => ({
    name: `${base}-${id}.part-${i + 1}-of-${count}.llpart`,
    blob: blob.slice(i * MAX_BACKUP_IMPORT_BYTES, (i + 1) * MAX_BACKUP_IMPORT_BYTES),
  }))
}

export async function readBackupFiles(files: readonly File[]): Promise<string> {
  if (files.length === 0) throw new Error('请选择备份文件')
  if (files.length === 1 && !files[0].name.toLowerCase().endsWith('.llpart')) {
    assertBackupFileSize(files[0].size)
    return files[0].text()
  }
  for (const file of files) assertBackupFileSize(file.size)

  const parts = files.map((file) => ({ file, match: BACKUP_PART_PATTERN.exec(file.name) }))
  const first = parts[0].match
  if (
    !first ||
    Number(first[3]) !== parts.length ||
    parts.some(({ match }) => !match || match[1] !== first[1] || match[3] !== first[3])
  ) {
    throw new Error('请选择同一备份的所有分卷，或单独选择一个 JSON 备份')
  }
  parts.sort((a, b) => Number(a.match![2]) - Number(b.match![2]))
  if (parts.some(({ match }, i) => Number(match![2]) !== i + 1)) {
    throw new Error('备份分卷缺失或重复，请重新选择全部分卷')
  }
  const bundle = new Blob(parts.map(({ file }) => file))
  assertBackupBundleSize(bundle.size)
  return bundle.text()
}
