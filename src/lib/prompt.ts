import type {
  CanonicalQuestionStat,
  CaseMaterial,
  GradingStatus,
  KnowledgePoint,
  MistakeAnnotation,
  Question,
  QuestionOutcome,
  RubricHitState,
  SettledItem,
} from '../types'
import { AI_GRADING_PROMPT_BUDGET_CHARS, clipAiText } from './aiBudget'
import { formatMistakeAnnotation } from './mistakeAnnotations'
import { computeAnswerDigest } from './aiGradeBinding'
import { formatCorrectAnswer, getQuestionTypeLabel, normalizeOptionIds, stripDuplicateReferenceAnswer } from './scoring'
import type { DisplayedOption } from './shuffle'

export const DEFAULT_PROMPT_TEMPLATE = `请作为一级注册消防工程师备考导师帮我复盘以下客观题：
1. 先逐题核查我的作答、只读的首次提交笔记、复盘补记与错因标注，指出哪里判断对了、哪里存在概念混淆、规范数值记错或漏看否定词。
2. 对错选或少选的选项，结合现行消防规范与题干设问说明为什么选/不选（尽量精炼，直击考点）。
3. 如果某题有「题源/争议提示」，请优先核实原规范条文，明确提醒我不要被有瑕疵的解析误导。
4. 最后给我 2–3 条最关键的记忆抓手，并用 1 道口头追问检验我是否真的理解。`

export interface PromptPreset {
  id: 'default' | 'case_grading' | 'compare_table' | 'cross_subject' | 'mnemonics'
  label: string
  description: string
  text: string
}

export const PROMPT_PRESETS: readonly PromptPreset[] = [
  {
    id: 'default',
    label: '错题深度拆解',
    description: '逐题核查作答理由、规范条文与追问检验',
    text: DEFAULT_PROMPT_TEMPLATE,
  },
  {
    id: 'compare_table',
    label: '规范数值对比表',
    description: '横向整理同类场所的间距、耐火与参数差异',
    text: `请作为一级注册消防工程师备考导师，将以下真题按「核心规范与考点」做横向对比分析：
1. 先用一张 Markdown 对比表列出各题涉及的建筑分类、参数数值、规范条款及适用边界。
2. 指出题目之间最容易混淆的干扰条件（如甲乙类、高层/单多层、设置自喷折减等）。
3. 核查我已写的作答和笔记是否有误解，并总结 2–3 条考场一眼辨析的判断口诀。`,
  },
  {
    id: 'cross_subject',
    label: '实务+综合联动',
    description: '打通设计参数（实务）与现场检查验收（综合）',
    text: `请作为一级注册消防工程师三科联合导师帮我做「实务设计 + 综合检查 + 案例应用」联动复盘：
1. 指出每道题在《技术实务》（设计要求）与《综合能力》（安装验收、周期检查、维保判定）中分别怎么考。
2. 如果选项存在现行规范更新或施工现场常见违章陷阱，请逐项点明。
3. 最后结合《案例分析》主观题采分点，给我 1–2 个可能出现的小问演练思路。`,
  },
  {
    id: 'mnemonics',
    label: '考前口诀速记',
    description: '提炼高频数字口诀与易混选项排除抓手',
    text: `请帮我用极简应试节奏快速消化以下消防真题：
1. 每题只用 2–3 句话点透「题眼」和「错项为什么错」（重点标注否定词和偷换概念）。
2. 把需要死记硬背的规范数字提炼成朗朗上口的顺口溜或对比锚点。
3. 给出多选题「宁可少选稳拿 0.5 分、绝不盲目错选丢 2 分」的保底排除策略。`,
  },
  {
    id: 'case_grading',
    label: '案例主观题判分（JSON）',
    description: '按评分要点 0/0.5/1 逐条判分，输出可一键回填的 JSON',
    text: `请作为一级注册消防工程师《案例分析》阅卷老师，对照每道主观题的「评分要点（r1, r2...）」为我的作答严格判分：
1. 每条要点仅可给 0（未命中）、0.5（答对一半或表述不完整）、1（准确命中核心规范/数值/结论）。
2. 先给出简要文字点评，指出遗漏的关键规范数值与得分技巧。
3. **最后必须附带一个合法的 \`\`\`json 代码块**，严格使用下方格式（questionId 与要点 id 必须与题目完全一致，comment 为纯文本且不超过 200 字），以便我一键回填至 LearnLoop：
4. **回执防误贴绑定（必须逐字保留）**：顶层 \`runId\` 必须原样复制题目块/元信息中的本轮 runId；每个评分对象的 \`answerDigest\` 必须原样复制该题块中的 answerDigest。不得省略、改写或猜测这两个字段，否则回执会被拒绝。
\`\`\`json
{
  "runId": "本轮 runId（原样复制）",
  "grades": [
    {
      "questionId": 910025,
      "answerDigest": "该题 answerDigest（原样复制）",
      "rubricScores": { "r1": 1, "r2": 0.5, "r3": 0 },
      "comment": "简要点评命中点与失分点"
    }
  ]
}
\`\`\``,
  },
] as const

export interface ReviewEntry {
  index: number
  question: Question
  selected: string[]
  correctOptionIds?: string[]
  acceptedAnswerSets?: string[][]
  outcome: QuestionOutcome
  earnedScore: number
  maxScore: number
  textAnswer?: string
  answerDigest?: string
  gradingStatus?: GradingStatus
  rubricScores?: Record<string, RubricHitState>
  manualScoreOverride?: number
  aiComment?: string
  note: string
  reviewNote?: string
  mistakeAnnotation?: MistakeAnnotation
  flagged?: boolean
  historyStat?: CanonicalQuestionStat
  displayedOptions?: DisplayedOption[]
}

/**
 * Builds a ReviewEntry from a settled item, preserving the settlement-time
 * answer snapshot while optionally overlaying the live reviewNote draft.
 */
export function buildSettledReviewEntry(params: {
  index: number
  question: Question
  item: SettledItem
  liveReviewNote?: string
  historyStat?: CanonicalQuestionStat
  displayedOptions?: DisplayedOption[]
}): ReviewEntry {
  const { index, question, item, liveReviewNote, historyStat, displayedOptions } = params
  const resolvedReviewNote = liveReviewNote !== undefined ? liveReviewNote : item.reviewNote
  return {
    index,
    question,
    selected: item.selected,
    correctOptionIds: item.correctOptionIds,
    ...(item.acceptedAnswerSets ? { acceptedAnswerSets: item.acceptedAnswerSets } : {}),
    outcome: item.outcome,
    earnedScore: item.earnedScore,
    maxScore: item.maxScore,
    ...(item.textAnswer !== undefined ? { textAnswer: item.textAnswer } : {}),
    ...(item.gradingStatus !== undefined ? { gradingStatus: item.gradingStatus } : {}),
    ...(item.rubricScores ? { rubricScores: item.rubricScores } : {}),
    ...(item.manualScoreOverride !== undefined ? { manualScoreOverride: item.manualScoreOverride } : {}),
    ...(item.aiComment ? { aiComment: item.aiComment } : {}),
    note: item.note,
    ...(resolvedReviewNote !== undefined ? { reviewNote: resolvedReviewNote } : {}),
    ...(item.mistakeAnnotation ? { mistakeAnnotation: item.mistakeAnnotation } : {}),
    flagged: Boolean(item.flagged),
    historyStat,
    ...(displayedOptions ? { displayedOptions } : {}),
  }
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

function formatKpLine(kp: KnowledgePoint, lectureRef?: Question['lectureRef']): string {
  const pages =
    kp.pageStart !== null
      ? kp.pageEnd && kp.pageEnd !== kp.pageStart
        ? `P${kp.pageStart}–P${kp.pageEnd}`
        : `P${kp.pageStart}`
      : ''
  const anchor =
    lectureRef && lectureRef.kpId === kp.id
      ? `定位 P${lectureRef.page}${lectureRef.sectionTitle && lectureRef.sectionTitle !== '本讲要点' ? `「${lectureRef.sectionTitle}」` : ''}`
      : ''
  const metaParts = [pages, anchor].filter(Boolean)
  const metaSuffix = metaParts.length > 0 ? `（${metaParts.join(' · ')}）` : ''
  const source = kp.sourceTitle?.trim() ? `[${kp.sourceTitle.trim()}] ` : ''
  return `${source}${kp.title}${metaSuffix}`
}

const AI_QUESTION_FIELD_LIMITS = {
  stem: 4_000,
  option: 600,
  rubric: 800,
  referenceAnswer: 5_000,
  explanation: 6_000,
  noticeDetail: 600,
} as const

const AI_USER_FIELD_LIMITS = {
  answer: 20_000,
  note: 8_000,
  reviewNote: 8_000,
  mistakeNote: 2_000,
} as const

function clipQuestionForAi(question: Question): Question {
  return {
    ...question,
    stem: clipAiText(question.stem, AI_QUESTION_FIELD_LIMITS.stem),
    options: question.options.map((option) => ({
      ...option,
      text: clipAiText(option.text, AI_QUESTION_FIELD_LIMITS.option),
    })),
    ...(question.referenceAnswer !== undefined
      ? { referenceAnswer: clipAiText(question.referenceAnswer, AI_QUESTION_FIELD_LIMITS.referenceAnswer) }
      : {}),
    ...(question.rubric
      ? {
          rubric: question.rubric.map((item) => ({
            ...item,
            text: clipAiText(item.text, AI_QUESTION_FIELD_LIMITS.rubric),
          })),
        }
      : {}),
    explanation: clipAiText(question.explanation, AI_QUESTION_FIELD_LIMITS.explanation),
    ...(question.notice
      ? {
          notice: {
            ...question.notice,
            detail: clipAiText(question.notice.detail, AI_QUESTION_FIELD_LIMITS.noticeDetail),
          },
        }
      : {}),
  }
}

export function clipCaseMaterialForAi(material: CaseMaterial): CaseMaterial {
  return {
    ...material,
    content: clipAiText(material.content, 5_000),
    ...(material.imageAltTexts
      ? { imageAltTexts: material.imageAltTexts.slice(0, 8).map((text) => clipAiText(text, 300)) }
      : {}),
  }
}

/**
 * Applies per-field safety caps, then proportionally shares a per-question user-content budget
 * between the submitted answer, notes, review notes, and mistake annotation.
 */
export function fitReviewEntryForAi(entry: ReviewEntry, userBudget: number, prioritizeAnswer = false): ReviewEntry {
  const question = clipQuestionForAi(entry.question)
  const rawAnswer = entry.textAnswer ?? ''
  const rawNote = entry.note
  const rawReviewNote = entry.reviewNote ?? ''
  const rawMistakeNote = entry.mistakeAnnotation?.note ?? ''
  const desired = [
    clipAiText(rawAnswer, AI_USER_FIELD_LIMITS.answer).length,
    clipAiText(rawNote, AI_USER_FIELD_LIMITS.note).length,
    clipAiText(rawReviewNote, AI_USER_FIELD_LIMITS.reviewNote).length,
    clipAiText(rawMistakeNote, AI_USER_FIELD_LIMITS.mistakeNote).length,
  ]
  const desiredTotal = desired.reduce((sum, value) => sum + value, 0)
  const budget = Math.max(0, Math.floor(userBudget))
  let limits: number[]
  if (desiredTotal <= budget) {
    limits = desired
  } else if (prioritizeAnswer) {
    const answerLimit = Math.min(desired[0], budget)
    const remaining = Math.max(0, budget - answerLimit)
    const noteDesired = desired.slice(1)
    const noteTotal = noteDesired.reduce((sum, value) => sum + value, 0)
    const noteLimits =
      noteTotal <= remaining ? noteDesired : noteDesired.map((value) => Math.floor((value * remaining) / noteTotal))
    limits = [answerLimit, ...noteLimits]
  } else {
    limits = desired.map((value) => Math.floor((value * budget) / desiredTotal))
  }

  const fitted: ReviewEntry = { ...entry, question }
  if (entry.textAnswer !== undefined) fitted.textAnswer = clipAiText(rawAnswer, limits[0])
  if (entry.answerDigest !== undefined) {
    fitted.answerDigest = entry.answerDigest
  } else if (entry.question.type === 'short_answer') {
    // Always bind the digest to the exact text rendered in the prompt. Grading
    // prompts refuse truncated answers, so this matches the full submitted answer.
    fitted.answerDigest = computeAnswerDigest(fitted.textAnswer)
  }
  fitted.note = clipAiText(rawNote, limits[1])
  if (entry.reviewNote !== undefined) fitted.reviewNote = clipAiText(rawReviewNote, limits[2])
  if (entry.mistakeAnnotation) {
    fitted.mistakeAnnotation = {
      ...entry.mistakeAnnotation,
      note: clipAiText(rawMistakeNote, limits[3]),
    }
  }
  return fitted
}

export function formatSingleQuestionBlock(
  entry: ReviewEntry,
  kpById: Map<number, KnowledgePoint>,
  gradingRunId?: string,
): string {
  const {
    question,
    selected,
    outcome,
    earnedScore,
    maxScore,
    note,
    reviewNote,
    mistakeAnnotation,
    index,
    flagged,
    historyStat,
    displayedOptions,
  } = entry
  const typeLabel = getQuestionTypeLabel(question.type)
  const lines: string[] = []
  if (question.type === 'short_answer') {
    const statusText =
      entry.gradingStatus === 'pending'
        ? '待自评'
        : entry.gradingStatus === 'ai_assisted'
          ? `AI 辅助评分（${earnedScore}/${maxScore}分）`
          : entry.gradingStatus === 'self'
            ? `已自评（${earnedScore}/${maxScore}分）`
            : `${earnedScore}/${maxScore}分`
    const trimmedAns = entry.textAnswer?.trim() ?? ''
    lines.push(
      `### 第 ${index + 1} 题｜${question.sourceLabel}（${typeLabel} · ${maxScore}分 · questionId: ${question.id}）`,
      '',
      `**设问**：${question.stem}`,
      '',
      trimmedAns
        ? `- **我的作答**：\n${trimmedAns
            .split(/\r?\n/)
            .map((l) => `  > ${l}`)
            .join('\n')}`
        : '- **我的作答**：（未填写文字作答）',
      `- **当前评分状态**：${statusText}`,
    )
    if (gradingRunId) {
      lines.push(
        `- **判分回执绑定**：runId：\`${gradingRunId}\`；answerDigest：\`${entry.answerDigest ?? computeAnswerDigest(entry.textAnswer)}\``,
      )
    }
    if (question.rubric && question.rubric.length > 0) {
      lines.push('- **评分要点（用于 0 / 0.5 / 1 判分）**：')
      for (const r of question.rubric) {
        const hit = entry.rubricScores?.[r.id]
        const hitLabel =
          hit === 1 ? ' [当前: 1 命中]' : hit === 0.5 ? ' [当前: 0.5 半对]' : hit === 0 ? ' [当前: 0 未中]' : ''
        lines.push(`  - \`${r.id}\`（${r.score}分）：${r.text}${hitLabel}`)
      }
    }
    if (question.referenceAnswer?.trim()) {
      lines.push(`- **参考答案**：${question.referenceAnswer.trim()}`)
    }
  } else {
    const userAns = normalizeOptionIds(selected).join('') || '未选'
    const hasSnapshotAnswer = Boolean(entry.correctOptionIds && entry.correctOptionIds.length > 0)
    const effectiveCorrectIds = hasSnapshotAnswer ? entry.correctOptionIds! : question.correctOptionIds
    const effectiveAcceptedSets = hasSnapshotAnswer ? entry.acceptedAnswerSets : question.acceptedAnswerSets
    const correctAns = formatCorrectAnswer(effectiveCorrectIds, effectiveAcceptedSets)
    const currentBankAns = formatCorrectAnswer(question.correctOptionIds, question.acceptedAnswerSets)
    const answerLine =
      hasSnapshotAnswer && currentBankAns && currentBankAns !== correctAns
        ? `- **参考答案**：${correctAns}（交卷时快照；当前题库已更新为：${currentBankAns}）`
        : `- **参考答案**：${correctAns}`
    lines.push(
      `### 第 ${index + 1} 题｜${question.sourceLabel}（${typeLabel}）`,
      '',
      `**题干**：${question.stem}`,
      '',
      ...question.options.map((o) => `- **${o.id}.** ${o.text}`),
      '',
      `- **我的作答**：${userAns}（${outcomeText(outcome, earnedScore, maxScore)}）`,
      answerLine,
    )
  }

  if (flagged) {
    lines.push('- **🚩 本题标记**：存疑待复查')
  }

  if (historyStat && historyStat.attemptCount > 0) {
    const omissionPart = historyStat.omissionCount > 0 ? ` · 少选 ${historyStat.omissionCount} 次` : ''
    lines.push(
      `- **历史战绩**：累计作答 ${historyStat.attemptCount} 次（全对 ${historyStat.correctCount} 次${omissionPart} · 错选 ${historyStat.wrongCount} 次）`,
    )
  }

  const isShuffled = displayedOptions && displayedOptions.some((d) => d.displayLetter !== d.originalId)
  if (isShuffled) {
    const mapText = displayedOptions.map((d) => `${d.displayLetter}=原${d.originalId}`).join('、')
    lines.push(
      `- **选项洗牌对照**：作答时界面显示 ${mapText}（上方选项与作答已还原为原卷字母，下方笔记中的字母可能对应界面显示序号）`,
    )
  }

  const trimmedNote = note.trim()
  if (trimmedNote) {
    const quotedNote = trimmedNote
      .split(/\r?\n/)
      .map((line) => `  > ${line}`)
      .join('\n')
    lines.push(`- **首次提交笔记（只读）**：\n${quotedNote}`)
  } else {
    lines.push(`- **首次提交笔记（只读）**：（未填写）`)
  }

  const trimmedReviewNote = reviewNote?.trim()
  if (trimmedReviewNote) {
    const quotedReviewNote = trimmedReviewNote
      .split(/\r?\n/)
      .map((line) => `  > ${line}`)
      .join('\n')
    lines.push(`- **复盘补记**：\n${quotedReviewNote}`)
  }

  if (mistakeAnnotation) {
    const annotationText = formatMistakeAnnotation(mistakeAnnotation).trim()
    if (annotationText) {
      const indentedAnnotation = annotationText
        .split(/\r?\n/)
        .map((line, idx) => (idx === 0 ? line : `  ${line}`))
        .join('\n')
      lines.push(`- **错因标注**：${indentedAnnotation}`)
    }
  }

  if (question.notice) {
    lines.push(`- **⚠️ ${question.notice.label}**：${question.notice.detail}`)
  }

  const kpNames = Array.from(new Set(question.kpIds))
    .map((id) => kpById.get(id))
    .filter((k): k is KnowledgePoint => Boolean(k))
    .map((kp) => formatKpLine(kp, question.lectureRef))

  if (kpNames.length > 0) {
    lines.push(`- **对应讲义考点**：${kpNames.join('；')}`)
  }

  const imageCount = question.explanationImagePaths?.length ?? 0
  const imageNote = imageCount > 0 ? `（注：本题原卷解析附带 ${imageCount} 张解析图示/对照表，请结合原卷图示核对）` : ''
  const cleanExplanation =
    question.type === 'short_answer'
      ? stripDuplicateReferenceAnswer(question.referenceAnswer, question.explanation)
      : question.explanation.trim()
  if (cleanExplanation) {
    lines.push('', `**参考解析**：${cleanExplanation}${imageNote}`)
  } else if (imageNote) {
    lines.push('', `**参考解析**：${imageNote}`)
  }

  return lines.join('\n')
}

export function formatCaseMaterialBlock(mat: CaseMaterial): string {
  const imgNote =
    mat.imageAltTexts && mat.imageAltTexts.length > 0 ? `\n\n> 附带图示：${mat.imageAltTexts.join('；')}` : ''
  return `## 案例背景｜${mat.year}年 ${mat.title}\n\n${mat.content}${imgNote}`
}

export function buildReviewPrompt(options: {
  subjectName: string
  runTitle: string
  entries: ReviewEntry[]
  kpById: Map<number, KnowledgePoint>
  caseMaterials?: readonly CaseMaterial[]
  template?: string
  scopeLabel?: string
  entryCount?: number
  gradingRunId?: string
}): string {
  const header = (options.template?.trim() || DEFAULT_PROMPT_TEMPLATE).trim()
  const trimmedScope = options.scopeLabel?.trim()
  const entryCount = Math.max(options.entries.length, options.entryCount ?? 0)
  let scopeNote: string
  if (!trimmedScope) {
    scopeNote = `（共 ${entryCount} 题）`
  } else if (/（共\s*\d+\s*题）/.test(trimmedScope) || /^全部\s*\d+\s*题$/.test(trimmedScope)) {
    scopeNote = `｜${trimmedScope}`
  } else {
    scopeNote = `（${trimmedScope}，共 ${entryCount} 题）`
  }
  const gradingMeta = options.gradingRunId ? `｜判分回执 runId：\`${options.gradingRunId}\`` : ''
  const meta = `> 科目：${options.subjectName}｜来源：${options.runTitle}${scopeNote}${gradingMeta}`
  const caseMaterials = (options.caseMaterials ?? []).map(clipCaseMaterialForAi)
  const caseById = new Map<string, CaseMaterial>(caseMaterials.map((cm) => [cm.id, cm]))

  const render = (entries: ReviewEntry[]): string => {
    const emittedCaseIds = new Set<string>()
    const blocks: string[] = []
    for (const entry of entries) {
      const cid = entry.question.caseId
      if (cid && !emittedCaseIds.has(cid)) {
        const mat = caseById.get(cid)
        if (mat) {
          emittedCaseIds.add(cid)
          blocks.push(formatCaseMaterialBlock(mat))
        }
      }
      blocks.push(formatSingleQuestionBlock(entry, options.kpById, options.gradingRunId))
    }
    const body = blocks.join('\n\n---\n\n')
    return `${header}\n\n${meta}\n\n${body}\n`
  }

  const prioritizeAnswer = Boolean(options.gradingRunId)
  const basePrompt = render(options.entries.map((entry) => fitReviewEntryForAi(entry, 0, prioritizeAnswer)))
  const entryCountForBudget = Math.max(1, options.entries.length)
  const availableUserChars = Math.max(
    0,
    AI_GRADING_PROMPT_BUDGET_CHARS - basePrompt.length - options.entries.length * 120,
  )
  let perEntryBudget = Math.floor(availableUserChars / entryCountForBudget)
  let lastFitted = options.entries.map((entry) => fitReviewEntryForAi(entry, perEntryBudget, prioritizeAnswer))
  let prompt = render(lastFitted)

  // Guard against formatting overhead (labels/indentation) when several large fields are filled.
  while (prompt.length > AI_GRADING_PROMPT_BUDGET_CHARS && perEntryBudget > 0) {
    const excess = prompt.length - AI_GRADING_PROMPT_BUDGET_CHARS
    perEntryBudget = Math.max(0, perEntryBudget - Math.ceil(excess / entryCountForBudget) - 16)
    lastFitted = options.entries.map((entry) => fitReviewEntryForAi(entry, perEntryBudget, prioritizeAnswer))
    prompt = render(lastFitted)
  }

  if (prompt.length > AI_GRADING_PROMPT_BUDGET_CHARS) {
    throw new Error(
      `本次批改的题目或案例背景过长（提示词 ${prompt.length} 字，已超出 ${AI_GRADING_PROMPT_BUDGET_CHARS} 字安全预算），请减少本次批改题目后重试。`,
    )
  }

  if (options.gradingRunId) {
    for (let i = 0; i < options.entries.length; i += 1) {
      const original = options.entries[i]
      if (original.question.type !== 'short_answer') continue
      const origAnswer = original.textAnswer ?? ''
      if (!origAnswer.trim()) continue
      const fittedAnswer = lastFitted[i]?.textAnswer ?? ''
      // The receipt digest binds the full submitted answer, so grading must never
      // see a clipped version of it. Reject any change to the answer text instead
      // of silently letting the model grade only a prefix.
      if (fittedAnswer !== origAnswer) {
        throw new Error(
          `第 ${original.index + 1} 题的作答因批改提示词总长度超限被截断（原 ${origAnswer.trim().length} 字，保留 ${fittedAnswer.trim().length} 字），为避免批改不完整或误判，请减少本次批改题目或精简笔记后再试。`,
        )
      }
    }
  }
  return prompt
}
