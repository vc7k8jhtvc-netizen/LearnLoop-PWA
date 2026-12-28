import { useCallback, useEffect, useRef, useState, type MutableRef } from 'preact/hooks'
import type { AiAssistantMode } from './AiAssistantModal'
import type { GridFilter } from './QuestionGridPanel'

export interface AiImportUiState {
  open: boolean
  triggerEl: HTMLElement | null
  autoStart?: boolean
}

export interface AiAssistantUiState {
  open: boolean
  mode: AiAssistantMode
  triggerEl: HTMLElement | null
}

interface UsePracticeUiStateParams {
  runId: string
  isSettled: boolean
  isDesktop: boolean
  cancelAutoAdvanceRef: MutableRef<() => void>
  initialSettledIdx?: number
  initialSettledOverviewCollapsed?: boolean
}

/** UI position snapshot restored after returning from the Settings view. */
export interface PracticeReturnSnapshot {
  settledIdx?: number
  currentIndex?: number
  settledOverviewCollapsed?: boolean
  windowScrollY?: number
  readingPaneScrollTop?: number
}

export function usePracticeUiState({
  runId,
  isSettled,
  isDesktop,
  cancelAutoAdvanceRef,
  initialSettledIdx,
  initialSettledOverviewCollapsed,
}: UsePracticeUiStateParams) {
  const [settledIdx, setSettledIdx] = useState(() =>
    typeof initialSettledIdx === 'number' && Number.isFinite(initialSettledIdx)
      ? Math.max(0, Math.floor(initialSettledIdx))
      : 0,
  )
  const [settledOverviewCollapsed, setSettledOverviewCollapsed] = useState(Boolean(initialSettledOverviewCollapsed))
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [caseDrawerOpen, setCaseDrawerOpen] = useState(false)
  const [caseLightboxOpen, setCaseLightboxOpen] = useState(false)
  const [aiImportState, setAiImportState] = useState<AiImportUiState>({ open: false, triggerEl: null })
  const [aiAssistantState, setAiAssistantState] = useState<AiAssistantUiState>({
    open: false,
    mode: 'explain',
    triggerEl: null,
  })
  const [aiAssistantMounted, setAiAssistantMounted] = useState(false)
  const [sidePanePref, setSidePanePref] = useState<boolean | null>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [gridFilter, setGridFilter] = useState<GridFilter>('all')
  const [optionLightboxOpen, setOptionLightboxOpen] = useState(false)
  const [resetTapToken, setResetTapToken] = useState(0)
  const [questionTransitionDir, setQuestionTransitionDir] = useState<'next' | 'prev' | null>(null)

  useEffect(() => {
    if (isDesktop && drawerOpen) setDrawerOpen(false)
  }, [drawerOpen, isDesktop])

  const resetKeyRef = useRef(`${runId}:${isSettled}`)
  useEffect(() => {
    cancelAutoAdvanceRef.current()
    const nextKey = `${runId}:${isSettled}`
    if (resetKeyRef.current === nextKey) return
    resetKeyRef.current = nextKey
    setSettledIdx(0)
    setSettledOverviewCollapsed(false)
    setGridFilter('all')
    setDrawerOpen(false)
    setSummaryOpen(false)
    setQuestionTransitionDir(null)
    setAiImportState({ open: false, triggerEl: null })
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
    setAiAssistantMounted(false)
  }, [runId, isSettled, cancelAutoAdvanceRef])

  useEffect(() => {
    setSidePanePref(null)
  }, [runId])

  const handleCloseSidePane = useCallback(() => setSidePanePref(false), [])

  return {
    settledIdx,
    setSettledIdx,
    settledOverviewCollapsed,
    setSettledOverviewCollapsed,
    drawerOpen,
    setDrawerOpen,
    caseDrawerOpen,
    setCaseDrawerOpen,
    caseLightboxOpen,
    setCaseLightboxOpen,
    aiImportState,
    setAiImportState,
    aiAssistantState,
    setAiAssistantState,
    aiAssistantMounted,
    setAiAssistantMounted,
    sidePanePref,
    setSidePanePref,
    summaryOpen,
    setSummaryOpen,
    gridFilter,
    setGridFilter,
    optionLightboxOpen,
    setOptionLightboxOpen,
    resetTapToken,
    setResetTapToken,
    questionTransitionDir,
    setQuestionTransitionDir,
    handleCloseSidePane,
  }
}
