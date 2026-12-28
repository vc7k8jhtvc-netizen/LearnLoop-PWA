export {
  type SanitizeReport,
  countDroppedSanitizeEntries,
  createEmptyProgress,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
} from './progressSanitize'
export {
  type ClearProgressOptions,
  type ClearProgressResult,
  type ClearScopeCutoffs,
  abandonActiveRun,
  clearProgressRecords,
  clearProgressRecordsUpTo,
} from './merge/clearRecords'
export { migrateLegacyStarredTables } from './merge/crdtRuns'
export { canonicalProgressFingerprint, cloneProgress, stableJson } from './merge/fingerprint'
export { mergeProgress } from './merge/mergeCore'
export {
  mergeProgressWithTombstoneProtection,
  preserveNewerLocalRunsAgainstTombstones,
} from './merge/tombstoneProtection'
export { type RestoreProgressReport, restoreProgressFromBackup } from './merge/restoreBackup'
