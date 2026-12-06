import { GridIcon, SparklesIcon, XIcon } from '../Icons'
import { PracticeNoteEditor } from './PracticeNoteEditor'
import { usePracticeContext } from './PracticeContext'
import { QuestionGridPanel } from './QuestionGridPanel'

/**
 * Desktop split-screen sidebar (>= 960px) housing the question grid, note &
 * mistake annotation editor, footer submit/review buttons, and shortcut hints.
 */
export function PracticeSidePane() {
  const {
    questions,
    caseMaterialsById,
    currentIndex,
    currentQuestion,
    answeredCount,
    gridFilter,
    activeRun,
    isRevealed,
    noteDraft,
    settledByQid,
    isSidePaneOverlay,
    onCloseSidePane,
    onChangeGridFilter,
    onGoToIndex: onSelectIndex,
    disableCharacterShortcuts,
    onCopySingleReview,
  } = usePracticeContext()
  const currentQuestionId = currentQuestion.id
  return (
    <aside className="sidePane" aria-label="题卡与笔记栏">
      {isSidePaneOverlay && (
        <div className="sidePaneOverlayHead">
          <span className="sidePaneOverlayTitle">答题卡与笔记</span>
          <button
            type="button"
            className="iconToolBtn sm"
            aria-label="关闭题卡与笔记浮层"
            title="关闭 (Esc)"
            onClick={onCloseSidePane}
          >
            <XIcon size={16} />
          </button>
        </div>
      )}
      <div className="sideCard sidePaneGridBox">
        <div className="sideCardHead">
          <span className="sideCardTitle">
            <GridIcon size={14} />
            <span>
              答题卡（{answeredCount}/{questions.length}）
            </span>
          </span>
          <div className="modeSegment compact" role="group" aria-label="筛选答题卡题号">
            {(
              [
                ['all', '全'],
                ['wrong', '错'],
                ['flagged', '疑'],
                ['notes', '记'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                aria-pressed={gridFilter === k}
                className={gridFilter === k ? 'active' : ''}
                onClick={() => onChangeGridFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="sidePaneGridScroll">
          <QuestionGridPanel
            questions={questions}
            caseMaterialsById={caseMaterialsById}
            currentIndex={currentIndex}
            currentQuestionId={currentQuestionId}
            noteDraft={noteDraft}
            gridFilter={gridFilter}
            activeRun={activeRun}
            settledByQid={settledByQid}
            onSelectIndex={onSelectIndex}
          />
        </div>
      </div>

      <div className="sideCard sidePaneNoteBox">
        <PracticeNoteEditor idSuffix="desktop" />
      </div>

      <div className="sidePaneFooter">
        {isRevealed && (
          <button type="button" className="btn ai full" onClick={onCopySingleReview}>
            <SparklesIcon size={15} />
            <span>复制本题 AI 复盘</span>
          </button>
        )}

        <div className="shortcutHint">
          快捷键：{!disableCharacterShortcuts && 'A–E / 1–5 选项 · F 标疑 · Shift+A–E 排除（非限时） · '}
          Enter 核对/下题 · ← / → 切题 · 双击 / 右键排除
        </div>
      </div>
    </aside>
  )
}
