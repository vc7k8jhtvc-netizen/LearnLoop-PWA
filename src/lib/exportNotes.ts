import { formatCorrectAnswer } from './scoring'
import { buildSubjectStats } from './stats'
import type {
  KnowledgePoint,
  ManifestSubject,
  Question,
  SubjectPack,
  SyncableProgress,
} from '../types'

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
 * containing personal notes, official answers/explanations, and mistake status.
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
  const targetSubjects = subjects.filter(
    (s) => (!subjectCode || s.code === subjectCode) && Boolean(packs[s.code]),
  )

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

    interface EntryItem {
      q: Question
      note: string
      starred: boolean
      statusLabel: string
      kp: KnowledgePoint | null
      order: number
    }

    const picked: EntryItem[] = []
    for (const q of pack.questions) {
      if (q.isolated) continue
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim() ?? ''
      const st = stats.get(q.canonicalId)
      const isWrong = Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      const starred = Boolean(progress.starredQuestions?.[String(q.canonicalId)]?.starred)
      const include = scope === 'notes' ? Boolean(note) : Boolean(note) || isWrong
      if (!include) continue

      const primaryKpId = q.kpIds.find((id) => kpById.has(id))
      const kp = primaryKpId !== undefined ? kpById.get(primaryKpId) ?? null : null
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
        note,
        starred,
        statusLabel,
        kp,
        order: kp ? (kpOrder.get(kp.id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER,
      })
    }

    if (picked.length === 0) continue

    subjectCount += 1
    picked.sort((a, b) => a.order - b.order || a.q.id - b.q.id)

    const lines: string[] = [`## ${pack.subject.name}（共 ${picked.length} 题）`, '']
    let currentGroup = ''
    let currentKpHeading = ''

    for (const item of picked) {
      questionCount += 1
      if (item.note) noteCount += 1

      const groupLabel = item.kp?.group || '其他专题'
      if (groupLabel !== currentGroup) {
        currentGroup = groupLabel
        currentKpHeading = ''
        lines.push(`### ${groupLabel}`, '')
      }

      const kpHeading = formatKpHeading(item.kp)
      if (kpHeading !== currentKpHeading) {
        currentKpHeading = kpHeading
        lines.push(`#### ${kpHeading}`, '')
      }

      const typeLabel = item.q.type === 'multiple_choice' ? '多选题' : '单选题'
      const starMark = item.starred ? ' · ★ 已收藏' : ''
      lines.push(
        `##### ${item.q.sourceLabel}（${typeLabel} · ${item.statusLabel}${starMark}）`,
        '',
        item.q.stem,
        '',
        ...item.q.options.map((o) => `- **${o.id}.** ${o.text}`),
        '',
        `- **参考答案**：${formatCorrectAnswer(item.q.correctOptionIds, item.q.acceptedAnswerSets)}`,
      )

      if (item.note) {
        const quoted = item.note
          .split(/\r?\n/)
          .map((l) => `> ${l}`)
          .join('\n')
        lines.push(`- **我的笔记**：\n${quoted}`)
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

  const body =
    sections.length > 0
      ? sections.join('\n')
      : '_当前范围内暂无符合条件的笔记或错题记录。_\n'

  return {
    markdown: `${header}${body}`,
    questionCount,
    noteCount,
    subjectCount,
  }
}
