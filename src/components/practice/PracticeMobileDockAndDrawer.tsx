import { useRef } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import type { ActiveRun, Question, SettledItem } from '../../types'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GridIcon,
  SparklesIcon,
  XIcon,
} from '../Icons'
import { QuestionGridPanel, type GridFilter } from './QuestionGridPanel'

interface Props {
  questions: Question[]
  currentIndex: number
  currentQuestionId: number
  answeredCount: number
  isSettled: boolean
  isRevealed: boolean
  drawerOpen: boolean
  gridFilter: GridFilter
  noteDraft: string
  activeRun?: ActiveRun
  settledByQid: Map<number, SettledItem>
  onOpenDrawer: () => void
  onCloseDrawer: () => void
  onChangeGridFilter: (filter: GridFilter) => void
  onGoToIndex: (index: number) => void
  onSubmitClick: (e?: Event) => void
  onCopySingleReview: () => void
  onCopyDockSettledReview: () => void
}

/**
 * Mobile bottom dock (< 960px) paired with the accessible question grid drawer
 * and colocated focus-trap / trigger restoration refs.
 */
export function PracticeMobileDockAndDrawer({
  questions,
  currentIndex,
  currentQuestionId,
  answeredCount,
  isSettled,
  isRevealed,
  drawerOpen,
  gridFilter,
  noteDraft,
  activeRun,
  settledByQid,
  onOpenDrawer,
  onCloseDrawer,
  onChangeGridFilter,
  onGoToIndex,
  onSubmitClick,
  onCopySingleReview,
  onCopyDockSettledReview,
}: Props) {
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const drawerSheetRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null)

  useFocusTrap({
    active: drawerOpen,
    containerRef: drawerSheetRef,
    initialFocusRef: drawerCloseBtnRef,
    fallbackRestoreRef: drawerTriggerRef,
    onEscape: onCloseDrawer,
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
            <button
              type="button"
              className="btn primary"
              onClick={() => onGoToIndex(currentIndex + 1)}
            >
              <span>下一题</span>
              <ChevronRightIcon size={17} />
            </button>
          ) : !isSettled ? (
            <button type="button" className="btn primary" onClick={onSubmitClick}>
              查看摘要
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={onCopyDockSettledReview}
            >
              <SparklesIcon size={15} />
              <span>AI 复盘</span>
            </button>
          )}
        </div>

        <div className="mobileDockSub">
          {!isSettled && (
            <button type="button" onClick={onSubmitClick}>
              查看交卷摘要（已答 {answeredCount}/{questions.length}）
            </button>
          )}
          {isRevealed && (
            <button type="button" onClick={onCopySingleReview}>
              复制本题 AI 复盘
            </button>
          )}
        </div>
      </footer>

      {drawerOpen && (
        <div className="drawerBackdrop" onClick={onCloseDrawer}>
          <div
            ref={drawerSheetRef}
            className="drawerSheet"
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
                onClick={onCloseDrawer}
              >
                <XIcon size={16} />
              </button>
            </div>
            <div className="pillTabs" style={{ marginBottom: 14 }} role="group" aria-label="筛选题号">
              {(
                [
                  ['all', '全部'],
                  ['wrong', '错题'],
                  ['flagged', '存疑'],
                  ['notes', '笔记'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={gridFilter === k}
                  className={`pillTab${gridFilter === k ? ' active' : ''}`}
                  onClick={() => onChangeGridFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="drawerBody">
              <QuestionGridPanel
                questions={questions}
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
        </div>
      )}
    </>
  )
}
