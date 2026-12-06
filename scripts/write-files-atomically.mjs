import fs from 'node:fs'
import path from 'node:path'

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms)
}

function renameSyncWithRetry(src, dest, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.renameSync(src, dest)
      return
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt === maxAttempts) {
        throw error
      }
      sleepSync(20 * attempt)
    }
  }
}

/** Stage every replacement and its original before changing any target. */
export function writeFilesAtomically(files) {
  const staged = []
  try {
    for (const [target, content] of files) {
      const directory = fs.mkdtempSync(path.join(path.dirname(target), '.learnloop-'))
      const item = {
        target,
        directory,
        backup: path.join(directory, 'original'),
        replacement: path.join(directory, 'replacement'),
        replaced: false,
        keepBackup: false,
      }
      staged.push(item)
      fs.copyFileSync(target, item.backup)
      fs.writeFileSync(item.replacement, content, { mode: fs.statSync(target).mode })
    }

    for (const item of staged) {
      renameSyncWithRetry(item.replacement, item.target)
      item.replaced = true
    }
  } catch (error) {
    const recoveryErrors = []
    for (const item of staged.slice().reverse()) {
      if (!item.replaced) continue
      try {
        renameSyncWithRetry(item.backup, item.target)
      } catch (recoveryError) {
        item.keepBackup = true
        recoveryErrors.push(new Error('Restore from ' + item.backup, { cause: recoveryError }))
      }
    }
    if (recoveryErrors.length)
      throw new AggregateError([error, ...recoveryErrors], 'Replacement failed and backups were retained', {
        cause: error,
      })
    throw error
  } finally {
    for (const item of staged) {
      if (!item.keepBackup) {
        try {
          fs.rmSync(item.directory, { recursive: true, force: true })
        } catch {
          // Never mask original write or rollback errors during temp cleanup
        }
      }
    }
  }
}
