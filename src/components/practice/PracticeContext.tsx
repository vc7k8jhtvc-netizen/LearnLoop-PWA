import { createContext, type RefObject } from 'preact'
import { useContext, type MutableRef } from 'preact/hooks'
import type { OptionTap, SubjectiveGradeUpdate } from '../../hooks/progress/shared'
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
  QuestionOutcome,
  SettledItem,
  SettledRun,
  SyncVisualState,
  ResolvedTheme,
} from '../../types'
import type { PracticeTimerHandle } from './PracticeTimerButton'
import type { GridFilter } from './QuestionGridPanel'

export interface PracticeSessionContextValue {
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
  currentOutcome?: QuestionOutcome
  settledByQid: Map<number, SettledItem>
  displayedOptions: DisplayedOption[]
  selected: string[]
  excluded: string[]
  flagged: boolean
  starred: boolean
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  resetTapToken: number
  answeredCount: number
  unansweredCount: number
  pendingCount: number
  pendingMaxScore: number
  flaggedCount: number
  wrongOrSkipCount: number
  hasSubjectiveQuestions: boolean
  progressAnswered: number
  progressPct: number
  autoAdvanceOnCorrect: boolean
  instantCheckSingleChoice: boolean
  autoAdvancePending: boolean
  filteredIndices: number[]
  filteredPosition: number
  hasPrevQuestion: boolean
  hasNextQuestion: boolean
  canSwitchRunMode: boolean
  canQuickSubmit: boolean
  otherPendingCount: number
  disableCharacterShortcuts: boolean
}

/** UI chrome, sync status, layout and capability flags kept separate from answer data. */
export interface PracticeChromeContextValue {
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
  hasToggleFlag: boolean
  hasToggleStar: boolean
  hasToggleAutoAdvance: boolean
  hasToggleInstantCheck: boolean
  canSyncNow: boolean
}

/** Stable command surface. Implementations read latest inputs through a ref. */
export interface PracticeActionsContextValue {
  onExit: () => void
  onUpdateRunTimer: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onSyncNow: () => void
  onFlushPracticeEdits: () => void
  onToggleTheme: () => void
  onToggleSidePane: () => void
  onCloseSidePane: () => void
  onSubmitClick: (e?: Event) => void
  onQuickSubmit: () => void
  onSwitchRunMode: (mode: 'exam' | 'study') => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  onToggleFlag: () => void
  onToggleStar: () => void
  onToggleOption: (optionId: string) => OptionTap | undefined
  onToggleExclude: (optionId: string, tap?: OptionTap) => void
  onUpdateSubjectiveGrade: (update: SubjectiveGradeUpdate) => void
  onOpenAiImport: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  onCheckCurrentInStudyMode: () => void
  onToggleAutoAdvance: () => void
  onToggleInstantCheckSingleChoice: () => void
  onGoToIndex: (index: number) => void
  onGoPrev: () => void
  onGoNext: () => void
  onJumpNextPending: () => void
  onScrollToSettledReport: () => void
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
  noteCount: number
  hasSidePaneIndicator: boolean
  onNoteChange: (value: string, immediate?: boolean) => void
  onFlushNote: () => void
  onUpdateMistakeAnnotation: (
    runId: string,
    questionId: number,
    reasons: MistakeReason[],
    note: string,
    isSettled?: boolean,
  ) => void
}

/** High-frequency subjective answer draft, isolated so typing does not rerender the run context. */
export interface PracticeDraftContextValue {
  textAnswer: string
  onChangeTextAnswer: (value: string) => void
  onBlurTextAnswer: () => void
}

const PracticeSessionContext = createContext<PracticeSessionContextValue | null>(null)
const PracticeChromeContext = createContext<PracticeChromeContextValue | null>(null)
const PracticeActionsContext = createContext<PracticeActionsContextValue | null>(null)
const PracticeNoteContext = createContext<PracticeNoteContextValue | null>(null)
const PracticeDraftContext = createContext<PracticeDraftContextValue | null>(null)

export const PracticeSessionProvider = PracticeSessionContext.Provider
export const PracticeChromeProvider = PracticeChromeContext.Provider
export const PracticeActionsProvider = PracticeActionsContext.Provider
export const PracticeNoteProvider = PracticeNoteContext.Provider
export const PracticeDraftProvider = PracticeDraftContext.Provider

export function usePracticeSessionContext(): PracticeSessionContextValue {
  const ctx = useContext(PracticeSessionContext)
  if (!ctx) {
    throw new Error('usePracticeSessionContext must be used inside PracticeSessionProvider')
  }
  return ctx
}

export function usePracticeChromeContext(): PracticeChromeContextValue {
  const ctx = useContext(PracticeChromeContext)
  if (!ctx) {
    throw new Error('usePracticeChromeContext must be used inside PracticeChromeProvider')
  }
  return ctx
}

export function usePracticeActionsContext(): PracticeActionsContextValue {
  const ctx = useContext(PracticeActionsContext)
  if (!ctx) {
    throw new Error('usePracticeActionsContext must be used inside PracticeActionsProvider')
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

export function usePracticeDraftContext(): PracticeDraftContextValue {
  const ctx = useContext(PracticeDraftContext)
  if (!ctx) {
    throw new Error('usePracticeDraftContext must be used inside PracticeDraftProvider')
  }
  return ctx
}
