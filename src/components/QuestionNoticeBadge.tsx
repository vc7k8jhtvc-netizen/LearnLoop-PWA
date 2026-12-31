import { AlertTriangleIcon } from './Icons'
import type { QuestionNotice } from '../types'

interface Props {
  notice: QuestionNotice
  /** Explains where the full notice detail can be read without spoiling the answer. */
  hint: string
  className?: string
}

/**
 * Compact pre-answer notice badge rendered next to a question.
 * Shows only the notice label; the full detail is displayed after the answer is
 * checked/revealed or the answer panel is expanded.
 */
export function QuestionNoticeBadge({ notice, hint, className }: Props) {
  return (
    <span
      className={`chip warn questionNoticeBadge${className ? ` ${className}` : ''}`}
      title={`${notice.label}：${hint}`}
    >
      <AlertTriangleIcon size={12} />
      <span>{notice.label}</span>
    </span>
  )
}
