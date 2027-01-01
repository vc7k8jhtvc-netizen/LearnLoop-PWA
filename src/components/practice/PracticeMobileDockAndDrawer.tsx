import { createPortal } from 'preact/compat'
import { useMemo, useRef } from 'preact/hooks'
import { useExitTransition } from '../../hooks/useExitTransition'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { isSubjectiveQuestion } from '../../lib/scoring'
import { ChevronLeftIcon, ChevronRightIcon, GridIcon, XIcon } from '../Icons'
import {
  usePracticeActionsContext,
  usePracticeChromeContext,
  usePracticeNoteContext,
  usePracticeSessionContext,
} from './PracticeContext'
import { computeExtendedGridCounts, type GridFilter, QuestionGridPanel } from './QuestionGridPanel'

/**
 * Mobile bottom dock (< 960px) paired with the accessible question grid drawer
 * and colocated focus-trap / trigger restoration refs.
 */
export function PracticeMobileDockAndDrawer() {
  const {
    questions,
    caseMaterialsById,
    currentIndex,
    currentQuestion,
    answeredCount,
    isSettled,
    isRevealed,
    selected,
    autoAdvancePending,
    filteredIndices,
    filteredPosition,
    hasPrevQuestion,
    hasNextQuestion,
    canQuickSubmit,
    canSwitchRunMode,
    otherPendingCount,
    activeRun,
    settledByQid,
  } = usePracticeSessionContext()
  const { drawerOpen, gridFilter } = usePracticeChromeContext()
  const {
    onOpenDrawer,
    onCloseDrawer,
    onChangeGridFilter,
    onGoToIndex,
    onGoPrev,
    onGoNext,
    onCheckCurrentInStudyMode,
    onCancelAutoAdvance,
    onSubmitClick,
    onQuickSubmit,
    onSwitchRunMode,
    onJumpNextPending,
    onScrollToSettledReport,
  } = usePracticeActionsContext()
  const { noteDraft } = usePracticeNoteContext()
  const currentQuestionId = currentQuestion.id
  const currentNoteLive = noteDraft.trim().length > 0
  const gridCounts = useMemo(
    () =>
      drawerOpen
        ? computeExtendedGridCounts({
            questions,
            currentQuestionId,
            noteDraft: currentNoteLive ? '1' : '',
            activeRun,
            settledByQid,
          })
        : { all: questions.length, unanswered: 0, pending: 0, wrong: 0, flagged: 0, notes: 0 },
    [drawerOpen, questions, currentQuestionId, currentNoteLive, activeRun, settledByQid],
  )
  const wrongFilterUnavailable = Boolean(!isSettled && activeRun?.mode === 'exam' && gridCounts.wrong === 0)
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const drawerSheetRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null)
  const { closing: drawerClosing, requestClose: requestCloseDrawer } = useExitTransition(onCloseDrawer, 150, drawerOpen)

  useFocusTrap({
    active: drawerOpen,
    containerRef: drawerSheetRef,
    initialFocusRef: drawerCloseBtnRef,
    fallbackRestoreRef: drawerTriggerRef,
    onEscape: requestCloseDrawer,
  })

  const filterOptions: ReadonlyArray<[GridFilter, string, number]> = [
    ['all', '全部', 0],
    ...((!isSettled || gridCounts.unanswered > 0 ? [['unanswered', '未答', gridCounts.unanswered]] : []) as Array<
      [GridFilter, string, number]
    >),
    ...((gridCounts.pending > 0 ? [['pending', '待评', gridCounts.pending]] : []) as Array<
      [GridFilter, string, number]
    >),
    ['wrong', '错题', gridCounts.wrong],
    ['flagged', '存疑', gridCounts.flagged],
    ['notes', '笔记', gridCounts.notes],
  ]

  const isStudyReadyToCheck =
    !isSettled &&
    activeRun?.mode === 'study' &&
    !isRevealed &&
    (selected.length > 0 || isSubjectiveQuestion(currentQuestion))

  const filteredLabel = `${filteredPosition >= 0 ? filteredPosition + 1 : '-'}/${filteredIndices.length} · 筛`

  return (
    <>
      <footer className="mobileDock">
        <div className="mobileDockMain">
          <button type="button" className="btn soft" disabled={!hasPrevQuestion} onClick={onGoPrev}>
            <ChevronLeftIcon size={17} />
            <span>上一题</span>
          </button>

          <button
            ref={drawerTriggerRef}
            type="button"
            className="btn dockGridBtn"
            onClick={onOpenDrawer}
            aria-label={
              gridFilter === 'all'
                ? `打开答题卡 ${currentIndex + 1} / ${questions.length}`
                : `打开答题卡（已筛选 ${filteredPosition >= 0 ? filteredPosition + 1 : '-'} / ${filteredIndices.length}）`
            }
            aria-expanded={drawerOpen}
          >
            <GridIcon size={15} />
            <span>{gridFilter === 'all' ? `${currentIndex + 1} / ${questions.length}` : filteredLabel}</span>
          </button>

          {autoAdvancePending ? (
            <button type="button" className="btn soft" onClick={onCancelAutoAdvance}>
              留在本题
            </button>
          ) : isStudyReadyToCheck ? (
            <button type="button" className="btn primary" onClick={onCheckCurrentInStudyMode}>
              核对答案
            </button>
          ) : hasNextQuestion ? (
            <button type="button" className="btn primary" onClick={onGoNext}>
              <span>下一题</span>
              <ChevronRightIcon size={17} />
            </button>
          ) : !isSettled ? (
            canQuickSubmit ? (
              <button type="button" className="btn primary" onClick={onQuickSubmit}>
                完成交卷
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={onSubmitClick}>
                查看摘要
              </button>
            )
          ) : otherPendingCount > 0 ? (
            <button type="button" className="btn primary" onClick={onJumpNextPending}>
              去待评题
            </button>
          ) : (
            <button type="button" className="btn soft" onClick={onScrollToSettledReport}>
              成绩报告
            </button>
          )}
        </div>
      </footer>

      {drawerOpen &&
        createPortal(
          <div className={`drawerBackdrop${drawerClosing ? ' closing' : ''}`} onClick={requestCloseDrawer}>
            <div
              ref={drawerSheetRef}
              className={`drawerSheet${drawerClosing ? ' closing' : ''}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby="practice-drawer-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="drawerHandle" aria-hidden="true" />
              <div className="drawerHead">
                <strong id="practice-drawer-title">
                  答题卡（已答 {answeredCount} / {questions.length}）
                </strong>
                <button
                  ref={drawerCloseBtnRef}
                  type="button"
                  className="iconToolBtn sm"
                  aria-label="关闭答题卡"
                  onClick={requestCloseDrawer}
                >
                  <XIcon size={16} />
                </button>
              </div>
              {canSwitchRunMode && activeRun && (
                <div className="drawerModeSwitch">
                  <span>练习模式</span>
                  <div className="modeSegment compact" role="group" aria-label="切换本轮练习模式">
                    <button
                      type="button"
                      aria-pressed={activeRun.mode === 'exam'}
                      className={activeRun.mode === 'exam' ? 'active' : ''}
                      onClick={() => onSwitchRunMode('exam')}
                    >
                      模考
                    </button>
                    <button
                      type="button"
                      aria-pressed={activeRun.mode === 'study'}
                      className={activeRun.mode === 'study' ? 'active' : ''}
                      onClick={() => onSwitchRunMode('study')}
                    >
                      逐题看
                    </button>
                  </div>
                </div>
              )}
              <div className="pillTabs" style={{ marginBottom: 14 }} role="group" aria-label="筛选题号">
                {filterOptions.map(([k, lbl, count]) => {
                  const disabled = k === 'wrong' && wrongFilterUnavailable
                  return (
                    <button
                      key={k}
                      type="button"
                      disabled={disabled}
                      title={disabled ? '交卷后可筛选错题' : count > 0 ? `${lbl}（${count} 题）` : undefined}
                      aria-pressed={gridFilter === k}
                      className={`pillTab${gridFilter === k ? ' active' : ''}`}
                      onClick={() => onChangeGridFilter(k)}
                    >
                      <span>{lbl}</span>
                      {count > 0 && (
                        <em className="gridFilterCount" aria-hidden="true">
                          {count}
                        </em>
                      )}
                    </button>
                  )
                })}
              </div>
              {gridFilter !== 'all' && (
                <div className="gridFilterActiveBar" role="status">
                  <span>当前按筛选切题（共 {filteredIndices.length} 题）</span>
                  <button type="button" className="btn sm ghost" onClick={() => onChangeGridFilter('all')}>
                    恢复全部
                  </button>
                </div>
              )}
              <div className="drawerBody">
                <QuestionGridPanel
                  questions={questions}
                  caseMaterialsById={caseMaterialsById}
                  currentIndex={currentIndex}
                  currentQuestionId={currentQuestionId}
                  noteDraft={currentNoteLive ? '1' : ''}
                  gridFilter={gridFilter}
                  activeRun={activeRun}
                  settledByQid={settledByQid}
                  onSelectIndex={(idx) => {
                    onGoToIndex(idx)
                    onCloseDrawer()
                  }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
