import type {
  MistakeAnnotation,
  MistakeReason,
  Question,
  SettledRun,
  SubjectPack,
} from '../types'

export const MISTAKE_REASON_OPTIONS: ReadonlyArray<{ value: MistakeReason; label: string; short: string }> = [
  { value: 'concept_unclear', label: '概念未掌握', short: '概念' },
  { value: 'concept_confused', label: '概念混淆', short: '混淆' },
  { value: 'memory_error', label: '记忆错误', short: '记忆' },
  { value: 'reasoning_error', label: '推理 / 计算失误', short: '推理' },
  { value: 'careless_reading', label: '审题失误', short: '审题' },
  { value: 'source_unverified', label: '题源 / 答案存疑', short: '题源' },
  { value: 'other', label: '其他原因', short: '其他' },
]

const MISTAKE_REASON_LABELS = new Map(
  MISTAKE_REASON_OPTIONS.map((option) => [option.value, option.label]),
)

const MISTAKE_REASON_SHORTS = new Map(
  MISTAKE_REASON_OPTIONS.map((option) => [option.value, option.short]),
)

export function isMistakeReason(value: unknown): value is MistakeReason {
  return typeof value === 'string' && MISTAKE_REASON_LABELS.has(value as MistakeReason)
}

export function getMistakeReasonLabel(reason: MistakeReason): string {
  return MISTAKE_REASON_LABELS.get(reason) ?? reason
}

export function getMistakeReasonShortLabel(reason: MistakeReason): string {
  return MISTAKE_REASON_SHORTS.get(reason) ?? reason
}

export function formatMistakeReasons(reasons: readonly MistakeReason[]): string {
  const selected = new Set(reasons)
  return MISTAKE_REASON_OPTIONS.filter((option) => selected.has(option.value))
    .map((option) => option.label)
    .join('、')
}

export function formatMistakeAnnotation(annotation: MistakeAnnotation): string {
  const reasons = formatMistakeReasons(annotation.reasons)
  const note = annotation.note.trim()
  if (reasons && note) return `${reasons}；${note}`
  return reasons || note
}

export function hasMistakeAnnotationContent(annotation: MistakeAnnotation | undefined): boolean {
  return Boolean(
    annotation &&
      (annotation.reasons.some((reason) => isMistakeReason(reason)) || annotation.note.trim()),
  )
}

/**
 * Derives the latest active MistakeAnnotation per canonicalId for a subject across
 * all settled runs. Respects explicit clears (`reasons: [], note: ''` with a newer
 * `updatedAt`), while ignoring runs where the question was never annotated.
 */
export function buildCanonicalMistakeAnnotations(
  pack: SubjectPack,
  runs: readonly SettledRun[],
): Map<number, MistakeAnnotation> {
  const qById = new Map<number, Question>()
  const qByCanonical = new Map<number, Question>()
  for (const q of pack.questions) {
    qById.set(q.id, q)
    if (!qByCanonical.has(q.canonicalId)) {
      qByCanonical.set(q.canonicalId, q)
    }
  }

  const subjectRuns = runs
    .filter((r) => r.subjectCode === pack.subject.code)
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  interface Candidate {
    annotation: MistakeAnnotation
    at: number
    settledAt: number
    runId: string
  }

  const latestRaw = new Map<number, Candidate>()

  for (const run of subjectRuns) {
    for (const item of run.items) {
      if (!item.mistakeAnnotation) continue
      const resolvedQ = qById.get(item.questionId) ?? qByCanonical.get(item.canonicalId)
      const canonicalId = resolvedQ?.canonicalId ?? item.canonicalId
      const ann = item.mistakeAnnotation
      const at =
        typeof ann.updatedAt === 'number' && Number.isFinite(ann.updatedAt) && ann.updatedAt >= 0
          ? ann.updatedAt
          : run.settledAt
      const prev = latestRaw.get(canonicalId)
      const shouldReplace =
        !prev ||
        at > prev.at ||
        (at === prev.at &&
          (run.settledAt > prev.settledAt ||
            (run.settledAt === prev.settledAt && run.id >= prev.runId)))

      if (shouldReplace) {
        const cleanReasons = Array.from(
          new Set(ann.reasons.filter((r): r is MistakeReason => isMistakeReason(r))),
        )
        latestRaw.set(canonicalId, {
          annotation: {
            reasons: cleanReasons,
            note: ann.note.trim(),
            updatedAt: ann.updatedAt,
          },
          at,
          settledAt: run.settledAt,
          runId: run.id,
        })
      }
    }
  }

  const active = new Map<number, MistakeAnnotation>()
  for (const [canonicalId, winner] of latestRaw.entries()) {
    if (hasMistakeAnnotationContent(winner.annotation)) {
      active.set(canonicalId, winner.annotation)
    }
  }
  return active
}

