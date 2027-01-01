import type { RefObject } from 'preact'
import { Suspense, createPortal, lazy, memo } from 'preact/compat'
import type {
  CanonicalQuestionStat,
  GradingStatus,
  KnowledgePoint,
  QuestionOutcome,
  SettledRun,
  SubjectPack,
} from '../../types'
import type { LectureOpenRequest } from '../LectureDrawer'
import type { AiAssistantMode } from './AiAssistantModal'
import { PracticeHeaderBar } from './PracticeHeaderBar'
import { PracticeMobileDockAndDrawer } from './PracticeMobileDockAndDrawer'
import { PracticeNoteEditor } from './PracticeNoteEditor'
import { PracticeSidePane } from './PracticeSidePane'
import { QuestionReadingCard } from './QuestionReadingCard'
import { ResultExplanationPanel } from './ResultExplanationPanel'
import { SettledOverviewCard } from './SettledOverviewCard'
import { SubmitSummaryModal } from './SubmitSummaryModal'
import { usePracticeActionsContext, usePracticeChromeContext, usePracticeSessionContext } from './PracticeContext'

const CaseMaterialPane = lazy(() => import('./CaseMaterialPane').then((m) => ({ default: m.CaseMaterialPane })))

interface PracticeWorkspaceProps {
  pack: SubjectPack
  stats: Map<number, CanonicalQuestionStat>
  settledRun?: SettledRun
  currentScore: {
    outcome: QuestionOutcome
    earnedScore: number
    maxScore: number
    label: string
    gradingStatus?: GradingStatus
  } | null
  linkedKps: KnowledgePoint[]
  autoAdvancePending: boolean
  settledMixedCount: number
  hasAnsweredSubjective?: boolean
  settledOverviewCollapsed: boolean
  onToggleSettledOverview: () => void
  reportTitleRef: RefObject<HTMLHeadingElement>
  readingPaneRef: RefObject<HTMLDivElement>
  isDesktop: boolean
  onOpenAiAssistant: (mode: AiAssistantMode, triggerEl: HTMLElement | null) => void
  onStartKpPractice?: (kp: KnowledgePoint, mode: 'all' | 'unseen' | 'wrong') => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onJumpToFirstPending: () => void
  onRetestWrongFromRun: (run: SettledRun) => void
  setCaseLightboxOpen: (open: boolean) => void
  setCaseDrawerOpen: (open: boolean) => void
  onCaseExpandedChange?: (expanded: boolean) => void
  onQuestionFocusWithinChange?: (inside: boolean) => void
}

/** Persistent reading workbench: case pane, question, explanation, notes and side panels. */
export const PracticeWorkspace = memo(function PracticeWorkspace({
  pack,
  stats,
  settledRun,
  currentScore,
  linkedKps,
  autoAdvancePending,
  settledMixedCount,
  hasAnsweredSubjective = true,
  settledOverviewCollapsed,
  onToggleSettledOverview,
  reportTitleRef,
  readingPaneRef,
  isDesktop,
  onOpenAiAssistant,
  onStartKpPractice,
  onOpenLecture,
  onJumpToFirstPending,
  onRetestWrongFromRun,
  setCaseLightboxOpen,
  setCaseDrawerOpen,
  onCaseExpandedChange,
  onQuestionFocusWithinChange,
}: PracticeWorkspaceProps) {
  const {
    run,
    isSettled,
    isRevealed,
    activeCaseMaterial,
    currentQuestion,
    currentDraft,
    currentSettledItem,
    displayedOptions,
    selected,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    pendingCount,
    pendingMaxScore,
    flaggedCount,
    wrongOrSkipCount,
    hasSubjectiveQuestions,
    otherPendingCount,
  } = usePracticeSessionContext()
  const { sidePaneOpen, isSidePaneOverlay } = usePracticeChromeContext()
  const { onUpdateSubjectiveGrade, onOpenAiImport, onJumpNextPending, onCancelAutoAdvance, onCloseSidePane } =
    usePracticeActionsContext()

  const workspaceClass = [
    'practiceWorkspace',
    isDesktop && activeCaseMaterial ? 'withCasePane' : '',
    isDesktop && sidePaneOpen ? 'withSidePane' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <PracticeHeaderBar />

      <div className={workspaceClass}>
        {isDesktop && activeCaseMaterial && (
          <Suspense fallback={null}>
            <CaseMaterialPane
              material={activeCaseMaterial}
              isDesktop
              onLightboxOpenChange={setCaseLightboxOpen}
              onDrawerOpenChange={setCaseDrawerOpen}
              onExpandedChange={onCaseExpandedChange}
              onCancelAutoAdvance={onCancelAutoAdvance}
            />
          </Suspense>
        )}

        <main
          ref={readingPaneRef}
          className="readingPane"
          onFocusCapture={() => onQuestionFocusWithinChange?.(true)}
          onBlurCapture={(event) => {
            const next = event.relatedTarget as Node | null
            if (next && !event.currentTarget.contains(next)) onQuestionFocusWithinChange?.(false)
          }}
        >
          {settledRun && (
            <SettledOverviewCard
              titleRef={reportTitleRef}
              settledRun={settledRun}
              settledMixedCount={settledMixedCount}
              wrongOrSkipCount={wrongOrSkipCount}
              flaggedCount={flaggedCount}
              pendingCount={pendingCount}
              pendingMaxScore={pendingMaxScore}
              hasSubjectiveQuestions={hasSubjectiveQuestions}
              hasAnsweredSubjective={hasAnsweredSubjective}
              onJumpToFirstPending={pendingCount > 0 ? onJumpToFirstPending : undefined}
              onOpenAiImport={hasSubjectiveQuestions ? onOpenAiImport : undefined}
              onRetestWrongFromRun={onRetestWrongFromRun}
              collapsed={settledOverviewCollapsed}
              onToggleCollapsed={onToggleSettledOverview}
            />
          )}

          {!isDesktop && activeCaseMaterial && (
            <Suspense fallback={null}>
              <CaseMaterialPane
                material={activeCaseMaterial}
                isDesktop={false}
                onLightboxOpenChange={setCaseLightboxOpen}
                onDrawerOpenChange={setCaseDrawerOpen}
                onExpandedChange={onCaseExpandedChange}
                onCancelAutoAdvance={onCancelAutoAdvance}
              />
            </Suspense>
          )}

          <QuestionReadingCard />

          {isRevealed && currentScore && (
            <ResultExplanationPanel
              pack={pack}
              stats={stats}
              currentQuestion={currentQuestion}
              currentDraft={currentDraft}
              currentSettledItem={currentSettledItem}
              isSettled={isSettled}
              shuffleOptions={Boolean(run.shuffleOptions)}
              displayedOptions={displayedOptions}
              effectiveCorrectOptionIds={effectiveCorrectOptionIds}
              effectiveAcceptedAnswerSets={effectiveAcceptedAnswerSets}
              currentSelected={selected}
              currentScore={currentScore}
              linkedKps={linkedKps}
              autoAdvancePending={autoAdvancePending}
              onCancelAutoAdvance={onCancelAutoAdvance}
              onOpenAiAssistant={onOpenAiAssistant}
              onUpdateSubjectiveGrade={onUpdateSubjectiveGrade}
              onOpenAiImport={currentQuestion.type === 'short_answer' ? onOpenAiImport : undefined}
              hasAnsweredSubjective={hasAnsweredSubjective}
              otherPendingCount={otherPendingCount}
              onJumpNextPending={onJumpNextPending}
              onStartKpPractice={onStartKpPractice}
              onOpenLecture={
                onOpenLecture
                  ? (kp, triggerEl) => {
                      onCancelAutoAdvance()
                      const ref = currentQuestion.lectureRef
                      const matchesRef = Boolean(ref && ref.kpId === kp.id)
                      onOpenLecture({
                        subjectCode: pack.subject.code,
                        kpId: kp.id,
                        targetPage: matchesRef ? ref!.page : (kp.pageStart ?? undefined),
                        targetSectionId: matchesRef ? ref!.sectionId : undefined,
                        highlightQuestionId:
                          matchesRef && ref!.matchType === 'verbatim' ? currentQuestion.id : undefined,
                        matchType: matchesRef ? ref!.matchType : undefined,
                        triggerEl,
                      })
                    }
                  : undefined
              }
            />
          )}

          {!isDesktop && (
            <section className="mobileNoteSection" aria-label="思路、笔记与错因复盘">
              <PracticeNoteEditor idSuffix="mobile" />
            </section>
          )}
        </main>

        {isDesktop && sidePaneOpen && !isSidePaneOverlay && <PracticeSidePane />}
      </div>

      {isDesktop &&
        sidePaneOpen &&
        isSidePaneOverlay &&
        createPortal(
          <div className="sidePaneOverlayRoot">
            <div className="sidePaneOverlayBackdrop" aria-hidden="true" onClick={onCloseSidePane} />
            <PracticeSidePane />
          </div>,
          document.body,
        )}

      <PracticeMobileDockAndDrawer />
      <SubmitSummaryModal />
    </>
  )
})
