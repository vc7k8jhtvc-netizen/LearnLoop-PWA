import type {
  ActiveRun,
  DraftItem,
  MistakeAnnotation,
  QuestionNoteRecord,
  RubricHitState,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { compactAppliedCloudClears, getOwn, hasSubjectiveProgressData, isSafeObjectKey } from '../progressSanitize'

export function compareStrings(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableJson(item))).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareStrings)
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`
}

export function cloneRubricScores(scores?: Record<string, RubricHitState>): Record<string, RubricHitState> | undefined {
  if (!scores) return undefined
  const keys = Object.keys(scores).filter(isSafeObjectKey).sort(compareStrings)
  if (keys.length === 0) return undefined
  const out: Record<string, RubricHitState> = {}
  for (const k of keys) out[k] = scores[k]
  return out
}

export function cloneAppliedCloudClears(...sources: Array<Record<string, true> | undefined>): Record<string, true> {
  const merged: Record<string, true> = {}
  for (const src of sources) {
    if (!src) continue
    for (const key of Object.keys(src)) {
      if (isSafeObjectKey(key) && getOwn(src, key) === true) {
        merged[key] = true
      }
    }
  }
  return compactAppliedCloudClears(merged)
}

export function cloneDraftItem(item: DraftItem): DraftItem {
  const rubricScores = cloneRubricScores(item.rubricScores)
  const copy: DraftItem = {
    ...item,
    selected: [...item.selected],
    excluded: [...item.excluded],
    ...(item.mistakeAnnotation ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) } : {}),
  }
  if (rubricScores) {
    copy.rubricScores = rubricScores
  } else {
    delete copy.rubricScores
  }
  return copy
}

export function cloneActiveRun(run: ActiveRun): ActiveRun {
  const drafts: Record<number, DraftItem> = {}
  for (const key of Object.keys(run.drafts)) {
    const qid = Number(key)
    const item = Object.prototype.hasOwnProperty.call(run.drafts, key) ? run.drafts[qid] : undefined
    if (item) drafts[qid] = cloneDraftItem(item)
  }
  return {
    ...run,
    questionIds: [...run.questionIds],
    drafts,
  }
}

export function cloneMistakeAnnotation(annotation: MistakeAnnotation): MistakeAnnotation {
  return {
    ...annotation,
    reasons: Array.from(new Set(annotation.reasons)).sort(compareStrings),
    note: annotation.note,
  }
}

export function cloneSettledRun(run: SettledRun): SettledRun {
  return {
    ...run,
    questionIds: [...run.questionIds],
    items: run.items.map((item) => {
      const rubricScores = cloneRubricScores(item.rubricScores)
      const { rubricScores: _oldRubric, ...restItem } = item
      return {
        ...restItem,
        ...(item.otherAnswers ? { otherAnswers: [...item.otherAnswers] } : {}),
        selected: [...item.selected],
        correctOptionIds: [...item.correctOptionIds],
        ...(item.acceptedAnswerSets ? { acceptedAnswerSets: item.acceptedAnswerSets.map((s) => [...s]) } : {}),
        ...(rubricScores ? { rubricScores } : {}),
        ...(item.mistakeAnnotation ? { mistakeAnnotation: cloneMistakeAnnotation(item.mistakeAnnotation) } : {}),
      }
    }),
  }
}

export function cloneProgress(progress: SyncableProgress): SyncableProgress {
  const activeRuns: Record<string, ActiveRun> = {}
  for (const key of Object.keys(progress.activeRuns || {})) {
    const run = getOwn(progress.activeRuns, key)
    if (run) activeRuns[key] = cloneActiveRun(run)
  }
  const settledRuns: Record<string, SettledRun> = {}
  for (const key of Object.keys(progress.settledRuns || {})) {
    const run = getOwn(progress.settledRuns, key)
    if (run) settledRuns[key] = cloneSettledRun(run)
  }
  const deletedRunIds: Record<string, number> = {}
  for (const key of Object.keys(progress.deletedRunIds || {})) {
    const ts = getOwn(progress.deletedRunIds, key)
    if (typeof ts === 'number') deletedRunIds[key] = ts
  }
  const restoredRunIds: Record<string, number> = {}
  for (const key of Object.keys(progress.restoredRunIds || {})) {
    const ts = getOwn(progress.restoredRunIds, key)
    if (typeof ts === 'number') restoredRunIds[key] = ts
  }
  const questionNotes: Record<string, QuestionNoteRecord> = {}
  for (const key of Object.keys(progress.questionNotes || {})) {
    const note = getOwn(progress.questionNotes, key)
    if (note) questionNotes[key] = { ...note }
  }
  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  for (const key of Object.keys(progress.starredQuestions || {})) {
    const star = getOwn(progress.starredQuestions, key)
    if (star) starredQuestions[key] = { ...star }
  }
  const hasStarred = Object.keys(starredQuestions).length > 0
  const starredTables: Record<string, StarredTableRecord> = {}
  for (const key of Object.keys(progress.starredTables || {})) {
    const star = getOwn(progress.starredTables, key)
    if (star) starredTables[key] = { ...star }
  }
  const hasStarredTables = Object.keys(starredTables).length > 0
  const schemaVersion: 1 | 2 =
    progress.schemaVersion === 2 || hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1
  return {
    schemaVersion,
    updatedAt: progress.updatedAt,
    activeRuns,
    settledRuns,
    deletedRunIds,
    ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
    ...(() => {
      const cleaned = cloneAppliedCloudClears(progress.appliedCloudClears)
      return Object.keys(cleaned).length > 0 ? { appliedCloudClears: cleaned } : {}
    })(),
    questionNotes,
    ...(hasStarred ? { starredQuestions } : {}),
    ...(hasStarredTables ? { starredTables } : {}),
    ...(progress.promptTemplate ? { promptTemplate: { ...progress.promptTemplate } } : {}),
  }
}

const settledRunJsonCache = new WeakMap<SettledRun, string>()

function stableSettledRunJson(run: SettledRun): string {
  const cached = settledRunJsonCache.get(run)
  if (cached !== undefined) return cached
  const serialized = stableJson(run)
  settledRunJsonCache.set(run, serialized)
  return serialized
}

function stableSettledRunsJson(settledRuns: Record<string, SettledRun>): string {
  const keys = Object.keys(settledRuns)
    .filter((k) => settledRuns[k] !== undefined)
    .sort(compareStrings)
  return `{${keys
    .map((k) => {
      const run = settledRuns[k]
      return `${JSON.stringify(k)}:${run && typeof run === 'object' ? stableSettledRunJson(run) : stableJson(run)}`
    })
    .join(',')}}`
}

export function canonicalProgressFingerprint(progress: SyncableProgress): string {
  const starred = progress.starredQuestions
  const hasStarred = starred && Object.keys(starred).length > 0
  const starredTables = progress.starredTables
  const hasStarredTables = starredTables && Object.keys(starredTables).length > 0
  const payload: Record<string, unknown> = {
    schemaVersion: progress.schemaVersion,
    activeRuns: progress.activeRuns,
    settledRuns: progress.settledRuns,
    deletedRunIds: progress.deletedRunIds,
    ...(progress.restoredRunIds && Object.keys(progress.restoredRunIds).length > 0
      ? { restoredRunIds: progress.restoredRunIds }
      : {}),
    ...(progress.appliedCloudClears && Object.keys(progress.appliedCloudClears).length > 0
      ? { appliedCloudClears: progress.appliedCloudClears }
      : {}),
    questionNotes: progress.questionNotes,
    ...(hasStarred ? { starredQuestions: starred } : {}),
    ...(hasStarredTables ? { starredTables } : {}),
    ...(progress.promptTemplate ? { promptTemplate: progress.promptTemplate } : {}),
  }
  const keys = Object.keys(payload)
    .filter((k) => payload[k] !== undefined)
    .sort(compareStrings)
  return `{${keys
    .map((k) => {
      const value = payload[k]
      if (k === 'settledRuns' && value && typeof value === 'object' && !Array.isArray(value)) {
        return `${JSON.stringify(k)}:${stableSettledRunsJson(value as Record<string, SettledRun>)}`
      }
      return `${JSON.stringify(k)}:${stableJson(value)}`
    })
    .join(',')}}`
}
