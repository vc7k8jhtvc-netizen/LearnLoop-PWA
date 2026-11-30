import type { KnowledgePoint, Question, QuestionOutcome } from '../types'
import { formatCorrectAnswer, normalizeOptionIds } from './scoring'
import type { DisplayedOption } from './shuffle'

export const DEFAULT_PROMPT_TEMPLATE = `请作为一级注册消防工程师备考导师帮我复盘以下客观题：
1. 先逐题核查我的作答和「我的理由」，指出哪里判断对了、哪里存在概念混淆、规范数值记错或漏看否定词。
2. 对错选或少选的选项，结合现行消防规范与题干设问说明为什么选/不选（尽量精炼，直击考点）。
3. 如果某题有「题源/争议提示」，请优先核实原规范条文，明确提醒我不要被有瑕疵的解析误导。
4. 最后给我 2–3 条最关键的记忆抓手，并用 1 道口头追问检验我是否真的理解。`

export interface ReviewEntry {
  index: number
  question: Question
  selected: string[]
  outcome: QuestionOutcome
  earnedScore: number
  maxScore: number
  note: string
  displayedOptions?: DisplayedOption[]
}

function outcomeText(outcome: QuestionOutcome, earnedScore: number, maxScore: number): string {
  switch (outcome) {
    case 'correct':
      return `正确（${earnedScore}/${maxScore}分）`
    case 'omission':
      return `少选（${earnedScore}/${maxScore}分）`
    case 'wrong':
      return `错选（0/${maxScore}分）`
    case 'skipped':
      return `未作答（0/${maxScore}分）`
  }
}

function formatKpLine(kp: KnowledgePoint): string {
  const pages =
    kp.pageStart !== null
      ? kp.pageEnd && kp.pageEnd !== kp.pageStart
        ? `（P${kp.pageStart}–P${kp.pageEnd}）`
        : `（P${kp.pageStart}）`
      : ''
  const source = kp.sourceTitle?.trim() ? `[${kp.sourceTitle.trim()}] ` : ''
  return `${source}${kp.title}${pages}`
}

export function formatSingleQuestionBlock(
  entry: ReviewEntry,
  kpById: Map<number, KnowledgePoint>,
): string {
  const { question, selected, outcome, earnedScore, maxScore, note, index, displayedOptions } = entry
  const typeLabel = question.type === 'multiple_choice' ? '多选题' : '单选题'
  const userAns = normalizeOptionIds(selected).join('') || '未选'
  const correctAns = formatCorrectAnswer(question.correctOptionIds, question.acceptedAnswerSets)

  const lines: string[] = [
    `### 第 ${index + 1} 题｜${question.sourceLabel}（${typeLabel}）`,
    '',
    `**题干**：${question.stem}`,
    '',
    ...question.options.map((o) => `- **${o.id}.** ${o.text}`),
    '',
    `- **我的作答**：${userAns}（${outcomeText(outcome, earnedScore, maxScore)}）`,
    `- **参考答案**：${correctAns}`,
  ]

  const isShuffled =
    displayedOptions &&
    displayedOptions.some((d) => d.displayLetter !== d.originalId)
  if (isShuffled) {
    const mapText = displayedOptions
      .map((d) => `${d.displayLetter}=原${d.originalId}`)
      .join('、')
    lines.push(
      `- **选项洗牌对照**：作答时界面显示 ${mapText}（上方选项与作答已还原为原卷字母，下方笔记中的字母可能对应界面显示序号）`,
    )
  }

  const trimmedNote = note.trim()
  if (trimmedNote) {
    const quotedNote = trimmedNote
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n')
    lines.push(`- **我的理由 / 笔记**：\n${quotedNote}`)
  } else {
    lines.push(`- **我的理由 / 笔记**：（未填写）`)
  }

  if (question.notice) {
    lines.push(`- **⚠️ ${question.notice.label}**：${question.notice.detail}`)
  }

  const kpNames = Array.from(new Set(question.kpIds))
    .map((id) => kpById.get(id))
    .filter((k): k is KnowledgePoint => Boolean(k))
    .map(formatKpLine)

  if (kpNames.length > 0) {
    lines.push(`- **对应讲义考点**：${kpNames.join('；')}`)
  }

  if (question.explanation.trim()) {
    lines.push('', `**参考解析**：${question.explanation.trim()}`)
  }

  return lines.join('\n')
}

export function buildReviewPrompt(options: {
  subjectName: string
  runTitle: string
  entries: ReviewEntry[]
  kpById: Map<number, KnowledgePoint>
  template?: string
  scopeLabel?: string
}): string {
  const header = (options.template?.trim() || DEFAULT_PROMPT_TEMPLATE).trim()
  const scopeNote = options.scopeLabel ? `（${options.scopeLabel}，共 ${options.entries.length} 题）` : `（共 ${options.entries.length} 题）`
  const meta = `> 科目：${options.subjectName}｜来源：${options.runTitle}${scopeNote}`
  const body = options.entries
    .map((entry) => formatSingleQuestionBlock(entry, options.kpById))
    .join('\n\n---\n\n')

  return `${header}\n\n${meta}\n\n${body}\n`
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to legacy execCommand fallback for iOS Safari edge cases
  }

  let textarea: HTMLTextAreaElement | null = null
  try {
    textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea?.remove()
  }
}
