import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitHighlightSegments } from '../../lib/search'
import type { RubricItem } from '../../types'
import { CheckCircleIcon, EyeIcon } from '../Icons'
import '../../styles/practice-case.css'

interface SubjectiveAnswerCardProps {
  questionId: number
  value: string
  maxScore: number
  isSettled: boolean
  isStudyMode: boolean
  isRevealed: boolean
  rubric?: readonly RubricItem[]
  onChange: (nextValue: string) => void
  onBlur?: () => void
  onRevealStudyAnswer: () => void
}

/**
 * Free-text answer composer for `short_answer` case analysis questions.
 * Supports empty-answer direct reveal in study mode, Ctrl/Cmd+Enter reveal,
 * and local keyword/number visual preview highlighting using `splitHighlightSegments`.
 */
export function SubjectiveAnswerCard({
  questionId,
  value,
  maxScore,
  isSettled,
  isStudyMode,
  isRevealed,
  rubric,
  onChange,
  onBlur,
  onRevealStudyAnswer,
}: SubjectiveAnswerCardProps) {
  const [showKeywordPreview, setShowKeywordPreview] = useState(false)

  useEffect(() => {
    setShowKeywordPreview(false)
  }, [questionId])

  const keywords = useMemo(() => {
    if (!rubric || rubric.length === 0) return []
    const set = new Set<string>()
    for (const item of rubric) {
      if (!item.keywords) continue
      for (const kw of item.keywords) {
        const cleaned = kw.trim()
        if (cleaned.length >= 2 || /\d/.test(cleaned)) {
          set.add(cleaned.toLowerCase())
        }
      }
    }
    return Array.from(set).sort((a, b) => b.length - a.length)
  }, [rubric])

  const charCount = Array.from(value.trim()).length
  const canHighlight = isRevealed && value.trim().length > 0 && keywords.length > 0
  const highlightActive = canHighlight && showKeywordPreview

  const matchedKeywordCount = useMemo(() => {
    if (!canHighlight) return 0
    const lower = value.toLowerCase()
    return keywords.filter((kw) => lower.includes(kw)).length
  }, [canHighlight, value, keywords])

  const segments = useMemo(() => {
    if (!highlightActive) return []
    return splitHighlightSegments(value, keywords)
  }, [highlightActive, value, keywords])

  const readOnly = isSettled || (isStudyMode && isRevealed)
  const textareaId = `subjective-answer-${questionId}`

  return (
    <section className="subjectiveCard" aria-label="主观题作答区">
      <div className="subjectiveCardHead">
        {readOnly ? (
          <span className="subjectiveLabel">我的文字作答</span>
        ) : (
          <label htmlFor={textareaId} className="subjectiveLabel">
            {'分条作答（支持要点简写，满分为 ' + maxScore + ' 分）'}
          </label>
        )}
        <div className="subjectiveHeadMeta">
          <span className="subjectiveCharCount">{charCount} 字</span>
          {canHighlight && (
            <button
              type="button"
              className={`shuffleToggleChip${showKeywordPreview ? ' active' : ''}`}
              aria-pressed={showKeywordPreview}
              onClick={() => setShowKeywordPreview((v) => !v)}
            >
              <EyeIcon size={12} />
              <span>关键词高亮{matchedKeywordCount > 0 ? ` (${matchedKeywordCount}/${keywords.length})` : ''}</span>
            </button>
          )}
        </div>
      </div>

      {readOnly ? (
        <div className={`subjectiveReadonlyBox${value.trim() ? '' : ' empty'}`}>
          {!value.trim() ? (
            <span className="subjectiveEmptyHint">（未填写文字作答 — 可直接对照下方评分要点进行口头/心算自评）</span>
          ) : highlightActive ? (
            <p className="subjectiveReadonlyText">
              {segments.map((seg, idx) =>
                seg.hit ? (
                  <mark key={idx} className="subjectiveKwMark">
                    {seg.text}
                  </mark>
                ) : (
                  <span key={idx}>{seg.text}</span>
                ),
              )}
            </p>
          ) : (
            <p className="subjectiveReadonlyText">{value}</p>
          )}
        </div>
      ) : (
        <textarea
          id={textareaId}
          data-subjective-answer="true"
          className="subjectiveTextarea"
          rows={5}
          maxLength={50000}
          value={value}
          placeholder="建议按 1) 2) 3) 分点列出结论、理由及规范数值。逐题看模式下留空也可直接查看参考答案并自评。"
          onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
          onBlur={onBlur}
        />
      )}

      {!isSettled && isStudyMode && !isRevealed && (
        <div className="studyCheckWrap subjectiveCheckWrap">
          <button type="button" className="btn lg primary full" onClick={onRevealStudyAnswer}>
            <CheckCircleIcon size={17} />
            <span>查看参考答案与自评</span>
          </button>
          <span className="subjectiveShortcutTip">
            提示：作答框内按 Ctrl / Cmd + Enter 可快速核对（留空可直接自评）
          </span>
        </div>
      )}

      {!isSettled && !isStudyMode && (
        <p className="subjectiveExamHint">
          模考模式下主观题留空或未自评，交卷后均计入「待自评」，可逐条对照评分要点或粘贴 AI 评分 JSON 补齐总分。
        </p>
      )}
    </section>
  )
}
