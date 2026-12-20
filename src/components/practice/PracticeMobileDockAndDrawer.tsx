import { createPortal } from 'preact/compat'
import { useRef } from 'preact/hooks'
import { useExitTransition } from '../../hooks/useExitTransition'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { ChevronLeftIcon, ChevronRightIcon, GridIcon, XIcon } from '../Icons'
import { usePracticeContext, usePracticeNoteContext } from './PracticeContext'
import { computeQuestionGridCounts, QuestionGridPanel } from './QuestionGridPanel'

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
    drawerOpen,
    gridFilter,
    activeRun,
    settledByQid,
    onOpenDrawer,
    onCloseDrawer,
    onChangeGridFilter,
    onGoToIndex,
    onSubmitClick,
  } = usePracticeContext()
  const { noteDraft } = usePracticeNoteContext()
  const currentQuestionId = currentQuestion.id
  const gridCounts = computeQuestionGridCounts({
    questions,
    currentQuestionId,
    noteDraft,
    activeRun,
    settledByQid,
  })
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

  return (
    <>
      <footer className="mobileDock">
        <div className="mobileDockMain">
          <button
            type="button"
            className="btn soft"
            disabled={currentIndex === 0}
            onClick={() => onGoToIndex(currentIndex - 1)}
          >
            <ChevronLeftIcon size={17} />
            <span>上一题</span>
          </button>

          <button
            ref={drawerTriggerRef}
            type="button"
            className="btn dockGridBtn"
            onClick={onOpenDrawer}
            aria-label={`打开答题卡 ${currentIndex + 1} / ${questions.length}`}
            aria-expanded={drawerOpen}
          >
            <GridIcon size={15} />
            <span>
              {currentIndex + 1} / {questions.length}
            </span>
          </button>

          {currentIndex < questions.length - 1 ? (
            <button type="button" className="btn primary" onClick={() => onGoToIndex(currentIndex + 1)}>
              <span>下一题</span>
              <ChevronRightIcon size={17} />
            </button>
          ) : !isSettled ? (
            <button type="button" className="btn primary" onClick={onSubmitClick}>
              查看摘要
            </button>
          ) : null}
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
              <div className="pillTabs" style={{ marginBottom: 14 }} role="group" aria-label="筛选题号">
                {(
                  [
                    ['all', '全部', 0],
                    ['wrong', '错题', gridCounts.wrong],
                    ['flagged', '存疑', gridCounts.flagged],
                    ['notes', '笔记', gridCounts.notes],
                  ] as const
                ).map(([k, lbl, count]) => {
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
              <div className="drawerBody">
                <QuestionGridPanel
                  questions={questions}
                  caseMaterialsById={caseMaterialsById}
                  currentIndex={currentIndex}
                  currentQuestionId={currentQuestionId}
                  noteDraft={noteDraft}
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
