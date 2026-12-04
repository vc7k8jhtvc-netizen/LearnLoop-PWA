import type { MistakeReason, SettledItem } from '../../types'
import type { ProgressSaveState } from '../../hooks/useProgressPersistence'
import { EditNoteIcon } from '../Icons'
import { MistakeAnnotationPanel } from './MistakeAnnotationPanel'

interface Props {
  idSuffix: 'mobile' | 'desktop'
  runId: string
  questionId: number
  isSettled: boolean
  currentSettledItem?: SettledItem
  originalSettledNote: string
  noteDraft: string
  noteDirty: boolean
  saveState: ProgressSaveState
  prevSavedNote: string
  onCancelAutoAdvance: () => void
  onNoteChange: (value: string, immediate?: boolean) => void
  onFlushNote: () => void
  onUpdateMistakeAnnotation: (runId: string, questionId: number, reasons: MistakeReason[], note: string) => void
}

/**
 * Renders the question note editor (active draft or settled read-only + review note)
 * along with previous note insertion and settled mistake annotation controls.
 */
export function PracticeNoteEditor({
  idSuffix,
  runId,
  questionId,
  isSettled,
  currentSettledItem,
  originalSettledNote,
  noteDraft,
  noteDirty,
  saveState,
  prevSavedNote,
  onCancelAutoAdvance,
  onNoteChange,
  onFlushNote,
  onUpdateMistakeAnnotation,
}: Props) {
  const isSettledEditor = isSettled && Boolean(currentSettledItem)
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
      {isSettledEditor && originalSettledNote.trim() && (
        <div className="originalNoteReadonly">
          <span>首次提交笔记（只读）</span>
          <p>{originalSettledNote}</p>
        </div>
      )}
      <div className="noteHeader">
        <label htmlFor={`note-input-${idSuffix}`}>
          <EditNoteIcon size={14} />
          <span>{isSettledEditor ? '复盘补记' : '思路与笔记'}</span>
        </label>
        <span className="noteStatus">{statusText}</span>
      </div>
      <textarea
        id={`note-input-${idSuffix}`}
        className="noteTextarea"
        maxLength={12000}
        value={noteDraft}
        onFocus={onCancelAutoAdvance}
        onInput={(e) => onNoteChange((e.target as HTMLTextAreaElement).value)}
        onBlur={onFlushNote}
        placeholder={
          isSettledEditor
            ? '补充交卷后的复盘结论；不会覆盖首次提交笔记…'
            : '记录判断依据、规范口诀或易混考点（AI 复盘时会自动带上）…'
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
            onClick={() => onNoteChange(noteDraft.trim() ? `${noteDraft}\n\n${prevSavedNote}` : prevSavedNote, true)}
          >
            引用填入
          </button>
        </div>
      )}
      {isSettledEditor && currentSettledItem && currentSettledItem.outcome !== 'correct' && (
        <MistakeAnnotationPanel
          key={`${runId}:${questionId}`}
          annotation={currentSettledItem.mistakeAnnotation}
          idSuffix={idSuffix}
          onSave={(reasons, annotationNote) => onUpdateMistakeAnnotation(runId, questionId, reasons, annotationNote)}
        />
      )}
    </>
  )
}
