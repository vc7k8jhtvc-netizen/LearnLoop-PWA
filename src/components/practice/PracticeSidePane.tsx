import type { ActiveRun, MistakeReason, Question, SettledItem } from '../../types'
import { CheckCircleIcon, GridIcon, SparklesIcon } from '../Icons'
import { PracticeNoteEditor } from './PracticeNoteEditor'
import type { ProgressSaveState } from '../../hooks/useProgressPersistence'
import { QuestionGridPanel, type GridFilter } from './QuestionGridPanel'

interface Props {
  runId: string
  questions: Question[]
  currentIndex: number
  currentQuestionId: number
  answeredCount: number
  gridFilter: GridFilter
  activeRun?: ActiveRun
  isSettled: boolean
  isRevealed: boolean
  hasSelected: boolean
  currentSettledItem?: SettledItem
  originalSettledNote: string
  noteDraft: string
  noteDirty: boolean
  saveState: ProgressSaveState
  prevSavedNote: string
  settledByQid: Map<number, SettledItem>
  onChangeGridFilter: (filter: GridFilter) => void
  onSelectIndex: (index: number) => void
  onCancelAutoAdvance: () => void
  onNoteChange: (value: string, immediate?: boolean) => void
  onFlushNote: () => void
  onUpdateMistakeAnnotation: (runId: string, questionId: number, reasons: MistakeReason[], note: string) => void
  onCheckCurrentInStudyMode: () => void
  onSubmitClick: (e?: Event) => void
  disableCharacterShortcuts: boolean
  onCopySingleReview: () => void
}

/**
 * Desktop split-screen sidebar (>= 960px) housing the question grid, note &
 * mistake annotation editor, footer submit/review buttons, and shortcut hints.
 */
export function PracticeSidePane({
  runId,
  questions,
  currentIndex,
  currentQuestionId,
  answeredCount,
  gridFilter,
  activeRun,
  isSettled,
  isRevealed,
  hasSelected,
  currentSettledItem,
  originalSettledNote,
  noteDraft,
  noteDirty,
  saveState,
  prevSavedNote,
  settledByQid,
  onChangeGridFilter,
  onSelectIndex,
  onCancelAutoAdvance,
  onNoteChange,
  onFlushNote,
  onUpdateMistakeAnnotation,
  onCheckCurrentInStudyMode,
  onSubmitClick,
  onCopySingleReview,
  disableCharacterShortcuts,
}: Props) {
  return (
    <aside className="sidePane" aria-label="题卡与笔记栏">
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
        <PracticeNoteEditor
          idSuffix="desktop"
          runId={runId}
          questionId={currentQuestionId}
          isSettled={isSettled}
          currentSettledItem={currentSettledItem}
          originalSettledNote={originalSettledNote}
          noteDraft={noteDraft}
          noteDirty={noteDirty}
          saveState={saveState}
          prevSavedNote={prevSavedNote}
          onCancelAutoAdvance={onCancelAutoAdvance}
          onNoteChange={onNoteChange}
          onFlushNote={onFlushNote}
          onUpdateMistakeAnnotation={onUpdateMistakeAnnotation}
        />
      </div>

      <div className="sidePaneFooter">
        {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
          <button
            type="button"
            className="btn primary full"
            disabled={!hasSelected}
            onClick={onCheckCurrentInStudyMode}
          >
            <CheckCircleIcon size={16} />
            <span>核对本题答案</span>
          </button>
        )}

        {!isSettled && (
          <button type="button" className="btn primary full" onClick={onSubmitClick}>
            检查并交卷（已答 {answeredCount}/{questions.length}）
          </button>
        )}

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
