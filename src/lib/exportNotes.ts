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
  const trimmed = rawTarget.trim()
  if (!trimmed) return true
  let target = trimmed
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>')
    if (closeIdx < 0) return false
    const inside = trimmed.slice(1, closeIdx)
    if (!inside || /[<>[\]\r\n]/.test(inside)) return false
    const rest = trimmed.slice(closeIdx + 1).trim()
    if (rest && !/^(?:"[^"<>\n]*"|'[^'<>\n]*'|\([^()<>\n]*\))$/.test(rest)) return false
    target = inside.trim()
  } else {
    if (/[<>[\]\r\n]/.test(trimmed)) return false
    const wsIdx = trimmed.search(/\s/)
    if (wsIdx >= 0) {
      const rest = trimmed.slice(wsIdx).trim()
      if (!/^(?:"[^"<>\n]*"|'[^'<>\n]*'|\([^()<>\n]*\))$/.test(rest)) return false
      target = trimmed.slice(0, wsIdx)
    }
  }
  const normalized = decodeHtmlEntitiesOnce(target)
    .replace(/\\([()\\])/g, '$1')
    .replace(/[\u0000-\u0020\u007f]+/g, '')
    .trim()
  if (!normalized || normalized.startsWith('#')) return true
  return /^(?:https?:\/\/|mailto:)/i.test(normalized)
}

interface InlineCodeRange {
  start: number
  end: number
}

function findInlineCodeRanges(input: string): InlineCodeRange[] {
  const runs: Array<{ start: number; end: number; length: number; escaped: boolean }> = []
  for (let i = 0; i < input.length;) {
    if (input[i] !== '`') {
      i += 1
      continue
    }
    let backslashes = 0
    for (let p = i - 1; p >= 0 && input[p] === '\\'; p -= 1) backslashes += 1
    let j = i + 1
    while (j < input.length && input[j] === '`') j += 1
    runs.push({ start: i, end: j, length: j - i, escaped: backslashes % 2 === 1 })
    i = j
  }
  const nextSame = new Array<number>(runs.length).fill(-1)
  const lastByLength = new Map<number, number>()
  for (let idx = runs.length - 1; idx >= 0; idx -= 1) {
    nextSame[idx] = lastByLength.get(runs[idx].length) ?? -1
    lastByLength.set(runs[idx].length, idx)
  }
  const ranges: InlineCodeRange[] = []
  let i = 0
  while (i < runs.length) {
    if (runs[i].escaped) {
      i += 1
      continue
    }
    const closeIdx = nextSame[i]
    if (closeIdx === -1) {
      i += 1
      continue
    }
    ranges.push({ start: runs[i].start, end: runs[closeIdx].end })
    i = closeIdx + 1
  }
  return ranges
}

function buildInlinePairMaps(
  input: string,
  codeRanges: readonly InlineCodeRange[],
): { labelEnd: Map<number, number>; targetEnd: Map<number, number> } {
  const labelEnd = new Map<number, number>()
  const targetEnd = new Map<number, number>()
  const bracketStack: number[] = []
  const parenStack: number[] = []
  let rangeIdx = 0
  for (let i = 0; i < input.length;) {
    while (rangeIdx < codeRanges.length && codeRanges[rangeIdx].end <= i) rangeIdx += 1
    if (rangeIdx < codeRanges.length && i >= codeRanges[rangeIdx].start) {
      i = codeRanges[rangeIdx].end
      rangeIdx += 1
      continue
    }
    const ch = input[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') {
      bracketStack.push(i)
    } else if (ch === ']') {
      const open = bracketStack.pop()
      if (open !== undefined) labelEnd.set(open, i)
    } else if (ch === '(') {
      parenStack.push(i)
    } else if (ch === ')') {
      const open = parenStack.pop()
      if (open !== undefined) targetEnd.set(open, i)
    }
    i += 1
  }
  return { labelEnd, targetEnd }
}

const MAX_INLINE_SANITIZE_DEPTH = 8

function escapeLinkLabel(labelText: string, depth: number): string {
  if (depth >= MAX_INLINE_SANITIZE_DEPTH) {
    return labelText.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/!\[/g, '\\![')
  }
  return sanitizeInlineMarkdown(labelText, depth + 1)
}

function sanitizeInlineMarkdown(input: string, depth = 0): string {
  const codeRanges = findInlineCodeRanges(input)
  const { labelEnd, targetEnd } = buildInlinePairMaps(input, codeRanges)
  let out = ''
  let rangeIdx = 0
  let i = 0
  while (i < input.length) {
    while (rangeIdx < codeRanges.length && codeRanges[rangeIdx].end <= i) rangeIdx += 1
    if (rangeIdx < codeRanges.length && i >= codeRanges[rangeIdx].start) {
      const range = codeRanges[rangeIdx]
      out += input.slice(range.start, range.end)
      i = range.end
      rangeIdx += 1
      continue
    }
    const ch = input[i]
    if (ch === '\\' && i + 1 < input.length) {
      out += input.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '<') {
      out += '&lt;'
      i += 1
      continue
    }
    if (ch === '>') {
      out += '&gt;'
      i += 1
      continue
    }
    if (ch === '!' && input[i + 1] === '[') {
      out += '\\!'
      i += 1
      continue
    }
    if (ch === '[') {
      const labelClose = labelEnd.get(i)
      if (labelClose !== undefined && input[labelClose + 1] === '(') {
        const targetClose = targetEnd.get(labelClose + 1)
        if (targetClose !== undefined) {
          const labelText = input.slice(i + 1, labelClose)
          const rawTarget = input.slice(labelClose + 2, targetClose)
          const safeLabel = escapeLinkLabel(labelText, depth)
          if (isSafeExportLinkTarget(rawTarget)) {
            out += `[${safeLabel}${input.slice(labelClose, targetClose + 1)}`
          } else {
            out += `[${safeLabel}](#blocked-link)`
          }
          i = targetClose + 1
          continue
        }
      }
    }
    out += ch
    i += 1
  }
  return out
}

interface FenceMarker {
  char: string
  length: number
}

function matchFenceOpen(line: string): FenceMarker | null {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!m) return null
  if (m[1][0] === '`' && m[2].includes('`')) return null
  return { char: m[1][0], length: m[1].length }
}

function isFenceClose(line: string, fence: FenceMarker): boolean {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.length)
}

const REFERENCE_DEFINITION_PREFIX = '(?:[ \\t]{0,3}(?:>[ \\t]?|(?:[-+*]|\\d{1,9}[.)])[ \\t]+))*[ \\t]{0,3}'
const REFERENCE_DEFINITION_LABEL = String.raw`\[(?:\\.|[^\]\\\n])+\]:`
const REFERENCE_DEFINITION_RE = new RegExp(
  `^(${REFERENCE_DEFINITION_PREFIX})(${REFERENCE_DEFINITION_LABEL})([^\\n]*)`,
  'gm',
)

function escapeReferenceDefinitions(block: string): string {
  return block.replace(REFERENCE_DEFINITION_RE, (_full: string, prefix: string, label: string, rest: string) => {
    const destination = rest.trim()
    if (destination && !isSafeExportLinkTarget(destination)) {
      return `${prefix}\\${label} #blocked-link`
    }
    return `${prefix}\\${label}${rest}`
  })
}

function sanitizeUserMarkdown(raw: string): string {
  // Normalize CRLF and lone CR so link/ref scans never miss targets split by `\r`.
  const normalized = raw.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let textBuffer: string[] = []
  const flushText = () => {
    if (textBuffer.length === 0) return
    const block = textBuffer.join('\n')
    out.push(sanitizeInlineMarkdown(escapeReferenceDefinitions(block)))
    textBuffer = []
  }
  let i = 0
  while (i < lines.length) {
    const fence = matchFenceOpen(lines[i])
    if (!fence) {
      textBuffer.push(lines[i])
      i += 1
      continue
    }
    flushText()
    out.push(lines[i])
    i += 1
    while (i < lines.length) {
      const line = lines[i]
      out.push(line)
      i += 1
      if (isFenceClose(line, fence)) break
    }
  }
  flushText()
  return out.join('\n')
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

const ACTIVE_RUN_NOTE_TAG = '[本轮笔记]'
const REVIEW_NOTE_TAG = '[复盘补记]'
const NOTE_SECTION_TAG_SOURCE = `(^|\\n)\\[(本轮笔记|复盘补记)\\][ \\t]*`

function normalizeNoteForCompare(text: string): string {
  return text.replace(/\s+/g, '')
}

interface ParsedIndexedQuestionNote {
  firstNote: string
  review?: string
  hasRunTag: boolean
  hasReviewTag: boolean
}

/**
 * 应用内的题目索引笔记会把历史笔记与多轮「[本轮笔记]」「[复盘补记]」段
 * 以标签拼接。导出时结构化拆分全部标签段、清除内部标记并保留顺序，
 * 避免只取最后一个复盘段导致历史丢失、错位或标签泄漏。
 */
function splitIndexedQuestionNote(text: string): ParsedIndexedQuestionNote {
  const normalized = text.replace(/\r\n?/g, '\n').trim()
  if (!normalized.includes(ACTIVE_RUN_NOTE_TAG) && !normalized.includes(REVIEW_NOTE_TAG)) {
    return { firstNote: normalized, hasRunTag: false, hasReviewTag: false }
  }
  const tagRegex = new RegExp(NOTE_SECTION_TAG_SOURCE, 'g')
  const matches = Array.from(normalized.matchAll(tagRegex))
  if (matches.length === 0) {
    return { firstNote: normalized, hasRunTag: false, hasReviewTag: false }
  }
  const history = normalized.slice(0, matches[0].index ?? 0).trim()
  const runNotes: string[] = []
  const reviewNotes: string[] = []
  let hasRunTag = false
  let hasReviewTag = false
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]
    const tag = match[2]
    const contentStart = (match.index ?? 0) + match[0].length
    const contentEnd = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length
    const content = normalized.slice(contentStart, contentEnd).trim()
    if (tag === '复盘补记') {
      hasReviewTag = true
      if (content) reviewNotes.push(content)
    } else {
      hasRunTag = true
      if (content) runNotes.push(content)
    }
  }
  const firstNote = [history, ...runNotes].filter(Boolean).join('\n')
  if (!hasReviewTag) {
    return { firstNote, hasRunTag, hasReviewTag: false }
  }
  return {
    firstNote,
    review: reviewNotes.join('\n'),
    hasRunTag,
    hasReviewTag: true,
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

        const parsedFirst = splitIndexedQuestionNote(item.note.trim())
        const firstText = parsedFirst.firstNote
        const reviewFromFirst = parsedFirst.hasReviewTag ? (parsedFirst.review ?? '') : undefined
        const rawReview = item.reviewNote !== undefined ? item.reviewNote.trim() : reviewFromFirst
        const parsedReview = rawReview ? splitIndexedQuestionNote(rawReview) : null
        const reviewText = parsedReview
          ? [parsedReview.firstNote, parsedReview.hasReviewTag ? parsedReview.review : ''].filter(Boolean).join('\n')
          : (rawReview ?? '')
        const hasReviewRecord = item.reviewNote !== undefined || reviewFromFirst !== undefined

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
          const reviewAt =
            typeof item.reviewNoteUpdatedAt === 'number' && Number.isFinite(item.reviewNoteUpdatedAt)
              ? item.reviewNoteUpdatedAt
              : item.reviewNote === undefined &&
                  typeof item.noteUpdatedAt === 'number' &&
                  Number.isFinite(item.noteUpdatedAt)
                ? item.noteUpdatedAt
                : run.settledAt
          if (!entry.reviewNote || reviewAt >= entry.reviewNote.at) {
            entry.reviewNote = { text: reviewText, at: reviewAt }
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
        firstNote = parsed.firstNote
        if (parsed.hasReviewTag) {
          reviewNote = parsed.review || agg?.reviewNote?.text || ''
        } else if (
          reviewNote &&
          !parsed.hasRunTag &&
          normalizeNoteForCompare(firstNote) === normalizeNoteForCompare(reviewNote)
        ) {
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
      const isSubjective = q.type === 'short_answer'
      const statusLabel =
        st?.latestOutcome === 'wrong'
          ? isSubjective
            ? '未得分待修'
            : '错选待修'
          : st?.latestOutcome === 'omission'
            ? isSubjective
              ? '部分得分待修'
              : '少选待修'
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
        const scoreSourceLabel = item.q.scoreSource === 'estimated' ? ' · 估算配分' : ''
        lines.push(
          `##### ${item.q.sourceLabel}（${typeLabel} · ${item.q.maxScore ?? 4}分${scoreSourceLabel} · ${item.statusLabel}${starMark}）`,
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
