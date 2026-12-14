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
import { flushMistakeAnnotation } from './MistakeAnnotationPanel'
import type { PracticeReviewScope } from './practiceReviewHelper'
import type { DisplayedOption } from '../../lib/shuffle'

interface PracticeReviewCopyContext {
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
 * PracticeView chunk stays lean until the user copies an AI review or grading prompt.
 */
export async function copyPracticeReviewScope(
  ctx: PracticeReviewCopyContext,
  scope: PracticeReviewScope,
  opts?: { useGradingPreset?: boolean },
): Promise<void> {
  if (!ctx.currentQuestion) return
  ctx.cancelAutoAdvance()
  ctx.flushNote()

  const flushedAnnotation = flushMistakeAnnotation(`${ctx.run.id}:${ctx.currentQuestion.id}`)
  const currentSettledItemForReview =
    flushedAnnotation && ctx.currentSettledItem
      ? { ...ctx.currentSettledItem, mistakeAnnotation: flushedAnnotation }
      : ctx.currentSettledItem
  const settledRunForReview =
    flushedAnnotation && ctx.settledRun
      ? {
          ...ctx.settledRun,
          items: ctx.settledRun.items.map((item) =>
            item.questionId === ctx.currentQuestion!.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
          ),
        }
      : ctx.settledRun

  let collectPracticeReviewEntries: typeof import('./practiceReviewHelper').collectPracticeReviewEntries
  let buildReviewPrompt: typeof import('../../lib/prompt').buildReviewPrompt
  let copyTextToClipboard: typeof import('../../lib/prompt').copyTextToClipboard
  let PROMPT_PRESETS: typeof import('../../lib/prompt').PROMPT_PRESETS
  try {
    ;[{ collectPracticeReviewEntries }, { buildReviewPrompt, copyTextToClipboard, PROMPT_PRESETS }] = await Promise.all(
      [import('./practiceReviewHelper'), import('../../lib/prompt')],
    )
  } catch {
    ctx.onNotify('复盘模块加载失败，请联网重试或刷新页面', 'error')
    return
  }

  const { entries, scopeLabel } = collectPracticeReviewEntries({
    scope,
    currentQuestion: ctx.currentQuestion,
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
    ctx.onNotify('没有符合条件的题目可复制', 'info')
    return
  }

  const useCaseGrading = Boolean(opts?.useGradingPreset || scope === 'subjective_grading')
  const template = useCaseGrading
    ? (PROMPT_PRESETS.find((p) => p.id === 'case_grading')?.text ?? ctx.progress.promptTemplate?.text)
    : ctx.progress.promptTemplate?.text

  const text = buildReviewPrompt({
    subjectName: ctx.pack.subject.name,
    runTitle: ctx.run.title,
    entries,
    kpById: ctx.kpById,
    caseMaterials: ctx.pack.caseMaterials,
    template,
    scopeLabel,
  })
  const ok = await copyTextToClipboard(text)
  ctx.onNotify(
    ok
      ? useCaseGrading
        ? `已复制 ${entries.length} 道主观题判分 Prompt（含去重案例背景与 JSON 模板）`
        : `已复制 ${entries.length} 题 AI 复盘内容，直接粘贴给任意 AI 即可`
      : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}
