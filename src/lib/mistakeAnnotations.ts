import type { MistakeAnnotation, MistakeReason } from '../types'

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

export function isMistakeReason(value: unknown): value is MistakeReason {
  return typeof value === 'string' && MISTAKE_REASON_LABELS.has(value as MistakeReason)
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
