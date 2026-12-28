import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { formatMistakeReasons, hasMistakeAnnotationContent, MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'

import type { MistakeAnnotation, MistakeReason } from '../../types'

interface Props {
  annotation?: MistakeAnnotation
  idSuffix: string
  flushKey?: string
  subjectCode?: string
  onSave: (reasons: MistakeReason[], note: string) => void
}

const AUTOSAVE_DELAY_MS = 600
const flushHandlers = new Map<string, () => MistakeAnnotation | null>()

export function getMistakeNotePlaceholder(subjectCode?: string): string {
  if (subjectCode === 'other_safety') {
    return '例如：把有限空间与粉尘防爆的作业要求混淆了；下次先抓住题干中的主体和条件…'
  }
  return '例如：把防火分区和防火分隔混淆了；下次先抓住题干中的主体和条件…'
}

function normalizeReasons(reasons: readonly MistakeReason[]): MistakeReason[] {
  const selected = new Set(reasons)
  return MISTAKE_REASON_OPTIONS.filter((option) => selected.has(option.value)).map((option) => option.value)
}

function normalizeAnnotation(annotation?: MistakeAnnotation): MistakeAnnotation | undefined {
  if (!annotation) return undefined
  return {
    reasons: normalizeReasons(annotation.reasons),
    note: annotation.note.trim(),
    updatedAt: annotation.updatedAt,
  }
}

function hasSameDraft(
  annotation: MistakeAnnotation | undefined,
  reasons: readonly MistakeReason[],
  note: string,
): boolean {
  if (!annotation) return reasons.length === 0 && !note.trim()
  return (
    annotation.note === note.trim() &&
    annotation.reasons.length === reasons.length &&
    annotation.reasons.every((reason, index) => reason === reasons[index])
  )
}

/** Flushes a mounted settled-question annotation editor before export. */
export function flushMistakeAnnotation(keyOrPrefix: string): MistakeAnnotation | null {
  const direct = flushHandlers.get(keyOrPrefix)
  if (direct) return direct()
  const prefix = `${keyOrPrefix}:`
  let latest: MistakeAnnotation | null = null
  for (const [key, handler] of Array.from(flushHandlers.entries())) {
    if (key.startsWith(prefix)) {
      const flushed = handler()
      if (flushed) latest = flushed
    }
  }
  return latest
}

/** Flushes all currently mounted mistake annotation editors (e.g. before navigation/exit). */
export function flushAllMistakeAnnotations(): void {
  for (const handler of Array.from(flushHandlers.values())) {
    handler()
  }
}

export function MistakeAnnotationPanel({ annotation, idSuffix, flushKey, subjectCode, onSave }: Props) {
  const registrationKey = flushKey ? `${flushKey}:${idSuffix}` : idSuffix
  const [reasons, setReasons] = useState<MistakeReason[]>(() => normalizeReasons(annotation?.reasons ?? []))
  const [note, setNote] = useState(annotation?.note ?? '')
  const [noteOpen, setNoteOpen] = useState<boolean>(() => Boolean(annotation?.note?.trim()))
  const [isSaving, setIsSaving] = useState(false)
  const reasonsRef = useRef(reasons)
  const noteRef = useRef(note)
  const onSaveRef = useRef(onSave)
  const lastSavedRef = useRef<MistakeAnnotation | undefined>(normalizeAnnotation(annotation))
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  onSaveRef.current = onSave

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const flush = useCallback(
    (opts?: { syncInput?: boolean }): MistakeAnnotation | null => {
      clearTimer()
      setIsSaving(false)
      const nextReasons = normalizeReasons(reasonsRef.current)
      const nextNote = noteRef.current.trim()
      if (hasSameDraft(lastSavedRef.current, nextReasons, nextNote)) {
        if (opts?.syncInput && noteRef.current !== nextNote) {
          noteRef.current = nextNote
          setNote(nextNote)
        }
        return null
      }

      const next: MistakeAnnotation = {
        reasons: nextReasons,
        note: nextNote,
        updatedAt: Date.now(),
      }
      lastSavedRef.current = next
      reasonsRef.current = nextReasons
      setReasons(nextReasons)
      if (opts?.syncInput) {
        noteRef.current = nextNote
        setNote(nextNote)
      }
      onSaveRef.current(nextReasons, nextNote)
      return next
    },
    [clearTimer],
  )

  const queueSave = useCallback(
    (nextReasons: MistakeReason[], nextNote: string) => {
      reasonsRef.current = normalizeReasons(nextReasons)
      noteRef.current = nextNote
      clearTimer()
      setIsSaving(true)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        flush()
      }, AUTOSAVE_DELAY_MS)
    },
    [clearTimer, flush],
  )

  const prevRegistrationKeyRef = useRef(registrationKey)
  const annUpdatedAt = annotation?.updatedAt
  const annNote = annotation?.note
  const annReasons = annotation?.reasons
  useEffect(() => {
    const sameQuestion = prevRegistrationKeyRef.current === registrationKey
    prevRegistrationKeyRef.current = registrationKey
    if (sameQuestion && timerRef.current !== null) {
      return
    }
    const next =
      annReasons || annNote !== undefined
        ? normalizeAnnotation({
            reasons: annReasons ?? [],
            note: annNote ?? '',
            updatedAt: annUpdatedAt ?? 0,
          })
        : undefined
    const isSelfAutosaveEcho =
      Boolean(next) &&
      hasSameDraft(lastSavedRef.current, next!.reasons, next!.note) &&
      noteRef.current.trim() === next!.note
    reasonsRef.current = next?.reasons ?? []
    lastSavedRef.current = next
    setReasons(next?.reasons ?? [])
    if (!isSelfAutosaveEcho) {
      noteRef.current = next?.note ?? ''
      setNote(next?.note ?? '')
      if (!sameQuestion) {
        setNoteOpen(Boolean(next?.note?.trim()))
      }
    }
    setIsSaving(false)
    clearTimer()
  }, [annUpdatedAt, annNote, annReasons, clearTimer, registrationKey])

  useEffect(() => {
    flushHandlers.set(registrationKey, flush)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    const onPageHide = () => flush()
    document.addEventListener('visibilitychange', onVisibilityChange, true)
    window.addEventListener('pagehide', onPageHide, true)
    return () => {
      flush()
      if (flushHandlers.get(registrationKey) === flush) flushHandlers.delete(registrationKey)
      document.removeEventListener('visibilitychange', onVisibilityChange, true)
      window.removeEventListener('pagehide', onPageHide, true)
    }
  }, [flush, registrationKey])

  function toggleReason(reason: MistakeReason) {
    const nextReasons = reasons.includes(reason) ? reasons.filter((item) => item !== reason) : [...reasons, reason]
    setReasons(nextReasons)
    queueSave(nextReasons, noteRef.current)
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

      <details
        className="mistakeNoteDetails"
        open={noteOpen}
        onToggle={(e) => setNoteOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>补充错因说明{note.trim() ? '（已填写）' : '（可选）'}</summary>
        <label className="mistakeAnnotationNoteLabel" htmlFor={`mistake-note-${idSuffix}`}>
          补充说明
        </label>
        <textarea
          id={`mistake-note-${idSuffix}`}
          className="mistakeAnnotationTextarea"
          maxLength={2000}
          value={note}
          onInput={(e) => {
            const nextNote = (e.target as HTMLTextAreaElement).value
            setNote(nextNote)
            queueSave(reasonsRef.current, nextNote)
          }}
          onBlur={() => flush({ syncInput: true })}
          placeholder={getMistakeNotePlaceholder(subjectCode)}
        />
      </details>

      <div className="mistakeAnnotationFoot">
        <span role="status">{isSaving ? '正在自动保存…' : '已自动保存在本地'}</span>
        <div className="mistakeAnnotationActions">
          {((annotation && hasMistakeAnnotationContent(annotation)) || reasons.length > 0 || note.trim()) && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setReasons([])
                setNote('')
                reasonsRef.current = []
                noteRef.current = ''
                flush({ syncInput: true })
              }}
            >
              清除
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
