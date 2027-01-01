import type {
  ActiveRun,
  DraftItem,
  QuestionNoteRecord,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { settledRunImmutableKey } from '../merge/crdtRuns'
import { getOwn } from '../progressSanitize'

function clampFutureTimestamp(value: number, now: number): number {
  return value > now ? now : value
}

function stripUnknownFutureTimestamp(value: number | undefined, now: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value
  // Future timestamps from untrusted plaintext must never outrank local edits;
  // keep the payload but drop the future LWW claim.
  return value > now ? 0 : value
}

function sanitizeLegacyDraft(draft: DraftItem, now: number): DraftItem {
  return {
    ...draft,
    selected: [...draft.selected],
    excluded: [...draft.excluded],
    updatedAt: stripUnknownFutureTimestamp(draft.updatedAt, now) ?? draft.updatedAt,
    ...(draft.selectionUpdatedAt !== undefined
      ? { selectionUpdatedAt: stripUnknownFutureTimestamp(draft.selectionUpdatedAt, now) }
      : {}),
    ...(draft.flaggedUpdatedAt !== undefined
      ? { flaggedUpdatedAt: stripUnknownFutureTimestamp(draft.flaggedUpdatedAt, now) }
      : {}),
    ...(draft.noteUpdatedAt !== undefined
      ? { noteUpdatedAt: stripUnknownFutureTimestamp(draft.noteUpdatedAt, now) }
      : {}),
    ...(draft.textAnswerUpdatedAt !== undefined
      ? { textAnswerUpdatedAt: stripUnknownFutureTimestamp(draft.textAnswerUpdatedAt, now) }
      : {}),
    ...(draft.selfGradedAt !== undefined ? { selfGradedAt: stripUnknownFutureTimestamp(draft.selfGradedAt, now) } : {}),
    ...(draft.revealedAt !== undefined ? { revealedAt: stripUnknownFutureTimestamp(draft.revealedAt, now) } : {}),
    ...(draft.mistakeAnnotation
      ? {
          mistakeAnnotation: {
            ...draft.mistakeAnnotation,
            reasons: [...draft.mistakeAnnotation.reasons],
            updatedAt: stripUnknownFutureTimestamp(draft.mistakeAnnotation.updatedAt, now) ?? 0,
          },
        }
      : {}),
  }
}

function sanitizeLegacyActiveRun(run: ActiveRun, now: number): ActiveRun {
  const drafts: Record<number, DraftItem> = {}
  for (const [key, draft] of Object.entries(run.drafts)) {
    const qid = Number(key)
    drafts[qid] = sanitizeLegacyDraft(draft, now)
  }
  const sanitized: ActiveRun = {
    ...run,
    questionIds: [...run.questionIds],
    drafts,
    createdAt: clampFutureTimestamp(run.createdAt, now),
    updatedAt: stripUnknownFutureTimestamp(run.updatedAt, now) ?? run.updatedAt,
    ...(run.modeChangedAt !== undefined ? { modeChangedAt: stripUnknownFutureTimestamp(run.modeChangedAt, now) } : {}),
    ...(run.currentIndexUpdatedAt !== undefined
      ? { currentIndexUpdatedAt: stripUnknownFutureTimestamp(run.currentIndexUpdatedAt, now) }
      : {}),
  }
  // Restoration timestamps are generated locally by archive restore and must never
  // arrive through untrusted legacy plaintext to outrank abandonment/tombstones.
  delete sanitized.backupRestoreAt
  return sanitized
}

function sanitizeLegacySettledItem(item: SettledItem, now: number): SettledItem {
  return {
    ...item,
    selected: [...item.selected],
    correctOptionIds: [...item.correctOptionIds],
    ...(item.acceptedAnswerSets ? { acceptedAnswerSets: item.acceptedAnswerSets.map((set) => [...set]) } : {}),
    ...(item.otherAnswers ? { otherAnswers: [...item.otherAnswers] } : {}),
    ...(item.rubricScores ? { rubricScores: { ...item.rubricScores } } : {}),
    noteUpdatedAt: stripUnknownFutureTimestamp(item.noteUpdatedAt, now) ?? item.noteUpdatedAt,
    ...(item.reviewNoteUpdatedAt !== undefined
      ? { reviewNoteUpdatedAt: stripUnknownFutureTimestamp(item.reviewNoteUpdatedAt, now) }
      : {}),
    ...(item.selfGradedAt !== undefined ? { selfGradedAt: stripUnknownFutureTimestamp(item.selfGradedAt, now) } : {}),
    ...(item.mistakeAnnotation
      ? {
          mistakeAnnotation: {
            ...item.mistakeAnnotation,
            reasons: [...item.mistakeAnnotation.reasons],
            updatedAt: stripUnknownFutureTimestamp(item.mistakeAnnotation.updatedAt, now) ?? 0,
          },
        }
      : {}),
  }
}

function sanitizeLegacySettledRun(run: SettledRun, now: number): SettledRun {
  return {
    ...run,
    questionIds: [...run.questionIds],
    items: run.items.map((item) => sanitizeLegacySettledItem(item, now)),
    startedAt: clampFutureTimestamp(run.startedAt, now),
    settledAt: clampFutureTimestamp(run.settledAt, now),
    updatedAt: stripUnknownFutureTimestamp(run.updatedAt, now) ?? run.updatedAt,
  }
}

/**
 * Sanitizes an explicitly confirmed legacy plaintext sync snapshot before merging.
 * Untrusted plaintext is structurally weaker than the encrypted envelope: strip all
 * deletion/restore tombstones, LWW tombstone forms (empty notes / unstar records),
 * archive-restoration markers and future-dated LWW claims, and clamp future run
 * timestamps so a forged payload cannot erase local notes, favorites, drafts or
 * settled history.
 */
export function sanitizeLegacyPlaintextProgress(base: SyncableProgress, now = Date.now()): SyncableProgress {
  const activeRuns: Record<string, ActiveRun> = {}
  for (const [runId, run] of Object.entries(base.activeRuns)) {
    activeRuns[runId] = sanitizeLegacyActiveRun(run, now)
  }

  const settledRuns: Record<string, SettledRun> = {}
  for (const [runId, run] of Object.entries(base.settledRuns)) {
    settledRuns[runId] = sanitizeLegacySettledRun(run, now)
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  for (const [key, record] of Object.entries(base.questionNotes)) {
    if (record.text.trim().length === 0) continue
    questionNotes[key] = { ...record, updatedAt: stripUnknownFutureTimestamp(record.updatedAt, now) ?? 0 }
  }

  let starredQuestions: Record<string, StarredQuestionRecord> | undefined
  if (base.starredQuestions) {
    starredQuestions = {}
    for (const [key, record] of Object.entries(base.starredQuestions)) {
      if (record.starred !== true) continue
      starredQuestions[key] = { ...record, updatedAt: stripUnknownFutureTimestamp(record.updatedAt, now) ?? 0 }
    }
    if (Object.keys(starredQuestions).length === 0) starredQuestions = undefined
  }

  let starredTables: Record<string, StarredTableRecord> | undefined
  if (base.starredTables) {
    starredTables = {}
    for (const [key, record] of Object.entries(base.starredTables)) {
      if (record.starred !== true) continue
      starredTables[key] = { ...record, updatedAt: stripUnknownFutureTimestamp(record.updatedAt, now) ?? 0 }
    }
    if (Object.keys(starredTables).length === 0) starredTables = undefined
  }

  const promptTemplate = base.promptTemplate
    ? { ...base.promptTemplate, updatedAt: stripUnknownFutureTimestamp(base.promptTemplate.updatedAt, now) ?? 0 }
    : undefined

  return {
    schemaVersion: base.schemaVersion,
    updatedAt: clampFutureTimestamp(base.updatedAt, now),
    activeRuns,
    settledRuns,
    deletedRunIds: {},
    questionNotes,
    ...(starredQuestions ? { starredQuestions } : {}),
    ...(starredTables ? { starredTables } : {}),
    ...(promptTemplate ? { promptTemplate } : {}),
  }
}

function activeRunIdentity(run: ActiveRun): string {
  return JSON.stringify([
    run.subjectCode,
    run.title,
    run.subtitle,
    run.scopeKind,
    run.paperYear ?? '',
    run.isFullPaper ?? null,
    run.shuffleQuestions ?? null,
    run.shuffleOptions ?? null,
    run.timerLimitSec ?? null,
    run.mode,
    run.questionIds,
  ])
}

function allocateFreshRunId(baseId: string, usedIds: Set<string>): string {
  let suffix = 1
  let freshId = `${baseId}-legacy`
  while (usedIds.has(freshId)) {
    suffix += 1
    freshId = `${baseId}-legacy-${suffix}`
  }
  usedIds.add(freshId)
  return freshId
}

/**
 * When legacy plaintext reuses a run ID with a different immutable identity than the
 * local copy (settled content or active draft), move the untrusted remote run to a
 * fresh local-only ID so merge keeps both records instead of letting remote timestamps
 * overwrite this device's settled history or drafts.
 */
export function resolveLegacyPlaintextRunIdConflicts(
  local: SyncableProgress,
  remote: SyncableProgress,
): SyncableProgress {
  const usedIds = new Set<string>([
    ...Object.keys(local.activeRuns),
    ...Object.keys(local.settledRuns),
    ...Object.keys(local.deletedRunIds),
    ...Object.keys(local.restoredRunIds ?? {}),
    ...Object.keys(remote.activeRuns),
    ...Object.keys(remote.settledRuns),
  ])
  let changed = false
  const settledRuns: Record<string, SettledRun> = {}
  for (const [runId, run] of Object.entries(remote.settledRuns)) {
    const localSettled = getOwn(local.settledRuns, runId)
    const localActive = getOwn(local.activeRuns, runId)
    const conflictsWithLocalSettled =
      localSettled !== undefined && settledRunImmutableKey(localSettled) !== settledRunImmutableKey(run)
    if (!localActive && !conflictsWithLocalSettled) {
      settledRuns[runId] = run
      continue
    }
    const freshId = allocateFreshRunId(runId, usedIds)
    settledRuns[freshId] = { ...run, id: freshId }
    changed = true
  }
  const activeRuns: Record<string, ActiveRun> = {}
  for (const [runId, run] of Object.entries(remote.activeRuns)) {
    const localActive = getOwn(local.activeRuns, runId)
    const conflictsWithLocalActive =
      localActive !== undefined && activeRunIdentity(localActive) !== activeRunIdentity(run)
    if (!conflictsWithLocalActive) {
      activeRuns[runId] = run
      continue
    }
    const freshId = allocateFreshRunId(runId, usedIds)
    activeRuns[freshId] = { ...run, id: freshId }
    changed = true
  }
  if (!changed) return remote
  return { ...remote, settledRuns, activeRuns }
}
