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
