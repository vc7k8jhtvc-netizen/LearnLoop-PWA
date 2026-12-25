import type { ManifestSubject } from '../types'

/** 2027 备考周期的首页主学习科目。 */
export const FOCUS_SUBJECT_CODE = 'other_safety'

const HIDDEN_SUBJECT_CODES = new Set(['fire_technical', 'fire_comprehensive', 'fire_case'])

/** 一消三科仅保留题库数据与历史记录，不再出现在学习入口中。 */
export function isSubjectEntryVisible(subjectCode: string): boolean {
  return !HIDDEN_SUBJECT_CODES.has(subjectCode)
}

export function selectVisibleSubjects(subjects: readonly ManifestSubject[]): ManifestSubject[] {
  return subjects.filter((subject) => isSubjectEntryVisible(subject.code))
}

/**
 * Resolves a visible, preferred subject and falls back to next year's focus subject.
 * Hidden fire subjects are never restored as the active learning entry.
 */
export function resolveFocusSubjectCode(subjects: readonly ManifestSubject[], preferredCode?: string | null): string {
  const visible = selectVisibleSubjects(subjects)
  if (preferredCode && visible.some((subject) => subject.code === preferredCode)) {
    return preferredCode
  }
  if (visible.some((subject) => subject.code === FOCUS_SUBJECT_CODE)) {
    return FOCUS_SUBJECT_CODE
  }
  return visible[0]?.code ?? FOCUS_SUBJECT_CODE
}
