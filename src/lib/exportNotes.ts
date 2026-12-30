import { getPrimaryKnowledgePointId } from './adaptive'
import { formatBeijingDateTime } from './dateTime'
import { buildCanonicalMistakeAnnotations, formatMistakeAnnotation } from './mistakeAnnotations'
import { formatCorrectAnswer, getQuestionTypeLabel, stripDuplicateReferenceAnswer } from './scoring'
import { buildSubjectStats } from './stats'
import type { CaseMaterial, KnowledgePoint, ManifestSubject, Question, SubjectPack, SyncableProgress } from '../types'

export type HandbookScope = 'notes' | 'wrong_and_notes'

export interface HandbookExportResult {
  markdown: string
  questionCount: number
  noteCount: number
  subjectCount: number
}

function decodeHtmlEntitiesOnce(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
}

function isSafeExportLinkTarget(rawTarget: string): boolean {
  let target = rawTarget.trim()
  if (target.startsWith('<')) {
    const closeIdx = target.indexOf('>')
    target = closeIdx > 0 ? target.slice(1, closeIdx).trim() : target.slice(1).trim()
  } else {
    const wsIdx = target.search(/\s/)
    if (wsIdx >= 0) target = target.slice(0, wsIdx)
  }
  const normalized = decodeHtmlEntitiesOnce(target)
    .replace(/\\([()\\])/g, '$1')
    .replace(/[\u0000-\u0020\u007f]+/g, '')
    .trim()
  if (!normalized || normalized.startsWith('#')) return true
  return /^(?:https?:\/\/|mailto:)/i.test(normalized)
}

function sanitizeInlineLinks(input: string): string {
  let out = ''
  let i = 0
  while (i < input.length) {
    if (input[i] === '\\' && i + 1 < input.length) {
      out += input.slice(i, i + 2)
      i += 2
      continue
    }
    if (input[i] === '[') {
      let depth = 0
      let labelEnd = -1
      for (let j = i; j < input.length; j += 1) {
        if (input[j] === '\\') {
          j += 1
          continue
        }
        if (input[j] === '[') depth += 1
        else if (input[j] === ']') {
          depth -= 1
          if (depth === 0) {
            labelEnd = j
            break
          }
        }
      }
      if (labelEnd >= 0 && input[labelEnd + 1] === '(') {
        let parenDepth = 0
        let targetEnd = -1
        for (let j = labelEnd + 2; j < input.length; j += 1) {
          if (input[j] === '\\') {
            j += 1
            continue
          }
          if (input[j] === '(') parenDepth += 1
          else if (input[j] === ')') {
            if (parenDepth === 0) {
              targetEnd = j
              break
            }
            parenDepth -= 1
          }
        }
        if (targetEnd >= 0) {
          const label = input.slice(i + 1, labelEnd)
          const rawTarget = input.slice(labelEnd + 2, targetEnd)
          out += isSafeExportLinkTarget(rawTarget) ? input.slice(i, targetEnd + 1) : `[${label}](#blocked-link)`
          i = targetEnd + 1
          continue
        }
      }
    }
    out += input[i]
    i += 1
  }
  return out
}

function sanitizeUserMarkdown(raw: string): string {
  const escaped = raw
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/!\[/g, '\\![')
    .replace(/^([ \t]{0,3})(\[[^\]]+\]:)/gm, '$1\\$2')
  return sanitizeInlineLinks(escaped)
}

function formatKpHeading(kp: KnowledgePoint | null): string {
  if (!kp) return '未关联讲义考点'
  const pages =
    kp.pageStart !== null
      ? kp.pageEnd && kp.pageEnd !== kp.pageStart
        ? `（P${kp.pageStart}–P${kp.pageEnd}）`
        : `（P${kp.pageStart}）`
      : ''
  return `${kp.title}${pages}`
}

const REVIEW_NOTE_SEGMENT_RE = /(?:^|\n)\[复盘补记\][ \t]*/g
const REVIEW_NOTE_TAG = '[复盘补记]'

function normalizeNoteForCompare(text: string): string {
  return text.replace(/\s+/g, '')
}

/**
 * 应用内的题目索引笔记会把首次笔记与复盘补记合并为「原笔记\n[复盘补记] 补记」。
 * 导出时拆出原笔记与复盘段落，避免同一段复盘在「首次提交笔记」和「复盘补记」中重复出现。
 */
function splitIndexedQuestionNote(text: string): { base: string; review?: string } {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized.includes(REVIEW_NOTE_TAG)) return { base: normalized }
  let lastIndex = -1
  let lastLength = 0
  for (const match of normalized.matchAll(REVIEW_NOTE_SEGMENT_RE)) {
    lastIndex = match.index ?? -1
    lastLength = match[0].length
  }
  if (lastIndex < 0) return { base: normalized }
  return {
    base: normalized.slice(0, lastIndex).trim(),
    review: normalized.slice(lastIndex + lastLength).trim(),
  }
}

/**
 * Generates an offline Markdown study handbook organized by Subject -> Lecture Group -> Knowledge Point,
 * containing personal notes, review notes, mistake annotations, official answers/explanations, and mistake status.
 */
export function buildNotesMarkdownHandbook(opts: {
  subjects: readonly ManifestSubject[]
  packs: Record<string, SubjectPack>
  progress: SyncableProgress
  scope: HandbookScope
  subjectCode?: string
  nowMs?: number
}): HandbookExportResult {
  const { subjects, packs, progress, scope, subjectCode, nowMs = Date.now() } = opts
  const targetSubjects = subjects.filter((s) => (!subjectCode || s.code === subjectCode) && Boolean(packs[s.code]))

  const sections: string[] = []
  let questionCount = 0
  let noteCount = 0
  let subjectCount = 0

  for (const sub of targetSubjects) {
    const pack = packs[sub.code]
    if (!pack) continue
    const stats = buildSubjectStats(pack, progress, nowMs)
    const kpById = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
    const kpOrder = new Map(pack.knowledgePoints.map((kp, idx) => [kp.id, idx]))
    const caseById = new Map<string, CaseMaterial>((pack.caseMaterials ?? []).map((cm) => [cm.id, cm]))
    const groupOrder = new Map<string, number>()
    for (const kp of pack.knowledgePoints) {
      const label = kp.group || '其他专题'
      if (!groupOrder.has(label)) {
        groupOrder.set(label, groupOrder.size)
      }
    }

    const qById = new Map<number, Question>()
    const qByCanonical = new Map<number, Question>()
    for (const q of pack.questions) {
      qById.set(q.id, q)
      if (!qByCanonical.has(q.canonicalId)) {
        qByCanonical.set(q.canonicalId, q)
      }
    }

    interface AggregatedNotes {
      firstNote?: { text: string; at: number }
      reviewNote?: { text: string; at: number }
    }

    const aggregatedByCanonical = new Map<number, AggregatedNotes>()
    const subjectRuns = Object.values(progress.settledRuns)
      .filter((r) => r.subjectCode === pack.subject.code)
      .sort((a, b) => {
        if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
        if (a.id === b.id) return 0
        return a.id < b.id ? -1 : 1
      })
    const mistakeAnnotationsByCanonical = buildCanonicalMistakeAnnotations(pack, subjectRuns)

    for (const run of subjectRuns) {
      for (const item of run.items) {
        const resolvedQ = qById.get(item.questionId) ?? qByCanonical.get(item.canonicalId)
        const canonicalId = resolvedQ?.canonicalId ?? item.canonicalId

        const firstText = item.note.trim()
        const reviewText = item.reviewNote?.trim() ?? ''
        const hasReviewRecord = item.reviewNote !== undefined

        if (!firstText && !hasReviewRecord) continue

        let entry = aggregatedByCanonical.get(canonicalId)
        if (!entry) {
          entry = {}
          aggregatedByCanonical.set(canonicalId, entry)
        }

        if (firstText) {
          const at =
            typeof item.noteUpdatedAt === 'number' && Number.isFinite(item.noteUpdatedAt)
              ? item.noteUpdatedAt
              : run.settledAt
          if (!entry.firstNote || at >= entry.firstNote.at) {
            entry.firstNote = { text: firstText, at }
          }
        }

        if (hasReviewRecord) {
          const at =
            typeof item.reviewNoteUpdatedAt === 'number' && Number.isFinite(item.reviewNoteUpdatedAt)
              ? item.reviewNoteUpdatedAt
              : run.settledAt
          if (!entry.reviewNote || at >= entry.reviewNote.at) {
            entry.reviewNote = { text: reviewText, at }
          }
        }
      }
    }

    interface EntryItem {
      q: Question
      firstNote: string
      reviewNote: string
      mistakeAnnotationText: string
      hasAnyNote: boolean
      starred: boolean
      statusLabel: string
      kp: KnowledgePoint | null
      groupLabel: string
      groupOrder: number
      order: number
    }

    const picked: EntryItem[] = []
    const seenCanonicals = new Set<number>()
    for (const q of pack.questions) {
      if (q.isolated) continue
      if (seenCanonicals.has(q.canonicalId)) continue
      seenCanonicals.add(q.canonicalId)

      const agg = aggregatedByCanonical.get(q.canonicalId)
      const indexedNoteRecord = progress.questionNotes[String(q.canonicalId)]
      const indexedQuestionNote = indexedNoteRecord?.text?.trim() || ''
      const indexedNoteAt =
        typeof indexedNoteRecord?.updatedAt === 'number' && Number.isFinite(indexedNoteRecord.updatedAt)
          ? indexedNoteRecord.updatedAt
          : undefined
      const aggLatestAt = Math.max(
        agg?.firstNote?.at ?? Number.NEGATIVE_INFINITY,
        agg?.reviewNote?.at ?? Number.NEGATIVE_INFINITY,
      )
      const preferIndexedNote =
        Boolean(indexedQuestionNote) &&
        (aggLatestAt === Number.NEGATIVE_INFINITY || (indexedNoteAt ?? Number.NEGATIVE_INFINITY) >= aggLatestAt)
      let firstNote = agg?.firstNote?.text ?? ''
      let reviewNote = agg?.reviewNote?.text ?? ''
      if (preferIndexedNote) {
        const parsed = splitIndexedQuestionNote(indexedQuestionNote)
        firstNote = parsed.base
        if (parsed.review !== undefined) {
          reviewNote = parsed.review || agg?.reviewNote?.text || ''
        } else if (reviewNote && normalizeNoteForCompare(firstNote) === normalizeNoteForCompare(reviewNote)) {
          // 索引笔记本身就是复盘补记时只保留复盘段落，避免重复输出。
          firstNote = ''
        }
      }
      const activeAnn = mistakeAnnotationsByCanonical.get(q.canonicalId)
      const mistakeAnnotationText = activeAnn ? formatMistakeAnnotation(activeAnn).trim() : ''
      const hasAnyNote = Boolean(firstNote || reviewNote || mistakeAnnotationText)

      const st = stats.get(q.canonicalId)
      const isWrong = Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      const starred = Boolean(progress.starredQuestions?.[String(q.canonicalId)]?.starred)
      const include = scope === 'notes' ? hasAnyNote : hasAnyNote || isWrong
      if (!include) continue

      const primaryKpId = getPrimaryKnowledgePointId(pack, q, kpById)
      const kp = primaryKpId !== undefined ? (kpById.get(primaryKpId) ?? null) : null
      const groupLabel = kp?.group || '其他专题'
      const statusLabel =
        st?.latestOutcome === 'wrong'
          ? '错选待修'
          : st?.latestOutcome === 'omission'
            ? '少选待修'
            : st?.reviewStage === 'consolidating'
              ? '二刷巩固中'
              : st?.latestOutcome === 'correct'
                ? '已掌握'
                : '未测试'

      picked.push({
        q,
        firstNote,
        reviewNote,
        mistakeAnnotationText,
        hasAnyNote,
        starred,
        statusLabel,
        kp,
        groupLabel,
        groupOrder: groupOrder.get(groupLabel) ?? Number.MAX_SAFE_INTEGER,
        order: kp ? (kpOrder.get(kp.id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER,
      })
    }

    if (picked.length === 0) continue

    subjectCount += 1
    picked.sort((a, b) => a.groupOrder - b.groupOrder || a.order - b.order || a.q.id - b.q.id)

    const lines: string[] = [`## ${pack.subject.name}（共 ${picked.length} 题）`, '']
    const emittedCaseIds = new Set<string>()
    let currentGroup = ''
    let currentKpHeading = ''

    for (const item of picked) {
      questionCount += 1
      if (item.hasAnyNote) noteCount += 1

      if (item.groupLabel !== currentGroup) {
        currentGroup = item.groupLabel
        currentKpHeading = ''
        lines.push(`### ${item.groupLabel}`, '')
      }

      const kpHeading = formatKpHeading(item.kp)
      if (kpHeading !== currentKpHeading) {
        currentKpHeading = kpHeading
        lines.push(`#### ${kpHeading}`, '')
      }

      const cid = item.q.caseId
      if (cid && !emittedCaseIds.has(cid)) {
        const mat = caseById.get(cid)
        if (mat) {
          emittedCaseIds.add(cid)
          const imgNote =
            mat.imageAltTexts && mat.imageAltTexts.length > 0 ? `\n\n> 附带图示：${mat.imageAltTexts.join('；')}` : ''
          lines.push(`##### 案例背景｜${mat.year}年 ${mat.title}`, '', `${mat.content}${imgNote}`, '')
        }
      }

      const typeLabel = getQuestionTypeLabel(item.q.type)
      const starMark = item.starred ? ' · ★ 已收藏' : ''
      if (item.q.type === 'short_answer') {
        lines.push(
          `##### ${item.q.sourceLabel}（${typeLabel} · ${item.q.maxScore ?? 4}分 · ${item.statusLabel}${starMark}）`,
          '',
          item.q.stem,
          '',
          `- **参考答案**：${item.q.referenceAnswer ?? ''}`,
        )
        if (item.q.rubric && item.q.rubric.length > 0) {
          lines.push('- **评分要点**：')
          for (const r of item.q.rubric) {
            lines.push(`  - ${r.id}（${r.score}分）：${r.text}`)
          }
        }
      } else {
        lines.push(
          `##### ${item.q.sourceLabel}（${typeLabel} · ${item.statusLabel}${starMark}）`,
          '',
          item.q.stem,
          '',
          ...item.q.options.map((o) => `- **${o.id}.** ${o.text}`),
          '',
          `- **参考答案**：${formatCorrectAnswer(item.q.correctOptionIds, item.q.acceptedAnswerSets)}`,
        )
      }

      if (item.firstNote) {
        const quoted = sanitizeUserMarkdown(item.firstNote)
          .split(/\r?\n/)
          .map((l) => `  > ${l}`)
          .join('\n')
        lines.push(`- **首次提交笔记（只读）**：\n${quoted}`)
      }
      if (item.reviewNote) {
        const quoted = sanitizeUserMarkdown(item.reviewNote)
          .split(/\r?\n/)
          .map((l) => `  > ${l}`)
          .join('\n')
        lines.push(`- **复盘补记**：\n${quoted}`)
      }
      if (item.mistakeAnnotationText) {
        const cleanAnnotation = sanitizeUserMarkdown(item.mistakeAnnotationText)
        if (cleanAnnotation.includes('\n')) {
          const quoted = cleanAnnotation
            .split(/\r?\n/)
            .map((l) => `  > ${l}`)
            .join('\n')
          lines.push(`- **错因标注**：\n${quoted}`)
        } else {
          lines.push(`- **错因标注**：${cleanAnnotation}`)
        }
      }
      if (item.q.notice) {
        lines.push(`- **⚠️ ${item.q.notice.label}**：${item.q.notice.detail}`)
      }
      const cleanExplanation =
        item.q.type === 'short_answer'
          ? stripDuplicateReferenceAnswer(item.q.referenceAnswer, item.q.explanation)
          : item.q.explanation.trim()
      if (cleanExplanation) {
        lines.push('', `**参考解析**：${cleanExplanation}`)
      }
      lines.push('', '---', '')
    }

    sections.push(lines.join('\n'))
  }

  const scopeTitle = scope === 'notes' ? '个人思路笔记集' : '错题与笔记复习讲义'
  const examLabels = Array.from(new Set(targetSubjects.map((subject) => subject.exam).filter(Boolean)))
  const examPrefix = examLabels.length === 1 ? `${examLabels[0]} ` : ''
  const header = [
    `# LearnLoop ${examPrefix}${scopeTitle}`,
    '',
    `> 导出时间：${formatBeijingDateTime(nowMs)}（UTC+8）｜收录题目：${questionCount} 题｜含个人笔记：${noteCount} 条`,
    '',
  ].join('\n')

  const body = sections.length > 0 ? sections.join('\n') : '_当前范围内暂无符合条件的笔记或错题记录。_\n'

  return {
    markdown: `${header}${body}`,
    questionCount,
    noteCount,
    subjectCount,
  }
}
