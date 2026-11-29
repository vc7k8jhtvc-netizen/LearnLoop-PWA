import type {
  ActiveRun,
  DraftItem,
  QuestionNoteRecord,
  SettledItem,
  SettledRun,
  SyncableProgress,
} from '../types'

function compareStrings(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function stableJson(value: unknown): string {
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

function resolveNoteTimestamp(item: DraftItem): number {
  if (typeof item.noteUpdatedAt === 'number' && Number.isFinite(item.noteUpdatedAt)) {
    return item.noteUpdatedAt
  }
  return item.note.trim().length > 0 ? item.updatedAt : 0
}

function mergeDraftItem(a: DraftItem | undefined, b: DraftItem | undefined): DraftItem {
  if (!a) return { ...b!, selected: [...b!.selected], excluded: [...b!.excluded] }
  if (!b) return { ...a, selected: [...a.selected], excluded: [...a.excluded] }

  let primary: DraftItem
  let secondary: DraftItem
  if (b.updatedAt !== a.updatedAt) {
    primary = b.updatedAt > a.updatedAt ? b : a
    secondary = primary === b ? a : b
  } else {
    const cmp = compareStrings(
      stableJson({ selected: b.selected, excluded: b.excluded }),
      stableJson({ selected: a.selected, excluded: a.excluded }),
    )
    primary = cmp >= 0 ? b : a
    secondary = primary === b ? a : b
  }

  const noteTsA = resolveNoteTimestamp(a)
  const noteTsB = resolveNoteTimestamp(b)
  let winningNote: string
  let winningNoteTs: number
  if (noteTsB !== noteTsA) {
    const noteWinner = noteTsB > noteTsA ? b : a
    winningNote = noteWinner.note
    winningNoteTs = Math.max(noteTsA, noteTsB)
  } else {
    winningNote = compareStrings(b.note, a.note) >= 0 ? b.note : a.note
    winningNoteTs = noteTsA
  }

  const revealed = Boolean(primary.revealed || secondary.revealed)
  return {
    selected: [...primary.selected],
    excluded: [...primary.excluded],
    note: winningNote,
    ...(winningNoteTs > 0 || a.noteUpdatedAt !== undefined || b.noteUpdatedAt !== undefined
      ? { noteUpdatedAt: winningNoteTs }
      : {}),
    ...(revealed ? { revealed: true } : {}),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  }
}

function mergeActiveRun(a: ActiveRun, b: ActiveRun): ActiveRun {
  let newer: ActiveRun
  if (b.updatedAt !== a.updatedAt) {
    newer = b.updatedAt > a.updatedAt ? b : a
  } else {
    const metaA = stableJson({
      id: a.id,
      subjectCode: a.subjectCode,
      title: a.title,
      subtitle: a.subtitle,
      scopeKind: a.scopeKind,
      mode: a.mode,
      currentIndex: a.currentIndex,
      questionIds: a.questionIds,
    })
    const metaB = stableJson({
      id: b.id,
      subjectCode: b.subjectCode,
      title: b.title,
      subtitle: b.subtitle,
      scopeKind: b.scopeKind,
      mode: b.mode,
      currentIndex: b.currentIndex,
      questionIds: b.questionIds,
    })
    newer = compareStrings(metaB, metaA) >= 0 ? b : a
  }

  const allDraftKeys = Array.from(
    new Set<number>([
      ...Object.keys(a.drafts).map(Number),
      ...Object.keys(b.drafts).map(Number),
    ]),
  ).sort((x, y) => x - y)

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
  let base: SettledRun
  if (a.settledAt !== b.settledAt) {
    base = a.settledAt < b.settledAt ? a : b
  } else {
    base = compareStrings(stableJson(a), stableJson(b)) <= 0 ? a : b
  }
  const other = base === a ? b : a
  const otherByQid = new Map<number, SettledItem>(other.items.map((it) => [it.questionId, it]))
  const mergedItems: SettledItem[] = base.items.map((item) => {
    const peer = otherByQid.get(item.questionId)
    if (!peer) return { ...item }
    if (peer.noteUpdatedAt > item.noteUpdatedAt) {
      return { ...item, note: peer.note, noteUpdatedAt: peer.noteUpdatedAt }
    }
    if (peer.noteUpdatedAt === item.noteUpdatedAt && compareStrings(peer.note, item.note) > 0) {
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
  if (b.updatedAt !== a.updatedAt) {
    return b.updatedAt > a.updatedAt ? { ...b } : { ...a }
  }
  return compareStrings(b.text, a.text) >= 0 ? { ...b } : { ...a }
}

/**
 * Deterministically merges two SyncableProgress snapshots without losing runs or notes.
 * Commutative & idempotent: merge(A, B) produces the exact same state as merge(B, A),
 * even under identical timestamps with differing contents.
 */
export function mergeProgress(
  local: SyncableProgress,
  remote: SyncableProgress,
): SyncableProgress {
  const deletedKeys = Array.from(
    new Set([
      ...Object.keys(local.deletedRunIds || {}),
      ...Object.keys(remote.deletedRunIds || {}),
    ]),
  ).sort(compareStrings)
  const deletedRunIds: Record<string, number> = {}
  for (const runId of deletedKeys) {
    deletedRunIds[runId] = Math.max(
      local.deletedRunIds?.[runId] ?? 0,
      remote.deletedRunIds?.[runId] ?? 0,
    )
  }

  const settledRuns: Record<string, SettledRun> = {}
  const settledIds = Array.from(
    new Set([
      ...Object.keys(local.settledRuns || {}),
      ...Object.keys(remote.settledRuns || {}),
    ]),
  ).sort(compareStrings)
  for (const runId of settledIds) {
    const a = local.settledRuns?.[runId]
    const b = remote.settledRuns?.[runId]
    const merged = a && b ? mergeSettledRun(a, b) : { ...(a ?? b)! }
    const deletedAt = deletedRunIds[runId] ?? 0
    if (deletedAt > merged.updatedAt) continue
    settledRuns[runId] = merged
  }

  const activeRuns: Record<string, ActiveRun> = {}
  const activeIds = Array.from(
    new Set([
      ...Object.keys(local.activeRuns || {}),
      ...Object.keys(remote.activeRuns || {}),
    ]),
  ).sort(compareStrings)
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
  const noteKeys = Array.from(
    new Set([
      ...Object.keys(local.questionNotes || {}),
      ...Object.keys(remote.questionNotes || {}),
    ]),
  ).sort(compareStrings)
  for (const key of noteKeys) {
    questionNotes[key] = mergeQuestionNote(local.questionNotes?.[key], remote.questionNotes?.[key])
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  const aTpl = local.promptTemplate
  const bTpl = remote.promptTemplate
  if (aTpl && bTpl) {
    if (bTpl.updatedAt !== aTpl.updatedAt) {
      promptTemplate = bTpl.updatedAt > aTpl.updatedAt ? { ...bTpl } : { ...aTpl }
    } else {
      promptTemplate =
        compareStrings(bTpl.text, aTpl.text) >= 0 ? { ...bTpl } : { ...aTpl }
    }
  } else if (aTpl || bTpl) {
    promptTemplate = { ...(aTpl ?? bTpl)! }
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
