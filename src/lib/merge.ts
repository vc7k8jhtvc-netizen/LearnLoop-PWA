import type {
  ActiveRun,
  DraftItem,
  QuestionNoteRecord,
  SettledItem,
  SettledRun,
  SyncableProgress,
} from '../types'

export function createEmptyProgress(): SyncableProgress {
  return {
    schemaVersion: 1,
    updatedAt: 0,
    activeRuns: {},
    settledRuns: {},
    deletedRunIds: {},
    questionNotes: {},
  }
}

function mergeDraftItem(a: DraftItem | undefined, b: DraftItem | undefined): DraftItem {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  const primary = b.updatedAt > a.updatedAt ? b : a
  const secondary = primary === b ? a : b
  // Never wipe a non-empty note if the newer draft was only an empty placeholder
  const note =
    primary.note.trim().length > 0 || primary.updatedAt > secondary.updatedAt
      ? primary.note
      : secondary.note
  return {
    selected: [...primary.selected],
    excluded: [...primary.excluded],
    note,
    revealed: Boolean(primary.revealed || secondary.revealed),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeActiveRun(a: ActiveRun, b: ActiveRun): ActiveRun {
  const newer = b.updatedAt >= a.updatedAt ? b : a
  const allDraftKeys = new Set<number>([
    ...Object.keys(a.drafts).map(Number),
    ...Object.keys(b.drafts).map(Number),
  ])
  const drafts: Record<number, DraftItem> = {}
  for (const qid of allDraftKeys) {
    drafts[qid] = mergeDraftItem(a.drafts[qid], b.drafts[qid])
  }
  return {
    ...newer,
    drafts,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeSettledRun(a: SettledRun, b: SettledRun): SettledRun {
  // Official settled answers & scores are immutable; only post-settlement notes may update.
  const base = a.settledAt <= b.settledAt ? a : b
  const other = base === a ? b : a
  const otherByQid = new Map<number, SettledItem>(other.items.map((it) => [it.questionId, it]))
  const mergedItems: SettledItem[] = base.items.map((item) => {
    const peer = otherByQid.get(item.questionId)
    if (!peer) return { ...item }
    if (peer.noteUpdatedAt > item.noteUpdatedAt) {
      return { ...item, note: peer.note, noteUpdatedAt: peer.noteUpdatedAt }
    }
    return { ...item }
  })
  return {
    ...base,
    items: mergedItems,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeQuestionNote(
  a: QuestionNoteRecord | undefined,
  b: QuestionNoteRecord | undefined,
): QuestionNoteRecord {
  if (!a) return { ...b! }
  if (!b) return { ...a }
  return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
}

/**
 * Deterministically merges two SyncableProgress snapshots without losing runs or notes.
 * Commutative & idempotent: merge(A, B) produces the same semantic state as merge(B, A).
 */
export function mergeProgress(
  local: SyncableProgress,
  remote: SyncableProgress,
): SyncableProgress {
  const deletedRunIds: Record<string, number> = { ...local.deletedRunIds }
  for (const [runId, ts] of Object.entries(remote.deletedRunIds || {})) {
    deletedRunIds[runId] = Math.max(deletedRunIds[runId] ?? 0, ts)
  }

  const settledRuns: Record<string, SettledRun> = {}
  const settledIds = new Set([
    ...Object.keys(local.settledRuns || {}),
    ...Object.keys(remote.settledRuns || {}),
  ])
  for (const runId of settledIds) {
    const a = local.settledRuns?.[runId]
    const b = remote.settledRuns?.[runId]
    const merged = a && b ? mergeSettledRun(a, b) : { ...(a ?? b)! }
    const deletedAt = deletedRunIds[runId] ?? 0
    if (deletedAt > merged.updatedAt) continue
    settledRuns[runId] = merged
  }

  const activeRuns: Record<string, ActiveRun> = {}
  const activeIds = new Set([
    ...Object.keys(local.activeRuns || {}),
    ...Object.keys(remote.activeRuns || {}),
  ])
  for (const runId of activeIds) {
    // Settled always wins over active for the same run ID
    if (settledRuns[runId]) continue
    const a = local.activeRuns?.[runId]
    const b = remote.activeRuns?.[runId]
    const merged = a && b ? mergeActiveRun(a, b) : { ...(a ?? b)! }
    const deletedAt = deletedRunIds[runId] ?? 0
    if (deletedAt >= merged.updatedAt) continue
    activeRuns[runId] = merged
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  const noteKeys = new Set([
    ...Object.keys(local.questionNotes || {}),
    ...Object.keys(remote.questionNotes || {}),
  ])
  for (const key of noteKeys) {
    questionNotes[key] = mergeQuestionNote(local.questionNotes?.[key], remote.questionNotes?.[key])
  }

  let promptTemplate = local.promptTemplate
  if (
    remote.promptTemplate &&
    (!promptTemplate || remote.promptTemplate.updatedAt > promptTemplate.updatedAt)
  ) {
    promptTemplate = { ...remote.promptTemplate }
  }

  return {
    schemaVersion: 1,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
    activeRuns,
    settledRuns,
    deletedRunIds,
    questionNotes,
    ...(promptTemplate ? { promptTemplate } : {}),
  }
}

export function sanitizeImportedProgress(raw: unknown): SyncableProgress {
  if (!raw || typeof raw !== 'object') {
    throw new Error('导入文件格式无效：不是 JSON 对象')
  }
  const obj = raw as Partial<SyncableProgress>
  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的备份版本：${String(obj.schemaVersion ?? '未知')}`)
  }
  return {
    schemaVersion: 1,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
    activeRuns: obj.activeRuns && typeof obj.activeRuns === 'object' ? obj.activeRuns : {},
    settledRuns: obj.settledRuns && typeof obj.settledRuns === 'object' ? obj.settledRuns : {},
    deletedRunIds:
      obj.deletedRunIds && typeof obj.deletedRunIds === 'object' ? obj.deletedRunIds : {},
    questionNotes:
      obj.questionNotes && typeof obj.questionNotes === 'object' ? obj.questionNotes : {},
    ...(obj.promptTemplate && typeof obj.promptTemplate.text === 'string'
      ? {
          promptTemplate: {
            text: obj.promptTemplate.text,
            updatedAt: Number(obj.promptTemplate.updatedAt) || 0,
          },
        }
      : {}),
  }
}
