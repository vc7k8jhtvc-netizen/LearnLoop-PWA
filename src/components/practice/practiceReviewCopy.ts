import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  KnowledgePoint,
  Question,
  QuestionOutcome,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../../types'
import { copyAsyncTextToClipboard } from '../../lib/clipboard'
import { flushMistakeAnnotation } from './MistakeAnnotationPanel'
import type { PracticeReviewScope } from './practiceReviewHelper'
import type { DisplayedOption } from '../../lib/shuffle'

export interface PracticeReviewCopyContext {
  pack: SubjectPack
  run: ActiveRun | SettledRun
  activeRun?: ActiveRun
  settledRun?: SettledRun
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  qById: Map<number, Question>
  kpById: Map<number, KnowledgePoint>
  questions: Question[]
  isSettled: boolean
  currentIndex: number
  currentQuestion?: Question
  currentDraft?: DraftItem
  currentSettledItem?: SettledItem
  displayedOptions: DisplayedOption[]
  currentSelected: string[]
  currentScore: { outcome: QuestionOutcome; earnedScore: number; maxScore: number; label: string } | null
  currentFlagged: boolean
  noteDraft: string
  cancelAutoAdvance: () => void
  flushNote: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Dynamically loads prompt templates and review-entry collection on demand so the initial
 * PracticeView chunk stays lean while preserving iOS Safari clipboard activation.
 */
export async function copyPracticeReviewScope(
  ctx: PracticeReviewCopyContext,
  scope: PracticeReviewScope,
  opts?: { useGradingPreset?: boolean },
): Promise<void> {
  const currentQuestion = ctx.currentQuestion
  if (!currentQuestion) return
  ctx.cancelAutoAdvance()
  ctx.flushNote()

  const flushedAnnotation = flushMistakeAnnotation(`${ctx.run.id}:${currentQuestion.id}`)
  const currentSettledItemForReview =
    flushedAnnotation && ctx.currentSettledItem
      ? { ...ctx.currentSettledItem, mistakeAnnotation: flushedAnnotation }
      : ctx.currentSettledItem
  const settledRunForReview =
    flushedAnnotation && ctx.settledRun
      ? {
          ...ctx.settledRun,
          items: ctx.settledRun.items.map((item) =>
            item.questionId === currentQuestion.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
          ),
        }
      : ctx.settledRun

  const useCaseGrading = Boolean(opts?.useGradingPreset || scope === 'subjective_grading')
  let loadFailed = false
  let noEntries = false
  let entryCount = 0

  const textPromise = Promise.all([import('./practiceReviewHelper'), import('../../lib/prompt')])
    .catch(() => {
      loadFailed = true
      throw new Error('CHUNK_LOAD_FAILED')
    })
    .then(([{ collectPracticeReviewEntries }, { buildReviewPrompt, PROMPT_PRESETS }]) => {
      const { entries, scopeLabel } = collectPracticeReviewEntries({
        scope,
        currentQuestion,
        currentIndex: ctx.currentIndex,
        isSettled: ctx.isSettled,
        currentDraft: ctx.currentDraft,
        currentSettledItem: currentSettledItemForReview,
        settledRun: settledRunForReview,
        activeDrafts: ctx.activeRun?.drafts,
        questions: ctx.questions,
        shuffleOptions: Boolean(ctx.run.shuffleOptions),
        displayedOptions: ctx.displayedOptions,
        currentSelected: ctx.currentSelected,
        currentScore: ctx.currentScore,
        currentFlagged: ctx.currentFlagged,
        noteDraft: ctx.noteDraft,
        stats: ctx.stats,
        qById: ctx.qById,
      })

      if (entries.length === 0) {
        noEntries = true
        throw new Error('NO_ENTRIES')
      }

      entryCount = entries.length
      const template = useCaseGrading
        ? (PROMPT_PRESETS.find((p) => p.id === 'case_grading')?.text ?? ctx.progress.promptTemplate?.text)
        : ctx.progress.promptTemplate?.text

      return buildReviewPrompt({
        subjectName: ctx.pack.subject.name,
        runTitle: ctx.run.title,
        entries,
        kpById: ctx.kpById,
        caseMaterials: ctx.pack.caseMaterials,
        template,
        scopeLabel,
        ...(useCaseGrading ? { gradingRunId: ctx.run.id } : {}),
      })
    })

  const ok = await copyAsyncTextToClipboard(textPromise)
  if (loadFailed) {
    ctx.onNotify('复盘模块加载失败，请联网重试或刷新页面', 'error')
    return
  }
  if (noEntries) {
    ctx.onNotify('没有符合条件的题目可复制', 'info')
    return
  }
  ctx.onNotify(
    ok
      ? useCaseGrading
        ? `已复制 ${entryCount} 道主观题判分 Prompt（含去重案例背景、本轮 runId/作答摘要与 JSON 模板）`
        : `已复制 ${entryCount} 题 AI 复盘内容，直接粘贴给任意 AI 即可`
      : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}

/**
 * Builds the same prompt text that "复制复盘" would put on the clipboard, for direct
 * AI provider calls. Returns null when the scope has no eligible questions.
 */
export async function buildPracticeReviewPromptText(
  ctx: PracticeReviewCopyContext,
  scope: PracticeReviewScope,
  opts?: { useGradingPreset?: boolean },
): Promise<{ prompt: string; entryCount: number } | null> {
  const currentQuestion = ctx.currentQuestion
  if (!currentQuestion) return null
  ctx.flushNote()

  const flushedAnnotation = flushMistakeAnnotation(`${ctx.run.id}:${currentQuestion.id}`)
  const currentSettledItemForReview =
    flushedAnnotation && ctx.currentSettledItem
      ? { ...ctx.currentSettledItem, mistakeAnnotation: flushedAnnotation }
      : ctx.currentSettledItem
  const settledRunForReview =
    flushedAnnotation && ctx.settledRun
      ? {
          ...ctx.settledRun,
          items: ctx.settledRun.items.map((item) =>
            item.questionId === currentQuestion.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
          ),
        }
      : ctx.settledRun

  const useCaseGrading = Boolean(opts?.useGradingPreset || scope === 'subjective_grading')
  const [{ collectPracticeReviewEntries }, { buildReviewPrompt, PROMPT_PRESETS }] = await Promise.all([
    import('./practiceReviewHelper'),
    import('../../lib/prompt'),
  ])

  const { entries, scopeLabel } = collectPracticeReviewEntries({
    scope,
    currentQuestion,
    currentIndex: ctx.currentIndex,
    isSettled: ctx.isSettled,
    currentDraft: ctx.currentDraft,
    currentSettledItem: currentSettledItemForReview,
    settledRun: settledRunForReview,
    activeDrafts: ctx.activeRun?.drafts,
    questions: ctx.questions,
    shuffleOptions: Boolean(ctx.run.shuffleOptions),
    displayedOptions: ctx.displayedOptions,
    currentSelected: ctx.currentSelected,
    currentScore: ctx.currentScore,
    currentFlagged: ctx.currentFlagged,
    noteDraft: ctx.noteDraft,
    stats: ctx.stats,
    qById: ctx.qById,
  })

  if (entries.length === 0) return null

  const template = useCaseGrading
    ? (PROMPT_PRESETS.find((p) => p.id === 'case_grading')?.text ?? ctx.progress.promptTemplate?.text)
    : ctx.progress.promptTemplate?.text

  return {
    prompt: buildReviewPrompt({
      subjectName: ctx.pack.subject.name,
      runTitle: ctx.run.title,
      entries,
      kpById: ctx.kpById,
      caseMaterials: ctx.pack.caseMaterials,
      template,
      scopeLabel,
      ...(useCaseGrading ? { gradingRunId: ctx.run.id } : {}),
    }),
    entryCount: entries.length,
  }
}
