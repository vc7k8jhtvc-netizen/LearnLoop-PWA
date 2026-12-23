import { describe, expect, it } from 'vitest'
import {
  MAX_BACKUP_IMPORT_BYTES,
  assertBackupFileSize,
  prepareBackupDownloads,
  readBackupFiles,
} from '../lib/backupFile'

describe('backup file guard', () => {
  it('accepts files up to the 32 MiB import limit', () => {
    expect(() => assertBackupFileSize(0)).not.toThrow()
    expect(() => assertBackupFileSize(MAX_BACKUP_IMPORT_BYTES)).not.toThrow()
  })

  it('round-trips multi-part backups in any selection order, including a split UTF-8 character', async () => {
    const content = `{"note":"${'x'.repeat(MAX_BACKUP_IMPORT_BYTES - 10)}消防"}`
    const parts = prepareBackupDownloads('learnloop-progress-fixture.json', content)
    expect(parts).toHaveLength(2)
    expect(parts.every((part) => part.blob.size <= MAX_BACKUP_IMPORT_BYTES)).toBe(true)
    const files = parts.map((part) => new File([part.blob], part.name))
    await expect(readBackupFiles([files[1], files[0]])).resolves.toBe(content)
    await expect(readBackupFiles([files[0]])).rejects.toThrow(/所有分卷/)
    await expect(readBackupFiles([files[0], files[0]])).rejects.toThrow(/缺失或重复/)
  })

  it('rejects oversized or invalid file sizes before JSON parsing', () => {
    expect(() => assertBackupFileSize(MAX_BACKUP_IMPORT_BYTES + 1)).toThrow(/上限 32 MiB/)
    expect(() => assertBackupFileSize(Number.NaN)).toThrow(/文件大小/)
    expect(() => assertBackupFileSize(-1)).toThrow(/文件大小/)
  })

  it('applies the 32 MiB per-file cap to single plain JSON imports as well', async () => {
    const oversized = {
      name: 'learnloop-progress-large.json',
      size: MAX_BACKUP_IMPORT_BYTES + 1,
      text: async () => '',
    } as unknown as File
    await expect(readBackupFiles([oversized])).rejects.toThrow(/上限 32 MiB/)
  })
})
