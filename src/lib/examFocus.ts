import type { ManifestSubject } from '../types'

/** 2027 备考周期的首页主学习科目。 */
export const FOCUS_SUBJECT_CODE = 'other_safety'

/** 用户在设置中选择隐藏的科目代码集合；未设置或空表示显示全部科目。 */
export type HiddenSubjectCodes = readonly string[] | ReadonlySet<string>

function containsSubjectCode(codes: HiddenSubjectCodes | undefined, subjectCode: string): boolean {
  if (!codes) return false
  return 'has' in codes ? codes.has(subjectCode) : codes.includes(subjectCode)
}

/** 科目默认全部显示，仅当用户在设置里隐藏该科目时才从学习入口过滤。 */
export function isSubjectEntryVisible(subjectCode: string, hiddenSubjectCodes?: HiddenSubjectCodes): boolean {
  return !containsSubjectCode(hiddenSubjectCodes, subjectCode)
}

export function selectVisibleSubjects(
  subjects: readonly ManifestSubject[],
  hiddenSubjectCodes?: HiddenSubjectCodes,
): ManifestSubject[] {
  const visible = subjects.filter((subject) => isSubjectEntryVisible(subject.code, hiddenSubjectCodes))
  // 至少保留一个科目入口，避免异常隐藏配置导致首页没有可用科目。
  if (visible.length > 0) return visible
  return subjects.length > 0 ? [subjects[0]] : []
}

/**
 * Resolves a visible, preferred subject and falls back to next year's focus subject.
 * Falls back to the first remaining visible subject when the focus subject itself is hidden.
 */
export function resolveFocusSubjectCode(
  subjects: readonly ManifestSubject[],
  preferredCode?: string | null,
  hiddenSubjectCodes?: HiddenSubjectCodes,
): string {
  const visible = selectVisibleSubjects(subjects, hiddenSubjectCodes)
  if (preferredCode && visible.some((subject) => subject.code === preferredCode)) {
    return preferredCode
  }
  if (visible.some((subject) => subject.code === FOCUS_SUBJECT_CODE)) {
    return FOCUS_SUBJECT_CODE
  }
  return visible[0]?.code ?? FOCUS_SUBJECT_CODE
}

type SubjectRunLike = { subjectCode?: string } | undefined

/** Active/settled runs whose subject is hidden in settings (used by HistoryView). */
export function collectRunsForHiddenSubjects<T extends { subjectCode?: string }>(
  runs: Record<string, T> | undefined,
  hiddenSubjectCodes?: HiddenSubjectCodes,
): T[] {
  if (!runs || !hiddenSubjectCodes) return []
  return Object.values(runs).filter(
    (run) =>
      typeof run?.subjectCode === 'string' &&
      run.subjectCode.length > 0 &&
      !isSubjectEntryVisible(run.subjectCode, hiddenSubjectCodes),
  )
}

/**
 * Active runs belonging to subjects outside the visible subject list. HomeView only
 * receives visible subjects, so this finds in-progress drafts hidden by settings.
 */
export function collectRunsOutsideSubjects<T extends { subjectCode?: string }>(
  runs: Record<string, T> | undefined,
  visibleSubjects: readonly { code: string }[] | undefined,
): T[] {
  if (!runs || !visibleSubjects || visibleSubjects.length === 0) return []
  const visible = new Set(visibleSubjects.map((subject) => subject.code))
  return Object.values(runs).filter(
    (run) => typeof run?.subjectCode === 'string' && run.subjectCode.length > 0 && !visible.has(run.subjectCode),
  )
}

/**
 * 从学习记录中找出被用户隐藏、但仍留有进行中/已结算记录的科目，
 * 以便按需加载题库，保持历史记录与断点续练可用。
 */
export function collectHiddenSubjectCodesWithRecords(
  progress: {
    activeRuns?: Record<string, SubjectRunLike>
    settledRuns?: Record<string, SubjectRunLike>
  },
  hiddenSubjectCodes?: HiddenSubjectCodes,
): Set<string> {
  const codes = new Set<string>()
  if (!hiddenSubjectCodes) return codes
  for (const runs of [progress.activeRuns, progress.settledRuns]) {
    if (!runs) continue
    for (const run of Object.values(runs)) {
      const code = run?.subjectCode
      if (typeof code === 'string' && code && !isSubjectEntryVisible(code, hiddenSubjectCodes)) {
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
  hiddenSubjectCodes?: HiddenSubjectCodes
}

/**
 * 计算当前视图需要按需加载的科目：练习页只需当前练习科目；记录与设置页加载可见科目
 * 以及被隐藏但存在历史记录的科目；其余可见科目由首页后台空闲预取。
 */
export function resolveNeededSubjectCodes({
  subjects,
  view,
  focusedSubjectCode,
  practiceSubjectCode,
  hiddenRecordSubjectCodes,
  hiddenSubjectCodes,
}: NeededSubjectCodesOptions): string[] {
  const needed = new Set<string>([focusedSubjectCode])
  if (view === 'practice') {
    if (practiceSubjectCode) needed.add(practiceSubjectCode)
  } else if (view === 'history' || view === 'settings') {
    for (const subject of subjects) {
      if (isSubjectEntryVisible(subject.code, hiddenSubjectCodes) || hiddenRecordSubjectCodes?.has(subject.code)) {
        needed.add(subject.code)
      }
    }
  }
  return Array.from(needed)
}
