import type { PracticeMode, Question, RunScopeKind, SubjectPack } from '../types'

export interface StartRunOptions {
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  questionIds: number[]
  subjectCode?: string
  paperYear?: string
  mode?: PracticeMode
  isFullPaper?: boolean
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  timerLimitSec?: number
  suppressValidationNotice?: boolean
}

export function filterEligibleQuestionIds(
  pack: SubjectPack,
  rawIds: readonly number[],
): { eligibleIds: number[]; isolatedIds: number[]; missingIds: number[] } {
  const qById = new Map<number, Question>(pack.questions.map((q) => [q.id, q]))
  const seen = new Set<number>()
  const eligibleIds: number[] = []
  const isolatedIds: number[] = []
  const missingIds: number[] = []

  for (const id of rawIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const q = qById.get(id)
    if (!q) {
      missingIds.push(id)
    } else if (q.isolated) {
      isolatedIds.push(id)
    } else {
      eligibleIds.push(id)
    }
  }
  return { eligibleIds, isolatedIds, missingIds }
}

export function normalizeSubtitleQuestionCount(subtitle: string, actualCount: number): string {
  if (/共\s*\d+\s*题/.test(subtitle)) {
    return subtitle.replace(/共\s*\d+\s*题/, `共 ${actualCount} 题`)
  }
  return subtitle.trim() ? `${subtitle} · 实际 ${actualCount} 题` : `共 ${actualCount} 题`
}

export function formatSkippedQuestionsNotice(
  isolatedCount: number,
  missingCount: number,
  actualCount: number,
  verb: string,
): string {
  const parts: string[] = []
  if (isolatedCount > 0) parts.push(`已过滤 ${isolatedCount} 道已隔离题`)
  if (missingCount > 0) parts.push(`已跳过 ${missingCount} 道当前题库缺失题`)
  return `${parts.join('、')}，${verb} ${actualCount} 题`
}
