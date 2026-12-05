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
