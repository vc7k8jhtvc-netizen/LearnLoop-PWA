import {
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
  type StartRunOptions,
} from '../../lib/runEligibility'
import { shuffleQuestionsPreservingCases, shuffleWithSeed } from '../../lib/shuffle'
import type { ActiveRun, LocalSettings, SubjectPack } from '../../types'

export interface ActiveRunBuildNotice {
  message: string
  tone: 'info' | 'error'
  durationMs?: number
}

export interface BuildActiveRunParams {
  options: StartRunOptions
  subjectCode: string
  pack?: SubjectPack
  settings: Pick<LocalSettings, 'shuffleQuestions' | 'shuffleOptions' | 'defaultMode'>
  runId: string
  now: number
}

export interface ActiveRunBuildResult {
  run?: ActiveRun
  notice?: ActiveRunBuildNotice
}

/**
 * Shared pure builder for every started run. It enforces eligibility, subtitle
 * counts, deterministic shuffling, mode selection and mock-exam timer defaults.
 */
export function buildActiveRun({
  options,
  subjectCode,
  pack,
  settings,
  runId,
  now,
}: BuildActiveRunParams): ActiveRunBuildResult {
  let rawQuestionIds = [...options.questionIds]
  let subtitle = options.subtitle
  let notice: ActiveRunBuildNotice | undefined

  if (pack) {
    const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, options.questionIds)
    if (eligibleIds.length === 0) {
      if (isolatedIds.length > 0 && missingIds.length === 0) {
        return { notice: { message: '所选题目均已被隔离，当前无法创建练习', tone: 'info' } }
      }
      if (missingIds.length > 0 && isolatedIds.length === 0) {
        return { notice: { message: '所选题目在当前题库中已缺失，无法创建练习', tone: 'error' } }
      }
      if (isolatedIds.length > 0 || missingIds.length > 0) {
        return { notice: { message: '所选题目均已隔离或缺失，当前没有可练习题目', tone: 'info' } }
      }
      return { notice: { message: '暂无可练习题目', tone: 'info' } }
    }
    const countChanged = eligibleIds.length !== options.questionIds.length
    if (isolatedIds.length > 0 || missingIds.length > 0 || countChanged) {
      rawQuestionIds = eligibleIds
      subtitle = normalizeSubtitleQuestionCount(options.subtitle, eligibleIds.length)
      if (!options.suppressValidationNotice && (isolatedIds.length > 0 || missingIds.length > 0)) {
        notice = {
          message: formatSkippedQuestionsNotice(isolatedIds.length, missingIds.length, eligibleIds.length, '本次实练'),
          tone: 'info',
          durationMs: 4500,
        }
      }
    }
  } else if (rawQuestionIds.length === 0) {
    return { notice: { message: '暂无可练习题目', tone: 'info' } }
  }

  const useShuffleQuestions = options.shuffleQuestions ?? Boolean(settings.shuffleQuestions)
  const useShuffleOptions = options.shuffleOptions ?? Boolean(settings.shuffleOptions)
  const questionIds =
    useShuffleQuestions && rawQuestionIds.length > 1
      ? pack?.caseMaterials && pack.caseMaterials.length > 0
        ? shuffleQuestionsPreservingCases(rawQuestionIds, new Map(pack.questions.map((q) => [q.id, q])), `q:${runId}`)
        : shuffleWithSeed(rawQuestionIds, `q:${runId}`)
      : rawQuestionIds

  const mode = options.mode ?? (options.scopeKind === 'mock' ? 'exam' : settings.defaultMode)
  const timerLimitSec =
    options.timerLimitSec !== undefined
      ? options.timerLimitSec
      : mode === 'exam' && (options.isFullPaper || options.scopeKind === 'mock')
        ? (pack?.examConfig?.durationSec ?? 9000)
        : undefined

  const run: ActiveRun = {
    id: runId,
    subjectCode,
    title: options.title,
    subtitle,
    scopeKind: options.scopeKind,
    ...(options.paperYear ? { paperYear: options.paperYear } : {}),
    ...(options.isFullPaper !== undefined ? { isFullPaper: options.isFullPaper } : {}),
    ...(useShuffleQuestions ? { shuffleQuestions: true } : {}),
    ...(useShuffleOptions ? { shuffleOptions: true } : {}),
    ...(timerLimitSec && timerLimitSec > 0 ? { timerLimitSec } : {}),
    mode,
    questionIds,
    currentIndex: 0,
    currentIndexUpdatedAt: now,
    drafts: {},
    createdAt: now,
    updatedAt: now,
  }

  return { run, ...(notice ? { notice } : {}) }
}
