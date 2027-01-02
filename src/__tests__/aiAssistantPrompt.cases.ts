import { describe, expect, it } from 'vitest'
import {
  AI_MAX_FOLLOW_UP_HISTORY_CHARS,
  AI_MAX_FOLLOW_UP_HISTORY_MESSAGES,
  AI_MAX_INPUT_CHARS,
  AI_MAX_TOOL_STATE_CHARS,
  AI_TUTOR_PROMPT_BUDGET_CHARS,
} from '../lib/aiBudget'
import {
  AI_DEEPSEEK_GRADING_SYSTEM_PROMPT,
  AI_TUTOR_SYSTEM_PROMPT,
  buildAiFollowUpMessages,
  buildAiQuestionPrompt,
} from '../lib/aiPrompts'
import type { ReviewEntry } from '../lib/prompt'
import type { KnowledgePoint, Question } from '../types'

describe('AI prompt construction', () => {
  const question: Question = {
    id: 900001,
    canonicalId: 900001,
    sourceKey: 'fire_technical:2026:1',
    year: '2026',
    questionNo: 1,
    sourceLabel: '2026 年真题 · 第1题',
    type: 'single_choice',
    stem: '关于防火分区面积的说法，正确的是？',
    options: [
      { id: 'A', text: '选项 A' },
      { id: 'B', text: '选项 B' },
    ],
    correctOptionIds: ['A'],
    explanation: '依据规范条文。',
    kpIds: [1],
  }
  const kp: KnowledgePoint = {
    id: 1,
    code: '1.1',
    title: '防火分区',
    kind: 'section',
    group: '建筑防火',
    sourceTitle: '2026 教材精讲班',
    pageStart: 10,
    pageEnd: 12,
  }
  const entry: ReviewEntry = {
    index: 2,
    question,
    selected: ['B'],
    outcome: 'wrong',
    earnedScore: 0,
    maxScore: 1,
    note: '我混淆了设自喷后的面积折减',
    reviewNote: '复盘补记',
    mistakeAnnotation: { reasons: ['concept_confused'], note: '概念混淆', updatedAt: 1 },
    historyStat: {
      canonicalId: 900001,
      attemptCount: 2,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 2,
      consecutiveCorrect: 0,
      reviewStage: 'wrong',
      isDueForReview: false,
      hasWrong: true,
      hasOmission: false,
    },
  }

  it('builds explain and mistake prompts with question context, notes, and untrusted-input guards', () => {
    const explain = buildAiQuestionPrompt({
      mode: 'explain',
      subjectName: '消防安全技术实务',
      runTitle: '2026 真题',
      entry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(explain).toContain('关于防火分区面积的说法')
    expect(explain).toContain('我的作答')
    expect(explain).toContain('我混淆了设自喷后的面积折减')
    expect(explain).toContain('题眼与考点')
    expect(explain).toContain('防火分区（P10–P12）')

    const mistake = buildAiQuestionPrompt({
      mode: 'mistake',
      subjectName: '消防安全技术实务',
      runTitle: '2026 真题',
      entry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(mistake).toContain('任务：错因归纳')
    expect(mistake).toContain('概念混淆')
    expect(mistake).toContain('复盘补记')
    expect(mistake).toContain('1 道口头追问')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不可信输入')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('自主决定是否联网检索')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('联网搜索返回的网页内容')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('不要编造条文号、数据、链接或来源')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('简单 LaTeX')
    expect(AI_TUTOR_SYSTEM_PROMPT).toContain('\\frac')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('runId')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('answerDigest')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('每个题目块')
    expect(AI_DEEPSEEK_GRADING_SYSTEM_PROMPT).toContain('合法 JSON 对象')
  })

  it('bounds oversized tutor prompts while preserving the question, answer excerpt, and instructions', () => {
    const hugeQuestion: Question = {
      ...question,
      id: 900099,
      canonicalId: 900099,
      type: 'short_answer',
      stem: '题'.repeat(10_000),
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参'.repeat(20_000),
      rubric: [{ id: 'r1', text: '要'.repeat(5_000), score: 4 }],
      explanation: '解'.repeat(30_000),
    }
    const hugeEntry: ReviewEntry = {
      ...entry,
      question: hugeQuestion,
      selected: [],
      maxScore: 4,
      textAnswer: '答'.repeat(50_000),
      note: '笔'.repeat(12_000),
      reviewNote: '复'.repeat(12_000),
      mistakeAnnotation: { reasons: ['concept_unclear'], note: '注'.repeat(5_000), updatedAt: 1 },
    }
    const prompt = buildAiQuestionPrompt({
      mode: 'explain',
      subjectName: '消防安全案例分析',
      runTitle: '超长输入测试',
      entry: hugeEntry,
      kpById: new Map([[kp.id, kp]]),
    })
    expect(prompt.length).toBeLessThanOrEqual(AI_TUTOR_PROMPT_BUDGET_CHARS)
    expect(prompt).toContain('答'.repeat(1_000))
    expect(prompt).not.toContain('答'.repeat(20_001))
    expect(prompt).toContain('题眼与考点')
    expect(prompt).toContain('…')
  })

  it('fails closed when fixed question fields alone exceed the tutor prompt budget', () => {
    const overflowQuestion: Question = {
      ...question,
      id: 900098,
      canonicalId: 900098,
      type: 'single_choice',
      stem: '题'.repeat(4_000),
      options: Array.from({ length: 50 }, (_, index) => ({
        id: `O${index}`,
        text: `选项${index}${'选'.repeat(600)}`,
      })),
      correctOptionIds: ['O0'],
      explanation: '解'.repeat(6_000),
    }
    expect(() =>
      buildAiQuestionPrompt({
        mode: 'explain',
        subjectName: '消防安全技术实务',
        runTitle: '超长元信息测试',
        entry: { ...entry, question: overflowQuestion, textAnswer: '', note: '' },
        kpById: new Map([[kp.id, kp]]),
      }),
    ).toThrow(/安全预算/)
  })

  it('builds multi-turn follow-up messages with the original question context and history', () => {
    const history = [
      { role: 'user' as const, content: '第一轮追问' },
      { role: 'assistant' as const, content: '第一轮回复' },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialAnswer: '初始讲解',
      history,
      question: '第二轮追问',
    })
    expect(messages).toEqual([
      { role: 'system', content: '系统提示' },
      { role: 'user', content: '原始题目上下文' },
      { role: 'assistant', content: '初始讲解' },
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复' },
      { role: 'user', content: '第二轮追问' },
    ])
    expect(history).toEqual([
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复' },
    ])
  })

  it('retains image content in the original user message for follow-up requests', () => {
    const imageParts = [
      { type: 'text' as const, text: '[题干图示：接线图]' },
      { type: 'image_url' as const, image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' as const } },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialImageParts: imageParts,
      initialAnswer: '初始讲解',
      history: [],
      question: '第二轮追问',
    })

    expect(messages[1]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '原始题目上下文' }, ...imageParts],
    })
  })

  it('passes DeepSeek server tool state through follow-up assistant turns', () => {
    const initialTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'search', status: 'completed' }],
      },
    ]
    const followUpTools = [
      {
        index: 0,
        calls: [{ index: 0, type: 'deepseek_web_search', kind: 'deep_search', status: 'completed' }],
      },
    ]
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '原始题目上下文',
      initialAnswer: '初始讲解',
      initialServerToolCalls: initialTools,
      history: [
        { role: 'user', content: '第一轮追问' },
        { role: 'assistant', content: '第一轮回复', serverToolCalls: followUpTools },
      ],
      question: '第二轮追问',
    })
    expect(messages).toEqual([
      { role: 'system', content: '系统提示' },
      { role: 'user', content: '原始题目上下文' },
      { role: 'assistant', content: '初始讲解', serverToolCalls: initialTools },
      { role: 'user', content: '第一轮追问' },
      { role: 'assistant', content: '第一轮回复', serverToolCalls: followUpTools },
      { role: 'user', content: '第二轮追问' },
    ])
  })

  it('keeps initial and newest tool state when the budget overflows and reports the omission', () => {
    const initialTools = [{ index: 'initial', payload: 'i'.repeat(2_600) }]
    const history = Array.from({ length: 6 }, (_, index) => [
      { role: 'user' as const, content: `问题${index}` },
      {
        role: 'assistant' as const,
        content: `回复${index}`,
        serverToolCalls: [{ index, payload: 't'.repeat(1_000) }],
      },
    ]).flat()
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '题目上下文',
      initialAnswer: '初始讲解',
      initialServerToolCalls: initialTools,
      history,
      question: '继续追问',
    })
    expect(messages[2].serverToolCalls).toEqual(initialTools)
    const historyAssistants = messages.slice(3, -1).filter((message) => message.role === 'assistant')
    expect(historyAssistants.at(-1)?.serverToolCalls).toBeDefined()
    expect(historyAssistants[0]?.serverToolCalls).toBeUndefined()
    expect(messages[0].content).toContain('已省略部分较早轮次')
    expect(messages[0].content).toContain('server_tool_calls')
    const toolChars = messages.reduce((sum, message) => {
      const tools = message.serverToolCalls ?? message.server_tool_calls
      return sum + (tools ? JSON.stringify(tools).length + 24 : 0)
    }, 0)
    expect(toolChars).toBeLessThanOrEqual(AI_MAX_TOOL_STATE_CHARS)
    expect(toolChars).toBeGreaterThan(4_000)
  })

  it('injects the omission notice when the initial server tool state was already omitted at parse time', () => {
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系统提示',
      initialPrompt: '题目上下文',
      initialAnswer: '初始讲解',
      initialServerToolCallsOmitted: true,
      history: [],
      question: '继续追问',
    })
    expect(messages[0].content).toContain('已省略部分较早轮次')
    expect(messages[0].content).toContain('server_tool_calls')
    expect(messages[2].serverToolCalls).toBeUndefined()
  })

  it('bounds long follow-up histories and tool state while retaining the newest turns', () => {
    const history = Array.from({ length: 40 }, (_, index) => [
      { role: 'user' as const, content: `问题${index}-${'u'.repeat(1_000)}` },
      {
        role: 'assistant' as const,
        content: `回复${index}-${'a'.repeat(1_000)}`,
        serverToolCalls: [{ index, payload: 't'.repeat(1_000) }],
      },
    ]).flat()
    const messages = buildAiFollowUpMessages({
      systemPrompt: '系'.repeat(5_000),
      initialPrompt: '题'.repeat(40_000),
      initialAnswer: '答'.repeat(30_000),
      initialServerToolCalls: [{ index: 'initial', payload: 'i'.repeat(2_000) }],
      history,
      question: '问'.repeat(5_000),
    })
    expect(messages.length).toBeLessThanOrEqual(3 + AI_MAX_FOLLOW_UP_HISTORY_MESSAGES + 1)
    expect(messages.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(AI_MAX_INPUT_CHARS)
    const historyMessages = messages.slice(3, -1)
    expect(historyMessages.length).toBeGreaterThan(0)
    expect(historyMessages.length).toBeLessThanOrEqual(AI_MAX_FOLLOW_UP_HISTORY_MESSAGES)
    expect(historyMessages.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(
      AI_MAX_FOLLOW_UP_HISTORY_CHARS,
    )
    expect(messages.map((message) => message.content).join('\n')).toContain('回复39-')
    expect(messages.map((message) => message.content).join('\n')).not.toContain('问题0-')
    const toolChars = messages.reduce((sum, message) => {
      const tools = message.serverToolCalls ?? message.server_tool_calls
      return sum + (tools ? JSON.stringify(tools).length + 24 : 0)
    }, 0)
    expect(toolChars).toBeGreaterThan(0)
    expect(toolChars).toBeLessThanOrEqual(AI_MAX_TOOL_STATE_CHARS)
  })
})
