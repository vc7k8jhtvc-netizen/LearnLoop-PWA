import { describe, expect, it } from 'vitest'
import { MAX_BACKUP_IMPORT_BYTES, assertBackupFileSize } from '../lib/backupFile'

describe('backup file guard', () => {
  it('accepts files up to the 32 MiB import limit', () => {
    expect(() => assertBackupFileSize(0)).not.toThrow()
    expect(() => assertBackupFileSize(MAX_BACKUP_IMPORT_BYTES)).not.toThrow()
  })

  it('rejects oversized or invalid file sizes before JSON parsing', () => {
    expect(() => assertBackupFileSize(MAX_BACKUP_IMPORT_BYTES + 1)).toThrow(/上限 32 MiB/)
    expect(() => assertBackupFileSize(Number.NaN)).toThrow(/文件大小/)
    expect(() => assertBackupFileSize(-1)).toThrow(/文件大小/)
  })
})
