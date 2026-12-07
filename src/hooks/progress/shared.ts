import type { MutableRef } from 'preact/hooks'
import { hasSubjectiveProgressData } from '../../lib/progressSanitize'
import {
  type StartRunOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  normalizeSubtitleQuestionCount,
} from '../../lib/runBuilder'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  RubricHitState,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../../types'

export interface OptionTap {
  previousSelected: string[]
  wasExcluded: boolean
  resultingDraft: Pick<DraftItem, 'selected' | 'excluded' | 'updatedAt'>
}

export interface SubjectiveGradeUpdate {
  rubricScores: Record<string, RubricHitState>
  manualScoreOverride?: number
  gradingStatus: 'self' | 'ai_assisted'
  aiComment?: string
}

export { type StartRunOptions, buildSettledRunFromActive, filterEligibleQuestionIds, normalizeSubtitleQuestionCount }

export interface UseProgressActionsOptions {
  currentSubjectCode: string
  packsRef: MutableRef<Record<string, SubjectPack>>
  progressRef: MutableRef<SyncableProgress>
  settingsRef: MutableRef<LocalSettings>
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

export function generateRunId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `run_${Date.now().toString(36)}_${rand}`
}

export function getOwnRecord<T>(rec: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!rec) return undefined
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
}

export function resolveSchemaVersion(
  prevVersion: 1 | 2,
  activeRuns: Record<string, ActiveRun>,
  settledRuns: Record<string, SettledRun>,
): 1 | 2 {
  if (prevVersion === 2) return 2
  return hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1
}
