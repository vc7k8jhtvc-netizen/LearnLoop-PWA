import type { QuestionNoticeLevel } from '../types'

export type QuestionNoticeTone = 'correct' | 'warn' | 'wrong'

/** Maps notice semantics onto existing chip tones without changing the data contract. */
export function getQuestionNoticeTone(level: QuestionNoticeLevel): QuestionNoticeTone {
  if (level === 'resolved_update') return 'correct'
  if (level === 'answer_disputed' || level === 'substantive_issue') return 'wrong'
  return 'warn'
}
