import './helpers/aiAssistantIdbMock'
import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExplanationText } from '../components/ExplanationText'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import { EMPTY_ANSWER_DIGEST, computeAnswerDigest, type AiGradeBinding } from '../lib/aiGradeBinding'
import { buildAiGradingSchemaSnippet, parseAiGradePayload } from '../lib/aiGradeImport'
import { AI_DEEPSEEK_GRADING_USER_TEMPLATE } from '../lib/aiPrompts'
import { copyTextToClipboard } from '../lib/clipboard'
import type { Question } from '../types'
import { flushMicrotasks, installMiniDom, MiniEvent, renderComponent } from './helpers/miniDom'
import { flushAllMicrotasks } from './helpers/aiAssistantTestSupport'

function makeSubjective(id: number, rubricIds: readonly string[] = ['r1', 'r2']): Question {
  return {
    id,
    canonicalId: id,
    sourceKey: `fire_case:2026:${id}`,
    year: '2026',
    questionNo: id % 100,
    sourceLabel: `2026年真题 · 第${id % 100}问`,
    type: 'short_answer',
    maxScore: rubricIds.length * 2,
    stem: '简述防火分区要求。',
    options: [],
    correctOptionIds: [],
    referenceAnswer: '参考',
    rubric: rubricIds.map((rubricId) => ({ id: rubricId, text: `要点${rubricId}`, score: 2 })),
    explanation: '依据规范。',
    kpIds: [],
  }
}

function makeObjective(id: number): Question {
  return {
    ...makeSubjective(id, ['r1']),
    type: 'single_choice',
    options: [
      { id: 'A', text: 'A' },
      { id: 'B', text: 'B' },
    ],
    correctOptionIds: ['A'],
  }
}

describe('AI grading receipt audit regressions', () => {
  const q1 = makeSubjective(910025)
  const q2 = makeSubjective(910026)
  const answer1 = '1. 防火分区面积超限。'
  const answer2 = '2. 疏散距离超限。'
  const binding: AiGradeBinding = {
    runId: 'run-audit',
    answerDigests: new Map([
      [q1.id, computeAnswerDigest(answer1)],
      [q2.id, computeAnswerDigest(answer2)],
    ]),
  }
  const grade = (qid: number, digest: string | undefined, comment = '命中要点') => ({
    questionId: qid,
    ...(digest !== undefined ? { answerDigest: digest } : {}),
    rubricScores: { r1: 1, r2: 0.5 },
    comment,
  })

  it('rejects template/schema echoes even when runId and answerDigest are concrete', () => {
    const schema = buildAiGradingSchemaSnippet([q1, q2], binding)
    const schemaRes = parseAiGradePayload(schema, [q1, q2], binding)
    expect(schemaRes.items).toEqual([])
    expect(schemaRes.errors.join(' ')).toMatch(/模板|示例/)

    const promptRes = parseAiGradePayload(AI_DEEPSEEK_GRADING_USER_TEMPLATE, [q1, q2], binding)
    expect(promptRes.items).toEqual([])
    expect(promptRes.errors.join(' ')).toMatch(/模板|示例/)

    const singlePlaceholder = JSON.stringify({
      runId: binding.runId,
      grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, '简述命中点与遗漏点（纯文本，<=200字）')],
    })
    const singleRes = parseAiGradePayload(singlePlaceholder, [q1, q2], binding)
    expect(singleRes.items).toEqual([])
    expect(singleRes.errors.join(' ')).toMatch(/模板|示例/)
  })

  it('accepts the plausible sample comment on a concrete receipt and preserves curly quotes inside values', () => {
    const sampleRes = parseAiGradePayload(
      JSON.stringify({
        runId: binding.runId,
        grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, '命中点与遗漏点')],
      }),
      [q1],
      binding,
    )
    expect(sampleRes.errors).toEqual([])
    expect(sampleRes.items[0]).toMatchObject({ questionId: q1.id, comment: '命中点与遗漏点' })

    const smartQuotePayload =
      '{“runId”: “' +
      binding.runId +
      '”, “grades”: [{“questionId”: ' +
      q1.id +
      ', “answerDigest”: “' +
      binding.answerDigests.get(q1.id)! +
      '”, “rubricScores”: {“r1”: 1, “r2”: 0.5}, “comment”: “所谓“命中”即可”,}]}'
    const smartQuoteRes = parseAiGradePayload(smartQuotePayload, [q1], binding)
    expect(smartQuoteRes.errors).toEqual([])
    expect(smartQuoteRes.items[0]?.comment).toBe('所谓“命中”即可')
  })

  it('prefers the complete binding receipt over a later partial receipt', () => {
    const complete = {
      runId: binding.runId,
      grades: [
        grade(q1.id, binding.answerDigests.get(q1.id)!, '完整1'),
        grade(q2.id, binding.answerDigests.get(q2.id)!, '完整2'),
      ],
    }
    const partial = {
      runId: binding.runId,
      grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, '部分1')],
    }
    const noisy = ['```json', JSON.stringify(complete), '```', '```json', JSON.stringify(partial), '```'].join('\n')
    const res = parseAiGradePayload(noisy, [q1, q2], binding)
    expect(res.errors).toEqual([])
    expect(res.items.map((item) => item.questionId).sort()).toEqual([q1.id, q2.id])
    expect(res.items.find((item) => item.questionId === q1.id)?.comment).toBe('完整1')
    expect(res.items.find((item) => item.questionId === q2.id)?.comment).toBe('完整2')
  })

  it('prefers a valid partial binding receipt over a covering template echo', () => {
    const schemaEcho = buildAiGradingSchemaSnippet([q1, q2], binding)
    const validPartial = JSON.stringify({
      runId: binding.runId,
      grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, '真实部分回执')],
    })
    const res = parseAiGradePayload(`${schemaEcho}\n\n${validPartial}`, [q1, q2], binding)
    expect(res.errors).toEqual([])
    expect(res.items).toHaveLength(1)
    expect(res.items[0]).toMatchObject({ questionId: q1.id, comment: '真实部分回执' })
  })

  it('does not let many later partial receipts evict an earlier complete receipt', () => {
    const complete = JSON.stringify({
      runId: binding.runId,
      grades: [
        grade(q1.id, binding.answerDigests.get(q1.id)!, '完整1'),
        grade(q2.id, binding.answerDigests.get(q2.id)!, '完整2'),
      ],
    })
    const partials = Array.from({ length: 70 }, (_, index) =>
      JSON.stringify({
        runId: binding.runId,
        grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, `部分${index}`)],
      }),
    )
    const res = parseAiGradePayload([complete, ...partials].join('\n'), [q1, q2], binding)
    expect(res.errors).toEqual([])
    expect(res.items.map((item) => item.questionId).sort()).toEqual([q1.id, q2.id])
    expect(res.items.find((item) => item.questionId === q1.id)?.comment).toBe('完整1')
  })

  it('rejects unanswered questions, empty-answer digests, and out-of-scope questions', () => {
    const emptyDigestBinding: AiGradeBinding = {
      runId: binding.runId,
      answerDigests: new Map([
        [q1.id, binding.answerDigests.get(q1.id)!],
        [q2.id, EMPTY_ANSWER_DIGEST],
      ]),
    }
    const unansweredPayload = JSON.stringify({
      runId: binding.runId,
      grades: [grade(q1.id, binding.answerDigests.get(q1.id)!, '正常'), grade(q2.id, EMPTY_ANSWER_DIGEST, '未作答')],
    })
    const unansweredRes = parseAiGradePayload(unansweredPayload, [q1, q2], emptyDigestBinding)
    expect(unansweredRes.items.map((item) => item.questionId)).toEqual([q1.id])
    expect(unansweredRes.errors.some((err) => err.includes('未填写文字作答'))).toBe(true)

    const missingDigestBinding: AiGradeBinding = {
      runId: binding.runId,
      answerDigests: new Map([[q1.id, binding.answerDigests.get(q1.id)!]]),
    }
    const missingRes = parseAiGradePayload(
      JSON.stringify({ runId: binding.runId, grades: [grade(q2.id, EMPTY_ANSWER_DIGEST)] }),
      [q1, q2],
      missingDigestBinding,
    )
    expect(missingRes.items).toEqual([])
    expect(missingRes.errors.some((err) => err.includes('缺少') || err.includes('未填写'))).toBe(true)

    const q3 = makeSubjective(910027)
    const outOfScope = JSON.stringify({
      runId: binding.runId,
      grades: [grade(q3.id, computeAnswerDigest('第三题作答'), '越界')],
    })
    const outOfScopeRes = parseAiGradePayload(outOfScope, [q1, q2], binding, { allQuestions: [q1, q2, q3] })
    expect(outOfScopeRes.items).toEqual([])
    expect(outOfScopeRes.errors.some((err) => err.includes('不在本次批改范围内'))).toBe(true)

    const objective = makeObjective(910028)
    const objectiveRes = parseAiGradePayload(
      JSON.stringify({ runId: binding.runId, grades: [grade(objective.id, 'abc', '客观')] }),
      [q1, q2],
      binding,
      { allQuestions: [q1, q2, objective] },
    )
    expect(objectiveRes.errors.some((err) => err.includes('客观选择题'))).toBe(true)
  })

  it('omits empty-answer digests from schema snippets instead of filling digest("")', () => {
    const partialBinding: AiGradeBinding = {
      runId: 'run-snippet',
      answerDigests: new Map([
        [q1.id, computeAnswerDigest(answer1)],
        [q2.id, EMPTY_ANSWER_DIGEST],
      ]),
    }
    const snippet = buildAiGradingSchemaSnippet([q1, q2], partialBinding)
    const parsed = JSON.parse(snippet) as {
      runId: string
      grades: Array<{ questionId: number; answerDigest?: string }>
    }
    expect(parsed.grades[0]?.answerDigest).toBe(computeAnswerDigest(answer1))
    expect(parsed.grades[1]?.answerDigest).toBeUndefined()
    expect(snippet).not.toContain(EMPTY_ANSWER_DIGEST)
  })

  it('blocks preview/confirm for unanswered and out-of-scope questions in AiGradeImportModal', async () => {
    const q3 = makeSubjective(910027)
    const dom = installMiniDom()
    try {
      renderComponent(
        h(AiGradeImportModal, {
          open: true,
          runId: 'run-modal-audit',
          questions: [q1, q2],
          allRunQuestions: [q1, q2, q3],
          answerTextByQid: new Map([
            [q1.id, answer1],
            [q2.id, '   '],
            [q3.id, '第三题作答'],
          ]),
          currentScoreByQid: new Map(),
          triggerEl: null,
          onClose: vi.fn(),
          onApply: vi.fn(),
          onNotify: vi.fn(),
        }),
        dom.container,
      )
      await flushMicrotasks()
      const textarea = dom.document.body.querySelector('#ai-grade-json-input') as unknown as HTMLTextAreaElement
      const submit = dom.document.body.querySelector('button.summarySubmit') as unknown as HTMLButtonElement

      textarea.value = JSON.stringify({
        runId: 'run-modal-audit',
        grades: [{ questionId: q2.id, answerDigest: EMPTY_ANSWER_DIGEST, rubricScores: { r1: 1 } }],
      })
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushMicrotasks()
      expect(submit.disabled).toBe(true)
      expect(dom.document.body.textContent).toContain('不在本次批改范围内')

      textarea.value = JSON.stringify({
        runId: 'run-modal-audit',
        grades: [
          {
            questionId: q3.id,
            answerDigest: computeAnswerDigest('第三题作答'),
            rubricScores: { r1: 1 },
          },
        ],
      })
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushMicrotasks()
      expect(submit.disabled).toBe(true)
      expect(dom.document.body.textContent).toContain('不在本次批改范围内')

      textarea.value = JSON.stringify({
        runId: 'run-modal-audit',
        grades: [
          {
            questionId: q1.id,
            answerDigest: computeAnswerDigest(answer1),
            rubricScores: { r1: 1, r2: 0.5 },
            comment: '已作答可回填',
          },
        ],
      })
      textarea.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushMicrotasks()
      expect(submit.disabled).toBe(false)
      expect(dom.document.body.textContent).toContain('已作答可回填')
    } finally {
      dom.teardown()
    }
  })
})

describe('Markdown/Explanation rendering regressions', () => {
  it('keeps ExplanationText table alignment and gives each cloze chip a unique accessible name', async () => {
    const dom = installMiniDom()
    try {
      renderComponent(
        h(ExplanationText, {
          text: ['| 项目 | 数值甲 | 数值乙 |', '| :--- | ---: | :---: |', '| 甲 | 10 | 20 |', '| 乙 | 30 | 40 |'].join(
            '\n',
          ),
          maskTableNumbers: true,
        }),
        dom.container,
      )
      await flushMicrotasks()
      const headers = Array.from(dom.container.querySelectorAll('th')) as unknown as Array<{
        style: { textAlign: string }
      }>
      const cells = Array.from(dom.container.querySelectorAll('td')) as unknown as Array<{
        style: { textAlign: string }
      }>
      expect(headers.map((el) => el.style.textAlign)).toEqual(['left', 'right', 'center'])
      expect(cells.map((el) => el.style.textAlign)).toEqual(['left', 'right', 'center', 'left', 'right', 'center'])
      const buttons = Array.from(dom.container.querySelectorAll('button.tableClozeChip')) as unknown as Array<{
        getAttribute: (name: string) => string | null
        click: () => void
      }>
      expect(buttons).toHaveLength(4)
      const labels = buttons.map((button) => button.getAttribute('aria-label') ?? '')
      expect(new Set(labels).size).toBe(4)
      expect(labels.every((label) => label.includes('行') && label.includes('列'))).toBe(true)
      expect(buttons[0].getAttribute('aria-pressed')).toBe('false')
      buttons[0].click()
      await flushMicrotasks()
      expect(buttons[0].getAttribute('aria-pressed')).toBe('true')
      expect(buttons[0].getAttribute('aria-label')).toContain('隐藏规范数值：10')
    } finally {
      dom.teardown()
    }
  })
})

describe('Clipboard and grading prompt copy regressions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('restores the previous focus target after the execCommand fallback', async () => {
    const dom = installMiniDom()
    try {
      const button = dom.document.createElement('button')
      button.textContent = '触发按钮'
      dom.document.body.appendChild(button)
      const originalCreate = dom.document.createElement.bind(dom.document)
      dom.document.createElement = ((tag: string) => {
        const element = originalCreate(tag)
        if (tag === 'textarea') {
          ;(element as unknown as { select: () => void }).select = () => {}
          ;(element as unknown as { setSelectionRange: () => void }).setSelectionRange = () => {}
        }
        return element
      }) as typeof dom.document.createElement
      ;(dom.document as unknown as { execCommand: () => boolean }).execCommand = () => true
      vi.stubGlobal('navigator', {
        clipboard: {
          writeText: vi.fn(async () => {
            throw new Error('NotAllowedError')
          }),
        },
      })
      button.focus()
      expect(dom.document.activeElement).toBe(button)
      await expect(copyTextToClipboard('fallback copy')).resolves.toBe(true)
      expect(dom.document.activeElement).toBe(button)
    } finally {
      dom.teardown()
    }
  })

  it('copies the prefetched grading prompt synchronously from the click gesture', async () => {
    const question = makeSubjective(920001)
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(
        h(AiGradeImportModal, {
          open: true,
          runId: 'run-copy',
          subjectName: '消防安全案例分析',
          questions: [question],
          allRunQuestions: [question],
          answerTextByQid: new Map([[question.id, '我的作答']]),
          currentScoreByQid: new Map(),
          triggerEl: null,
          onClose: vi.fn(),
          onApply: vi.fn(),
          onBuildGradingPrompt: async () => ({ prompt: '本轮判分提示词', expectedQuestionIds: [question.id] }),
          onNotify: notify,
        }),
        dom.container,
      )
      await flushAllMicrotasks()
      const copyButton = Array.from(dom.document.body.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('复制本轮判分 Prompt'),
      ) as unknown as HTMLButtonElement
      copyButton.click()
      // writeText must be invoked synchronously inside the click handler (iOS user activation).
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(String(writeText.mock.calls[0]?.[0])).toContain('本轮判分提示词')
      await flushAllMicrotasks()
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已复制本轮判分 Prompt'), 'success')
    } finally {
      dom.teardown()
      vi.unstubAllGlobals()
    }
  })
})
