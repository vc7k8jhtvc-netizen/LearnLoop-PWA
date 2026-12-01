import { useEffect, useState } from 'preact/hooks'
import {
  formatMistakeReasons,
  hasMistakeAnnotationContent,
  MISTAKE_REASON_OPTIONS,
} from '../../lib/mistakeAnnotations'
import type { MistakeAnnotation, MistakeReason } from '../../types'

interface Props {
  annotation?: MistakeAnnotation
  idSuffix: string
  onSave: (reasons: MistakeReason[], note: string) => void
}

export function MistakeAnnotationPanel({ annotation, idSuffix, onSave }: Props) {
  const [reasons, setReasons] = useState<MistakeReason[]>(annotation?.reasons ?? [])
  const [note, setNote] = useState(annotation?.note ?? '')

  useEffect(() => {
    setReasons(annotation?.reasons ?? [])
    setNote(annotation?.note ?? '')
  }, [annotation?.updatedAt, annotation?.reasons, annotation?.note])

  function save(nextReasons: MistakeReason[], nextNote: string) {
    onSave(nextReasons, nextNote)
  }

  function toggleReason(reason: MistakeReason) {
    const nextReasons = reasons.includes(reason)
      ? reasons.filter((item) => item !== reason)
      : [...reasons, reason]
    setReasons(nextReasons)
    save(nextReasons, note)
  }

  return (
    <section className="mistakeAnnotationPanel" aria-label="错因标注">
      <div className="mistakeAnnotationHead">
        <div>
          <strong>错因标注</strong>
          <span>只影响后续复盘，不改本轮成绩</span>
        </div>
        {annotation && (
          <span className="mistakeAnnotationSaved">
            {hasMistakeAnnotationContent(annotation)
              ? `已记录${formatMistakeReasons(annotation.reasons) ? ` · ${formatMistakeReasons(annotation.reasons)}` : ''}`
              : '已清除'}
          </span>
        )}
      </div>

      <div className="mistakeReasonGrid" role="group" aria-label="选择错因">
        {MISTAKE_REASON_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`mistakeReasonBtn${reasons.includes(option.value) ? ' active' : ''}`}
            aria-pressed={reasons.includes(option.value)}
            onClick={() => toggleReason(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <label className="mistakeAnnotationNoteLabel" htmlFor={`mistake-note-${idSuffix}`}>
        补充说明
      </label>
      <textarea
        id={`mistake-note-${idSuffix}`}
        className="mistakeAnnotationTextarea"
        maxLength={2000}
        value={note}
        onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
        onBlur={() => save(reasons, note)}
        placeholder="例如：把防火分区和防火分隔混淆了；下次先抓住题干中的主体和条件…"
      />
      <div className="mistakeAnnotationFoot">
        <span>首次提交笔记与原始作答会持续保留</span>
        <div className="mistakeAnnotationActions">
          {annotation && hasMistakeAnnotationContent(annotation) && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setReasons([])
                setNote('')
                save([], '')
              }}
            >
              清除
            </button>
          )}
          <button type="button" className="btn sm soft" onClick={() => save(reasons, note)}>
            保存错因
          </button>
        </div>
      </div>
    </section>
  )
}
