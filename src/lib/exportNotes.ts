import { getPrimaryKnowledgePointId } from './adaptive'
import { buildCanonicalMistakeAnnotations, formatMistakeAnnotation } from './mistakeAnnotations'
import { formatCorrectAnswer, getQuestionTypeLabel } from './scoring'
import { buildSubjectStats } from './stats'
import type { KnowledgePoint, ManifestSubject, Question, SubjectPack, SyncableProgress } from '../types'

export type HandbookScope = 'notes' | 'wrong_and_notes'

export interface HandbookExportResult {
  markdown: string
  questionCount: number
  noteCount: number
  subjectCount: number
}

function formatBeijingDateTime(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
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
      const indexedQuestionNote = progress.questionNotes[String(q.canonicalId)]?.text?.trim() || ''
      const firstNote = agg?.firstNote?.text || (!agg?.reviewNote ? indexedQuestionNote : '')

      const reviewNote = agg?.reviewNote?.text ?? ''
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

      const escapeHtmlAngle = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')
      if (item.firstNote) {
        const quoted = escapeHtmlAngle(item.firstNote)
          .split(/\r?\n/)
          .map((l) => `  > ${l}`)
          .join('\n')
        lines.push(`- **首次提交笔记（只读）**：\n${quoted}`)
      }
      if (item.reviewNote) {
        const quoted = escapeHtmlAngle(item.reviewNote)
          .split(/\r?\n/)
          .map((l) => `  > ${l}`)
          .join('\n')
        lines.push(`- **复盘补记**：\n${quoted}`)
      }
      if (item.mistakeAnnotationText) {
        const formatted = escapeHtmlAngle(item.mistakeAnnotationText)
          .split(/\r?\n/)
          .map((l, idx) => (idx === 0 ? l : `  ${l}`))
          .join('\n')
        lines.push(`- **错因标注**：${formatted}`)
      }
      if (item.q.notice) {
        lines.push(`- **⚠️ ${item.q.notice.label}**：${item.q.notice.detail}`)
      }
      if (item.q.explanation.trim()) {
        lines.push('', `**参考解析**：${item.q.explanation.trim()}`)
      }
      lines.push('', '---', '')
    }

    sections.push(lines.join('\n'))
  }

  const scopeTitle = scope === 'notes' ? '个人思路笔记集' : '错题与笔记复习讲义'
  const header = [
    `# LearnLoop 一消${scopeTitle}`,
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
