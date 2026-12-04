import fs from 'node:fs'
import path from 'node:path'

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
      fs.renameSync(item.replacement, item.target)
      item.replaced = true
    }
  } catch (error) {
    const recoveryErrors = []
    for (const item of staged.slice().reverse()) {
      if (!item.replaced) continue
      try {
        fs.renameSync(item.backup, item.target)
      } catch (recoveryError) {
        item.keepBackup = true
        recoveryErrors.push(new Error('Restore from ' + item.backup, { cause: recoveryError }))
      }
    }
    if (recoveryErrors.length)
      throw new AggregateError([error, ...recoveryErrors], 'Replacement failed and backups were retained')
    throw error
  } finally {
    for (const item of staged) {
      if (!item.keepBackup) fs.rmSync(item.directory, { recursive: true, force: true })
    }
  }
}
