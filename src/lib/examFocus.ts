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

type SubjectRunLike = { subjectCode?: string } | undefined

/**
 * 从学习记录中找出需要加载题库的隐藏科目（仅限用户已有进行中/已结算记录的情况）。
 * 没有相关记录的新用户不应因打开记录或设置页而下载隐藏消防题库。
 */
export function collectHiddenSubjectCodesWithRecords(progress: {
  activeRuns?: Record<string, SubjectRunLike>
  settledRuns?: Record<string, SubjectRunLike>
}): Set<string> {
  const codes = new Set<string>()
  for (const runs of [progress.activeRuns, progress.settledRuns]) {
    if (!runs) continue
    for (const run of Object.values(runs)) {
      const code = run?.subjectCode
      if (typeof code === 'string' && code && !isSubjectEntryVisible(code)) {
        codes.add(code)
      }
    }
  }
  return codes
}

export type SubjectLoadView = 'home' | 'history' | 'settings' | 'practice'

export interface NeededSubjectCodesOptions {
  subjects: readonly ManifestSubject[]
  view: SubjectLoadView
  focusedSubjectCode: string
  practiceSubjectCode?: string
  hiddenRecordSubjectCodes?: ReadonlySet<string>
}

/**
 * 计算当前视图需要按需加载的科目：练习页只需当前练习科目；记录与设置页加载全部可见科目，
 * 隐藏消防科目仅在 progress 中存在相关记录时才加入，避免无谓下载数 MB 隐藏题库。
 */
export function resolveNeededSubjectCodes({
  subjects,
  view,
  focusedSubjectCode,
  practiceSubjectCode,
  hiddenRecordSubjectCodes,
}: NeededSubjectCodesOptions): string[] {
  const needed = new Set<string>([focusedSubjectCode])
  if (view === 'practice') {
    if (practiceSubjectCode) needed.add(practiceSubjectCode)
  } else if (view === 'history' || view === 'settings') {
    for (const subject of subjects) {
      if (isSubjectEntryVisible(subject.code) || hiddenRecordSubjectCodes?.has(subject.code)) {
        needed.add(subject.code)
      }
    }
  }
  return Array.from(needed)
}
