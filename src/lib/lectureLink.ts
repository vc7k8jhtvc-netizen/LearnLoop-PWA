import type { KnowledgePoint, Question } from '../types'

export interface QuestionLectureLink {
  kp: KnowledgePoint
  page?: number
  pageLabel: string
  sectionId?: string
  highlightQuestionId?: number
  matchType?: 'verbatim' | 'topic'
}

/**
 * Resolves the best offline lecture target for a question:
 * prefers explicit `question.lectureRef`, otherwise falls back to the first
 * mapped knowledge point that has an offline lecture page range.
 */
export function resolveQuestionLectureLink(
  question: Question,
  kpById: ReadonlyMap<number, KnowledgePoint>,
): QuestionLectureLink | null {
  const ref = question.lectureRef
  if (ref) {
    const refKp = kpById.get(ref.kpId)
    if (refKp && typeof refKp.pageStart === 'number') {
      return {
        kp: refKp,
        page: ref.page,
        pageLabel: `P${ref.page}`,
        sectionId: ref.sectionId,
        highlightQuestionId: ref.matchType === 'verbatim' ? question.id : undefined,
        matchType: ref.matchType,
      }
    }
  }

  for (const kpId of question.kpIds) {
    const kp = kpById.get(kpId)
    if (kp && typeof kp.pageStart === 'number') {
      return {
        kp,
        page: kp.pageStart,
        pageLabel: `P${kp.pageStart}`,
      }
    }
  }

  return null
}

/**
 * Extracts the top-level part category for KP filtering:
 * uses the part prefix before `·` from `kp.chapter` when available,
 * otherwise falls back to `kp.group` (e.g. `真题补充考点`).
 */
export function getKnowledgePointCategory(kp: KnowledgePoint): string {
  const chapter = typeof kp.chapter === 'string' ? kp.chapter.trim() : ''
  if (chapter) {
    const part = chapter.split('·')[0]?.trim()
    if (part) return part
  }
  const group = typeof kp.group === 'string' ? kp.group.trim() : ''
  return group || '其他'
}

export interface ParsedLectureExample {
  stem: string
  body: string
  answer: string
}

const EXAMPLE_ANSWER_MARKER_RE = /(?:^|\r?\n)\s*(?:【(?:参考)?答案】|答案[:：])/

/**
 * Splits a classroom example block into:
 * - `stem`: first line preview
 * - `body`: remaining stem/options before the answer line
 * - `answer`: the `【答案】...` / `答案：...` segment (kept collapsible for self-testing)
 */
export function splitLectureExampleContent(text: string): ParsedLectureExample {
  const lines = text.split(/\r?\n/)
  const stem = lines[0] ?? text
  const rest = lines.slice(1).join('\n').trim()
  if (!rest) {
    return { stem, body: '', answer: '' }
  }

  const match = EXAMPLE_ANSWER_MARKER_RE.exec(rest)
  if (!match || match.index < 0) {
    return { stem, body: rest, answer: '' }
  }

  const body = rest.slice(0, match.index).trim()
  const answer = rest.slice(match.index).trim()
  return { stem, body, answer }
}
