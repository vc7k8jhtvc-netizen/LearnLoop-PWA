import { useCallback } from 'preact/hooks'
import type { DisplayedOption } from '../../lib/shuffle'
import { collectAiImageSources } from '../../lib/aiPrompts'
import type { AiImageSource } from '../../lib/aiImages'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  CaseMaterial,
  DraftItem,
  KnowledgePoint,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
} from '../../types'
import type { AiAssistantMode } from './AiAssistantModal'
import { flushMistakeAnnotation } from './MistakeAnnotationPanel'
import type { CollectPracticeReviewParams } from './practiceReviewHelper'

interface UsePracticePromptActionsParams {
  pack: SubjectPack
  run: ActiveRun | SettledRun
  activeRun?: ActiveRun
  settledRun?: SettledRun
  kpById: Map<number, KnowledgePoint>
  caseMaterialsById: ReadonlyMap<string, CaseMaterial>
  questions: Question[]
  qById: Map<number, Question>
  stats: Map<number, CanonicalQuestionStat>
  currentQuestion: Question
  currentIndex: number
  isSettled: boolean
  currentDraft?: DraftItem
  currentSettledItem?: SettledItem
  currentSelected: string[]
  currentExcluded: string[]
  currentScore: CollectPracticeReviewParams['currentScore']
  currentFlagged: boolean
  displayedOptions: DisplayedOption[]
  noteDraft: string
  textAnswerDraft: string
  flushNote: () => void
}

export function usePracticePromptActions({
  pack,
  run,
  activeRun,
  settledRun,
  kpById,
  caseMaterialsById,
  questions,
  qById,
  stats,
  currentQuestion,
  currentIndex,
  isSettled,
  currentDraft,
  currentSettledItem,
  currentSelected,
  currentExcluded,
  currentScore,
  currentFlagged,
  displayedOptions,
  noteDraft,
  textAnswerDraft,
  flushNote,
}: UsePracticePromptActionsParams) {
  const buildGradingPrompt = useCallback(async (): Promise<{ prompt: string; expectedQuestionIds: number[] }> => {
    flushNote()
    const flushedAnnotation = flushMistakeAnnotation(`${run.id}:${currentQuestion.id}`)
    const currentSettledItemForReview =
      flushedAnnotation && currentSettledItem
        ? { ...currentSettledItem, mistakeAnnotation: flushedAnnotation }
        : currentSettledItem
    const settledRunForReview =
      flushedAnnotation && settledRun
        ? {
            ...settledRun,
            items: settledRun.items.map((item) =>
              item.questionId === currentQuestion.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
            ),
          }
        : settledRun
    const baseDraft =
      !isSettled && currentQuestion.type === 'short_answer'
        ? currentDraft
          ? { ...currentDraft, textAnswer: textAnswerDraft }
          : {
              selected: currentSelected,
              excluded: currentExcluded,
              note: noteDraft,
              updatedAt: 0,
              textAnswer: textAnswerDraft,
            }
        : currentDraft
    const draftForGrading =
      flushedAnnotation && !isSettled
        ? {
            ...(baseDraft ?? {
              selected: currentSelected,
              excluded: currentExcluded,
              note: noteDraft,
              updatedAt: 0,
            }),
            mistakeAnnotation: flushedAnnotation,
          }
        : baseDraft
    const { buildPracticeSubjectiveGradingPrompt } = await import('./practicePromptBuilders')
    return buildPracticeSubjectiveGradingPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      kpById,
      caseMaterials: pack.caseMaterials,
      runId: run.id,
      review: {
        currentQuestion,
        currentIndex,
        isSettled,
        currentDraft: draftForGrading,
        currentSettledItem: currentSettledItemForReview,
        settledRun: settledRunForReview,
        activeDrafts: activeRun?.drafts,
        questions,
        shuffleOptions: Boolean(run.shuffleOptions),
        displayedOptions,
        currentSelected,
        currentScore,
        currentFlagged,
        noteDraft,
        stats,
        qById,
      },
    })
  }, [
    activeRun?.drafts,
    currentDraft,
    currentExcluded,
    currentFlagged,
    currentIndex,
    currentQuestion,
    currentSelected,
    currentScore,
    currentSettledItem,
    displayedOptions,
    flushNote,
    isSettled,
    kpById,
    noteDraft,
    pack.caseMaterials,
    pack.subject.name,
    qById,
    questions,
    run.id,
    run.shuffleOptions,
    run.title,
    settledRun,
    stats,
    textAnswerDraft,
  ])

  const buildSingleAiPrompt = useCallback(
    async (mode: AiAssistantMode): Promise<string> => {
      flushNote()
      const flushedAnnotation = flushMistakeAnnotation(`${run.id}:${currentQuestion.id}`)
      const currentSettledItemForReview =
        flushedAnnotation && currentSettledItem
          ? { ...currentSettledItem, mistakeAnnotation: flushedAnnotation }
          : currentSettledItem
      const settledRunForReview =
        flushedAnnotation && settledRun
          ? {
              ...settledRun,
              items: settledRun.items.map((item) =>
                item.questionId === currentQuestion.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
              ),
            }
          : settledRun
      const { buildPracticeSingleAiPrompt } = await import('./practicePromptBuilders')
      const baseDraft =
        !isSettled && currentQuestion.type === 'short_answer'
          ? currentDraft
            ? { ...currentDraft, textAnswer: textAnswerDraft }
            : {
                selected: currentSelected,
                excluded: currentExcluded,
                note: noteDraft,
                updatedAt: 0,
                textAnswer: textAnswerDraft,
              }
          : currentDraft
      const draftForPrompt =
        flushedAnnotation && !isSettled
          ? {
              ...(baseDraft ?? {
                selected: currentSelected,
                excluded: currentExcluded,
                note: noteDraft,
                updatedAt: 0,
              }),
              mistakeAnnotation: flushedAnnotation,
            }
          : baseDraft
      const caseMaterial = currentQuestion.caseId ? caseMaterialsById.get(currentQuestion.caseId) : undefined
      return buildPracticeSingleAiPrompt({
        mode,
        subjectName: pack.subject.name,
        runTitle: run.title,
        kpById,
        ...(caseMaterial ? { caseMaterial } : {}),
        review: {
          currentQuestion,
          currentIndex,
          isSettled,
          currentDraft: draftForPrompt,
          currentSettledItem: currentSettledItemForReview,
          settledRun: settledRunForReview,
          activeDrafts: activeRun?.drafts,
          questions,
          shuffleOptions: Boolean(run.shuffleOptions),
          displayedOptions,
          currentSelected,
          currentScore,
          currentFlagged,
          noteDraft,
          stats,
          qById,
        },
      })
    },
    [
      activeRun?.drafts,
      caseMaterialsById,
      currentDraft,
      currentExcluded,
      currentFlagged,
      currentIndex,
      currentQuestion,
      currentScore,
      currentSelected,
      currentSettledItem,
      displayedOptions,
      flushNote,
      isSettled,
      kpById,
      noteDraft,
      pack.subject.name,
      qById,
      questions,
      run.id,
      run.shuffleOptions,
      run.title,
      settledRun,
      stats,
      textAnswerDraft,
    ],
  )

  const getSingleAiPromptImageSources = useCallback((): AiImageSource[] => {
    const caseMaterial = currentQuestion.caseId ? caseMaterialsById.get(currentQuestion.caseId) : undefined
    return collectAiImageSources(currentQuestion, caseMaterial)
  }, [caseMaterialsById, currentQuestion])

  return { buildGradingPrompt, buildSingleAiPrompt, getSingleAiPromptImageSources }
}
