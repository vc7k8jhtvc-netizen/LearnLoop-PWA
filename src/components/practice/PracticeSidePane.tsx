import { useMemo, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { GridIcon, XIcon } from '../Icons'
import { PracticeNoteEditor } from './PracticeNoteEditor'
import {
  usePracticeActionsContext,
  usePracticeChromeContext,
  usePracticeNoteContext,
  usePracticeSessionContext,
} from './PracticeContext'
import { computeExtendedGridCounts, type GridFilter, QuestionGridPanel } from './QuestionGridPanel'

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
    isSettled,
    filteredIndices,
    canSwitchRunMode,
    activeRun,
    settledByQid,
    disableCharacterShortcuts,
  } = usePracticeSessionContext()
  const { gridFilter, isSidePaneOverlay } = usePracticeChromeContext()
  const {
    onCloseSidePane,
    onChangeGridFilter,
    onSwitchRunMode,
    onGoToIndex: onSelectIndex,
  } = usePracticeActionsContext()
  const { noteDraft } = usePracticeNoteContext()
  const [noteCollapsed, setNoteCollapsed] = useState(false)
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  const paneRef = useRef<HTMLElement | null>(null)
  const closeOverlayBtnRef = useRef<HTMLButtonElement | null>(null)

  useFocusTrap({
    active: isSidePaneOverlay,
    containerRef: paneRef,
    initialFocusRef: closeOverlayBtnRef,
    fallbackRestoreSelector: '#practice-side-pane-toggle',
    onEscape: onCloseSidePane,
  })

  const currentQuestionId = currentQuestion.id
  const currentNoteLive = noteDraft.trim().length > 0
  const gridCounts = useMemo(
    () =>
      computeExtendedGridCounts({
        questions,
        currentQuestionId,
        noteDraft: currentNoteLive ? '1' : '',
        activeRun,
        settledByQid,
      }),
    [questions, currentQuestionId, currentNoteLive, activeRun, settledByQid],
  )
  const wrongFilterUnavailable = Boolean(activeRun && activeRun.mode === 'exam' && gridCounts.wrong === 0)
  const baseFilterOptions: ReadonlyArray<[GridFilter, string, number]> = [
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

  return (
    <aside
      ref={paneRef}
      className={isSidePaneOverlay ? 'sidePane sidePaneOverlay' : 'sidePane'}
      role={isSidePaneOverlay ? 'dialog' : undefined}
      aria-modal={isSidePaneOverlay ? 'true' : undefined}
      aria-label="题卡与笔记栏"
    >
      {isSidePaneOverlay && (
        <div className="sidePaneOverlayHead">
          <span className="sidePaneOverlayTitle">答题卡与笔记</span>
          <button
            ref={closeOverlayBtnRef}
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
          {canSwitchRunMode && activeRun && (
            <div className="modeSegment compact sideModeSwitch" role="group" aria-label="切换本轮练习模式">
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
          )}
        </div>
        <div className="modeSegment compact gridFilterSegment" role="group" aria-label="筛选答题卡题号">
          {baseFilterOptions.map(([k, lbl, count]) => {
            const disabled = k === 'wrong' && wrongFilterUnavailable
            return (
              <button
                key={k}
                type="button"
                disabled={disabled}
                title={disabled ? '交卷后可筛选错题' : count > 0 ? `${lbl}（${count} 题）` : undefined}
                aria-pressed={gridFilter === k}
                className={gridFilter === k ? 'active' : ''}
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
            <span>按筛选切题 · {filteredIndices.length} 题</span>
            <button type="button" className="btn sm ghost" onClick={() => onChangeGridFilter('all')}>
              恢复全部
            </button>
          </div>
        )}
        <div className="sidePaneGridScroll">
          <QuestionGridPanel
            questions={questions}
            caseMaterialsById={caseMaterialsById}
            currentIndex={currentIndex}
            currentQuestionId={currentQuestionId}
            noteDraft={currentNoteLive ? '1' : ''}
            gridFilter={gridFilter}
            activeRun={activeRun}
            settledByQid={settledByQid}
            onSelectIndex={onSelectIndex}
          />
        </div>
      </div>

      <div className={`sideCard sidePaneNoteBox${noteCollapsed ? ' noteCollapsed' : ''}`}>
        <PracticeNoteEditor
          idSuffix="desktop"
          collapsible
          collapsed={noteCollapsed}
          onToggleCollapsed={() => setNoteCollapsed((value) => !value)}
        />
      </div>

      <div className="sidePaneFooter">
        <div className="shortcutHintRow">
          <button
            type="button"
            className={`shortcutHelpBtn${shortcutHelpOpen ? ' active' : ''}`}
            aria-expanded={shortcutHelpOpen}
            aria-controls="practice-shortcut-help"
            aria-label="查看键盘快捷键"
            title="键盘快捷键"
            onClick={() => setShortcutHelpOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setShortcutHelpOpen(false)
            }}
          >
            ?
          </button>
          {shortcutHelpOpen && (
            <div id="practice-shortcut-help" className="shortcutHelpPop" role="note">
              <div className="shortcutHelpTitle">键盘快捷键</div>
              <dl className="shortcutHelpList">
                {!disableCharacterShortcuts && (
                  <>
                    <div>
                      <dt>
                        <kbd>A</kbd>–<kbd>E</kbd> / <kbd>1</kbd>–<kbd>5</kbd>
                      </dt>
                      <dd>选择选项</dd>
                    </div>
                    <div>
                      <dt>
                        <kbd>F</kbd>
                      </dt>
                      <dd>标记存疑</dd>
                    </div>
                    <div>
                      <dt>
                        <kbd>Shift</kbd>+<kbd>A</kbd>–<kbd>E</kbd>
                      </dt>
                      <dd>排除选项（非限时）</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>
                    <kbd>Enter</kbd>
                  </dt>
                  <dd>核对答案 / 下一题</dd>
                </div>
                <div>
                  <dt>
                    <kbd>←</kbd> / <kbd>→</kbd>
                  </dt>
                  <dd>上一题 / 下一题</dd>
                </div>
                <div>
                  <dt>双击 / 右键</dt>
                  <dd>排除该选项</dd>
                </div>
              </dl>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
