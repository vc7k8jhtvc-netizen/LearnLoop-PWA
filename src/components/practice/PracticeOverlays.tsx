import { Suspense, lazy } from 'preact/compat'
import type { AiGradeQuestionScore, AiGradeVersionSnapshot } from '../../lib/aiGradeBinding'
import type { ParsedAiGradeItem } from '../../lib/aiGradeImport'
import type { AiImageSource } from '../../lib/aiImages'
import type { Question } from '../../types'
import type { AiAssistantMode, AiAssistantSessionSnapshot } from './AiAssistantModal'
import type { AiAssistantUiState, AiImportUiState } from './usePracticeUiState'

const AiGradeImportModal = lazy(() => import('./AiGradeImportModal').then((m) => ({ default: m.AiGradeImportModal })))
const AiAssistantModal = lazy(() => import('./AiAssistantModal').then((m) => ({ default: m.AiAssistantModal })))

interface PracticeOverlaysProps {
  runId: string
  subjectName: string
  isSettled: boolean
  questions: Question[]
  allRunQuestions?: Question[]
  answerTextByQid: ReadonlyMap<number, string>
  currentScoreByQid: ReadonlyMap<number, AiGradeQuestionScore>
  currentQuestionId: number
  currentQuestionSourceLabel: string
  currentIndex: number
  hasSubjectiveQuestions: boolean
  aiImportState: AiImportUiState
  aiAssistantMounted: boolean
  aiAssistantState: AiAssistantUiState
  aiSessionKey?: string
  aiInitialSession?: AiAssistantSessionSnapshot
  onAiSessionChange?: (sessionKey: string, snapshot: AiAssistantSessionSnapshot) => void
  onAppendAiReplyToNote?: (text: string) => void
  onCloseAiImport: () => void
  onApplyAiGrades: (
    items: readonly ParsedAiGradeItem[],
    opts: { appendCommentToNote: boolean; gradingVersionSnapshot?: AiGradeVersionSnapshot },
  ) => void
  onBuildGradingPrompt: () => Promise<{ prompt: string; expectedQuestionIds: number[] }>
  buildSingleAiPrompt: (mode: AiAssistantMode) => Promise<string>
  getSingleAiPromptImageSources?: () => AiImageSource[]
  onCloseAiAssistant: () => void
  onOpenSettingsFromModal?: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/** Lazily loaded AI dialogs kept separate from the persistent practice workbench. */
export function PracticeOverlays({
  runId,
  subjectName,
  isSettled,
  questions,
  allRunQuestions,
  answerTextByQid,
  currentScoreByQid,
  currentQuestionId,
  currentQuestionSourceLabel,
  currentIndex,
  hasSubjectiveQuestions,
  aiImportState,
  aiAssistantMounted,
  aiAssistantState,
  aiSessionKey,
  aiInitialSession,
  onAiSessionChange,
  onAppendAiReplyToNote,
  onCloseAiImport,
  onApplyAiGrades,
  onBuildGradingPrompt,
  buildSingleAiPrompt,
  getSingleAiPromptImageSources,
  onCloseAiAssistant,
  onOpenSettingsFromModal,
  onNotify,
}: PracticeOverlaysProps) {
  const resolvedSessionKey = aiSessionKey ?? `${runId}:${currentQuestionId}:${isSettled ? 'settled' : 'active'}`
  return (
    <>
      {hasSubjectiveQuestions && aiImportState.open && (
        <Suspense fallback={null}>
          <AiGradeImportModal
            open
            autoStart={Boolean(aiImportState.autoStart)}
            runId={runId}
            subjectName={subjectName}
            questions={questions}
            allRunQuestions={allRunQuestions}
            answerTextByQid={answerTextByQid}
            currentScoreByQid={currentScoreByQid}
            triggerEl={aiImportState.triggerEl}
            onClose={onCloseAiImport}
            onApply={onApplyAiGrades}
            onBuildGradingPrompt={onBuildGradingPrompt}
            onOpenSettings={onOpenSettingsFromModal}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {aiAssistantMounted && (
        <Suspense fallback={null}>
          <AiAssistantModal
            key={resolvedSessionKey}
            open={aiAssistantState.open}
            initialMode={aiAssistantState.mode}
            questionLabel={`第 ${currentIndex + 1} 题 · ${currentQuestionSourceLabel}`}
            triggerEl={aiAssistantState.triggerEl}
            sessionKey={resolvedSessionKey}
            initialSession={aiInitialSession}
            onSessionChange={onAiSessionChange}
            onAppendToNote={onAppendAiReplyToNote}
            buildPrompt={buildSingleAiPrompt}
            getPromptImageSources={getSingleAiPromptImageSources}
            onClose={onCloseAiAssistant}
            onOpenSettings={onOpenSettingsFromModal}
            onNotify={onNotify}
          />
        </Suspense>
      )}
    </>
  )
}
