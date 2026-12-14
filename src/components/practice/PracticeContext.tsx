import { createContext, type RefObject } from 'preact'
import { useContext, type MutableRef } from 'preact/hooks'
import type { OptionTap, SubjectiveGradeUpdate } from '../../hooks/useProgressActions'
import type { ProgressSaveState } from '../../hooks/useProgressPersistence'
import type { SyncVisualMeta } from '../../lib/autoSync'
import type { DisplayedOption } from '../../lib/shuffle'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  CaseMaterial,
  DraftItem,
  MistakeReason,
  Question,
  SettledItem,
  SettledRun,
  SyncVisualState,
  ResolvedTheme,
} from '../../types'
import type { PracticeTimerHandle } from './PracticeTimerButton'
import type { GridFilter } from './QuestionGridPanel'

export interface PracticeContextValue {
  run: ActiveRun | SettledRun
  activeRun?: ActiveRun
  settledRun?: SettledRun
  isSettled: boolean
  isRevealed: boolean
  questions: Question[]
  caseMaterialsById: ReadonlyMap<string, CaseMaterial>
  activeCaseMaterial?: CaseMaterial
  missingQuestionCount: number
  currentIndex: number
  questionTransitionDir: 'next' | 'prev' | null
  currentQuestion: Question
  currentDraft?: DraftItem
  qStat?: CanonicalQuestionStat
  currentSettledItem?: SettledItem
  settledByQid: Map<number, SettledItem>
  displayedOptions: DisplayedOption[]
  selected: string[]
  excluded: string[]
  textAnswer: string
  flagged: boolean
  starred: boolean
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  resetTapToken: number
  answeredCount: number
  unansweredCount: number
  pendingCount: number
  flaggedCount: number
  noteCount: number
  wrongOrSkipCount: number
  hasSubjectiveQuestions: boolean
  progressAnswered: number
  progressPct: number
  gridFilter: GridFilter
  drawerOpen: boolean
  summaryOpen: boolean
  summaryTriggerEl: HTMLElement | null
  summaryFallbackRestoreRef: RefObject<HTMLElement>
  theme: ResolvedTheme
  syncConnected: boolean
  syncing: boolean
  resolvedSyncState: SyncVisualState
  syncMeta: SyncVisualMeta
  isOnline: boolean
  timerRef: MutableRef<PracticeTimerHandle | null>
  showSidePaneToggle: boolean
  sidePaneOpen: boolean
  isSidePaneOverlay: boolean
  hasSidePaneIndicator: boolean
  autoAdvanceOnCorrect: boolean
  disableCharacterShortcuts: boolean
  hasToggleFlag: boolean
  hasToggleStar: boolean
  hasToggleAutoAdvance: boolean
  onExit: () => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onSyncNow?: () => void
  onFlushPracticeEdits: () => void
  onToggleTheme: () => void
  onToggleSidePane: () => void
  onCloseSidePane: () => void
  onSubmitClick: (e?: Event) => void
  onCopyWrongReview: () => void
  onCopySingleReview: () => void
  onCopyDockSettledReview: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  onToggleFlag: () => void
  onToggleStar: () => void
  onToggleOption: (optionId: string) => OptionTap | undefined
  onToggleExclude: (optionId: string, tap?: OptionTap) => void
  onChangeTextAnswer: (value: string) => void
  onBlurTextAnswer: () => void
  onUpdateSubjectiveGrade: (update: SubjectiveGradeUpdate) => void
  onOpenAiImport: (triggerEl: HTMLElement | null) => void
  onCheckCurrentInStudyMode: () => void
  onToggleAutoAdvance?: () => void
  onGoToIndex: (index: number) => void
  onCancelAutoAdvance: () => void
  onLightboxOpenChange: (open: boolean) => void
  onChangeGridFilter: (filter: GridFilter) => void
  onOpenDrawer: () => void
  onCloseDrawer: () => void
  onCloseSummary: () => void
  onEditQuestionFromSummary: (index: number) => void
  onConfirmSubmit: () => void
}

export interface PracticeNoteContextValue {
  originalSettledNote: string
  noteDraft: string
  noteDirty: boolean
  saveState: ProgressSaveState
  prevSavedNote: string
  onNoteChange: (value: string, immediate?: boolean) => void
  onFlushNote: () => void
  onUpdateMistakeAnnotation: (runId: string, questionId: number, reasons: MistakeReason[], note: string) => void
}

const PracticeContext = createContext<PracticeContextValue | null>(null)
const PracticeNoteContext = createContext<PracticeNoteContextValue | null>(null)

export const PracticeProvider = PracticeContext.Provider
export const PracticeNoteProvider = PracticeNoteContext.Provider

export function usePracticeContext(): PracticeContextValue {
  const ctx = useContext(PracticeContext)
  if (!ctx) {
    throw new Error('usePracticeContext must be used inside PracticeProvider')
  }
  return ctx
}

export function usePracticeNoteContext(): PracticeNoteContextValue {
  const ctx = useContext(PracticeNoteContext)
  if (!ctx) {
    throw new Error('usePracticeNoteContext must be used inside PracticeNoteProvider')
  }
  return ctx
}
