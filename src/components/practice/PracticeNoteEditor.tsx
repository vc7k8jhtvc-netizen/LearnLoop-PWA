import { AI_NOTE_MAX_CHARS } from '../../lib/aiNote'
import { EditNoteIcon } from '../Icons'
import { MistakeAnnotationPanel } from './MistakeAnnotationPanel'
import { usePracticeActionsContext, usePracticeNoteContext, usePracticeSessionContext } from './PracticeContext'

export const NOTE_MAX_CHARS = AI_NOTE_MAX_CHARS

export function clampNoteText(value: string, maxChars = NOTE_MAX_CHARS): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value
}

export function buildQuotedNote(
  currentNote: string,
  previousNote: string,
  maxChars = NOTE_MAX_CHARS,
): { value: string; truncated: boolean } {
  const merged = currentNote.trim() ? `${currentNote}\n\n${previousNote}` : previousNote
  const value = clampNoteText(merged, maxChars)
  return { value, truncated: value.length < merged.length }
}

interface Props {
  idSuffix: 'mobile' | 'desktop'
  collapsible?: boolean
  collapsed?: boolean
  onToggleCollapsed?: () => void
}

/**
 * Renders the question note editor (active draft or settled read-only + review note)
 * along with previous note insertion and settled mistake annotation controls.
 */
export function PracticeNoteEditor({ idSuffix, collapsible = false, collapsed = false, onToggleCollapsed }: Props) {
  const { run, activeRun, currentQuestion, isSettled, isRevealed, currentDraft, currentSettledItem, currentOutcome } =
    usePracticeSessionContext()
  const { onCancelAutoAdvance, onNotify } = usePracticeActionsContext()
  const {
    originalSettledNote,
    noteDraft,
    noteDirty,
    saveState,
    prevSavedNote,
    onNoteChange,
    onFlushNote,
    onUpdateMistakeAnnotation,
  } = usePracticeNoteContext()
  const runId = run.id
  const questionId = currentQuestion.id
  const isSettledEditor = isSettled && Boolean(currentSettledItem)
  const showSettledMistake = Boolean(isSettledEditor && currentSettledItem && currentSettledItem.outcome !== 'correct')
  const showStudyMistake = Boolean(
    !isSettled &&
    activeRun?.mode === 'study' &&
    isRevealed &&
    currentOutcome !== undefined &&
    currentOutcome !== 'correct',
  )
  const statusText =
    noteDirty || saveState === 'saving'
      ? '正在保存…'
      : saveState === 'error'
        ? '尚未保存到本机'
        : noteDraft.trim().length > 0
          ? `${noteDraft.length} 字 · 已保存`
          : isSettledEditor
            ? '可补充复盘内容'
            : '自动保存在本地'

  return (
    <>
      <div className="noteHeader">
        <label htmlFor={`note-input-${idSuffix}`}>
          <EditNoteIcon size={14} />
          <span>{isSettledEditor ? '复盘补记' : '思路与笔记'}</span>
        </label>
        <div className="noteHeaderActions">
          <span className="noteStatus">{statusText}</span>
          {collapsible && onToggleCollapsed && (
            <button type="button" className="noteCollapseBtn" aria-expanded={!collapsed} onClick={onToggleCollapsed}>
              {collapsed ? '展开' : '收起'}
            </button>
          )}
        </div>
      </div>
      {!collapsed && (
        <>
          {isSettledEditor && originalSettledNote.trim() && (
            <div className="originalNoteReadonly">
              <span>首次提交笔记（只读）</span>
              <p>{originalSettledNote}</p>
            </div>
          )}
          <textarea
            id={`note-input-${idSuffix}`}
            className="noteTextarea"
            maxLength={NOTE_MAX_CHARS}
            value={noteDraft}
            onFocus={onCancelAutoAdvance}
            onInput={(e) => onNoteChange(clampNoteText((e.target as HTMLTextAreaElement).value))}
            onBlur={onFlushNote}
            placeholder={
              isSettledEditor ? '补充交卷后的复盘结论；不会覆盖首次提交笔记…' : '记录判断依据、规范口诀或易混考点…'
            }
          />
          {prevSavedNote && (
            <div className="prevNoteHint">
              <span>
                历史笔记：{prevSavedNote.slice(0, 68)}
                {prevSavedNote.length > 68 ? '…' : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  const quoted = buildQuotedNote(noteDraft, prevSavedNote)
                  onNoteChange(quoted.value, true)
                  if (quoted.truncated) {
                    onNotify(`笔记最多 ${NOTE_MAX_CHARS} 字，已截断超出的引用内容`, 'info')
                  }
                }}
              >
                引用填入
              </button>
            </div>
          )}
          {(showSettledMistake || showStudyMistake) && (
            <MistakeAnnotationPanel
              key={`${runId}:${questionId}:${isSettledEditor ? 'settled' : 'active'}`}
              annotation={isSettledEditor ? currentSettledItem?.mistakeAnnotation : currentDraft?.mistakeAnnotation}
              idSuffix={idSuffix}
              flushKey={`${runId}:${questionId}`}
              subjectCode={run.subjectCode}
              onSave={(reasons, annotationNote) =>
                onUpdateMistakeAnnotation(runId, questionId, reasons, annotationNote, isSettledEditor)
              }
            />
          )}
        </>
      )}
    </>
  )
}
