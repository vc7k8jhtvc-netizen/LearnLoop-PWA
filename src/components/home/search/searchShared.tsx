import {
  splitHighlightSegments,
  type LectureSearchBlockKind,
  type LectureSearchMatch,
  type QuestionSearchMatch,
  type SearchMatchedField,
} from '../../../lib/search'
import type { SubjectPack } from '../../../types'

export const MATCH_FIELD_LABELS: Record<SearchMatchedField, string> = {
  stem: '题干',
  options: '选项',
  background: '案例背景',
  explanation: '解析',
  note: '笔记',
}

export const LECTURE_KIND_LABELS: Record<LectureSearchBlockKind, string> = {
  table: '表格',
  text: '正文',
  example: '例题',
  section: '小节',
  title: '标题',
  note: '图示',
}

export type SearchTargetMode = 'questions' | 'lectures'

export const FIRE_LECTURE_SEARCH_EXAMPLES = ['防火间距 12', '高位消防水箱', '稳压泵'] as const
export const OTHER_SAFETY_LECTURE_SEARCH_EXAMPLES = ['有限空间', '粉尘防爆', '动火作业', '特种设备'] as const

/** Subject-aware lecture keyword examples without surfacing hidden fire prompts in other-safety UI. */
export function getLectureSearchExamples(subjectCode: string): readonly string[] {
  return subjectCode === 'other_safety' ? OTHER_SAFETY_LECTURE_SEARCH_EXAMPLES : FIRE_LECTURE_SEARCH_EXAMPLES
}

export interface CrossSubjectSearchHit extends QuestionSearchMatch {
  subjectCode: string
  subjectShortName: string
  pack: SubjectPack
}

export interface CrossSubjectLectureHit extends LectureSearchMatch {
  subjectCode: string
  subjectShortName: string
}

export function renderSearchHighlighted(text: string, tokens: readonly string[]) {
  if (tokens.length === 0 || !text) return text
  return splitHighlightSegments(text, tokens).map((seg, idx) =>
    seg.hit ? (
      <mark key={idx} className="searchHitMark">
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  )
}
