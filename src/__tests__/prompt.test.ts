import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectPracticeReviewEntries } from '../components/practice/practiceReviewHelper'
import { copyAsyncTextToClipboard } from '../lib/clipboard'
import { PROMPT_PRESETS, buildReviewPrompt, buildSettledReviewEntry, sliceReviewBatch } from '../lib/prompt'
import { buildDisplayedOptions } from '../lib/shuffle'
import type { CanonicalQuestionStat, KnowledgePoint, Question, SettledItem, SettledRun } from '../types'

describe('buildReviewPrompt', () => {
  it('formats question, user reasoning, official explanation, notice, and lecture KPs cleanly', () => {
    const q: Question = {
      id: 903353,
      canonicalId: 903353,
      sourceKey: 'fire-comprehensive|2023|Q92',
      year: '2023',
      questionNo: 92,
      sourceLabel: '2023年真题 第92题',
      type: 'multiple_choice',
      stem: '关于应急预案编制工作组的说法，正确的有（）。',
      options: [
        { id: 'A', text: '明确组员职责分工' },
        { id: 'B', text: '以保卫科科长为组长' },
        { id: 'C', text: '全面分析火灾危险性' },
        { id: 'D', text: '由保卫科科长组织评审' },
        { id: 'E', text: '明确应急处置程序' },
      ],
      correctOptionIds: ['A', 'C', 'E'],
      explanation: '按 GB/T 38315-2019 5.1 选 ACE。',
      kpIds: [10],
      notice: { level: 'verification_pending', label: '待核实', detail: '示例提示' },
    }
    const kpById = new Map<number, KnowledgePoint>([
      [
        10,
        {
          id: 10,
          code: 'lesson080',
          title: '第80讲 应急预案编制与演练',
          kind: 'section',
          group: '2026教材精讲班',
          sourceTitle: '2026 综合能力',
          pageStart: 320,
          pageEnd: 325,
        },
      ],
    ])

    const prompt = buildReviewPrompt({
      subjectName: '消防安全技术综合能力',
      runTitle: '2023年真题 · 81–100 多选',
      entries: [
        {
          index: 11,
          question: q,
          selected: ['A', 'C'],
          outcome: 'omission',
          earnedScore: 1,
          maxScore: 2,
          note: '不确定 E 是否属于强制条款，所以没敢选。\n第二行补充说明。',
          reviewNote: '复盘后确认 E 属于强制条款。',
          mistakeAnnotation: {
            reasons: ['concept_unclear'],
            note: '没有把条文强制性和推荐性分开。\n需要重新背诵第5.1条。',
            updatedAt: 123,
          },
        },
      ],
      kpById,
      scopeLabel: '错题与未全对题',
    })

    expect(prompt).toContain('消防安全技术综合能力')
    expect(prompt).toContain('2023年真题 第92题')
    expect(prompt).toContain('少选（1/2分）')
    expect(prompt).toContain('参考答案**：ACE')
    expect(prompt).toContain('  > 不确定 E 是否属于强制条款，所以没敢选。\n  > 第二行补充说明。')
    expect(prompt).toContain('  > 复盘后确认 E 属于强制条款。')
    expect(prompt).toContain('- **错因标注**：概念未掌握；没有把条文强制性和推荐性分开。\n  需要重新背诵第5.1条。')
    expect(prompt).toContain('第80讲 应急预案编制与演练（P320–P325）')
    expect(prompt).toContain('待核实')
    expect(prompt).toContain('首次提交笔记（只读）')
    expect(prompt).toContain('复盘补记')
    expect(prompt).toContain('错因标注')
    expect(prompt).toContain('概念未掌握')
  })

  it('includes flagged marker, historical stat summary, prompt presets, and review batch slicing', () => {
    expect(PROMPT_PRESETS.length).toBeGreaterThanOrEqual(4)
    const q: Question = {
      id: 1,
      canonicalId: 1,
      sourceKey: 'k1',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 第1题',
      type: 'single_choice',
      stem: '测试题干',
      options: [
        { id: 'A', text: '选项A' },
        { id: 'B', text: '选项B' },
      ],
      correctOptionIds: ['A'],
      explanation: '解析正文',
      kpIds: [],
    }
    const stat: CanonicalQuestionStat = {
      canonicalId: 1,
      attemptCount: 4,
      correctCount: 1,
      omissionCount: 1,
      wrongCount: 2,
      consecutiveCorrect: 0,
      reviewStage: 'wrong',
      isDueForReview: true,
      hasWrong: true,
      hasOmission: true,
    }
    const prompt = buildReviewPrompt({
      subjectName: '技术实务',
      runTitle: '模考',
      template: PROMPT_PRESETS[1].text,
      kpById: new Map(),
      entries: [
        {
          index: 0,
          question: q,
          selected: ['B'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          flagged: true,
          historyStat: stat,
        },
      ],
      scopeLabel: '第 1–30 题（共 45 题）',
    })
    expect(prompt).toContain('存疑待复查')
    expect(prompt).toContain('累计作答 4 次')
    expect(prompt).toContain('横向对比')
    // No nested duplicate parentheses when scopeLabel already carries count
    expect(prompt).toContain('来源：模考｜第 1–30 题（共 45 题）')
    expect(prompt).not.toContain('（第 1–30 题（共 45 题）')

    const items = Array.from({ length: 45 }, (_, i) => i + 1)
    const b1 = sliceReviewBatch(items, 0, 30)
    const b2 = sliceReviewBatch(items, 1, 30)
    expect(b1.batch).toHaveLength(30)
    expect(b1.scopeLabel).toBe('第 1–30 题（共 45 题）')
    expect(b2.batch).toHaveLength(15)
    expect(b2.totalBatches).toBe(2)
    expect(b2.scopeLabel).toBe('第 31–45 题（共 45 题）')

    // Non-finite batchIndex / batchSize guard (P2-10)
    const safeNan = sliceReviewBatch(items, Number.NaN, Number.POSITIVE_INFINITY)
    expect(safeNan.batch).toHaveLength(30)
    expect(safeNan.start).toBe(1)
  })

  it('uses settled answer snapshots without leaking newer bank acceptedAnswerSets and preserves live reviewNote drafts (Issue #11 P2-6)', () => {
    const updatedBankQuestion: Question = {
      id: 500,
      canonicalId: 500,
      sourceKey: 'k500',
      year: '2026',
      questionNo: 5,
      sourceLabel: '2026年真题 第5题',
      type: 'single_choice',
      stem: '题库勘误后题干',
      options: [
        { id: 'A', text: '选项A' },
        { id: 'B', text: '选项B' },
        { id: 'C', text: '选项C' },
      ],
      correctOptionIds: ['B'],
      acceptedAnswerSets: [['B'], ['C']],
      explanation: '勘误说明',
      kpIds: [],
    }
    const settledItem: SettledItem = {
      questionId: 500,
      canonicalId: 500,
      selected: ['B'],
      correctOptionIds: ['A'],
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 1,
      note: '交卷时认为选B',
      noteUpdatedAt: 1000,
      reviewNote: '旧的复盘补记',
      reviewNoteUpdatedAt: 1100,
    }

    const entry = buildSettledReviewEntry({
      index: 0,
      question: updatedBankQuestion,
      item: settledItem,
      liveReviewNote: '刚刚输入并刷盘的复盘补记',
    })

    const prompt = buildReviewPrompt({
      subjectName: '技术实务',
      runTitle: '2026年真题整卷',
      kpById: new Map(),
      entries: [entry],
    })

    expect(prompt).toContain('参考答案**：A（交卷时快照；当前题库已更新为：B 或 C）')
    expect(prompt).not.toContain('参考答案**：B 或 C')
    expect(prompt).toContain('  > 刚刚输入并刷盘的复盘补记')
    expect(prompt).not.toContain('旧的复盘补记')
  })

  it('collects single (active/settled) and batch (wrong/wrong_or_flagged/all) review entries consistently', () => {
    const q1: Question = {
      id: 11,
      canonicalId: 11,
      sourceKey: 'k11',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 第1题',
      type: 'single_choice',
      stem: 'Q1',
      options: [
        { id: 'A', text: 'A1' },
        { id: 'B', text: 'B1' },
      ],
      correctOptionIds: ['A'],
      explanation: 'E1',
      kpIds: [],
    }
    const q2: Question = {
      ...q1,
      id: 12,
      canonicalId: 12,
      sourceKey: 'k12',
      questionNo: 2,
      sourceLabel: '2026年真题 第2题',
      stem: 'Q2',
    }
    const q3: Question = {
      ...q1,
      id: 13,
      canonicalId: 13,
      sourceKey: 'k13',
      questionNo: 3,
      sourceLabel: '2026年真题 第3题',
      stem: 'Q3',
    }
    const qById = new Map<number, Question>([
      [11, q1],
      [12, q2],
      [13, q3],
    ])
    const settledRun: SettledRun = {
      id: 'run_collect_1',
      subjectCode: 'fire_technical',
      title: '测试卷',
      subtitle: '技术实务 · 共 3 题',
      scopeKind: 'annual',
      mode: 'exam',
      shuffleOptions: true,
      questionIds: [11, 12, 13],
      items: [
        {
          questionId: 11,
          canonicalId: 11,
          selected: ['B'],
          correctOptionIds: ['A'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '交卷时错题笔记',
          noteUpdatedAt: 100,
          reviewNote: '旧补记',
          reviewNoteUpdatedAt: 110,
        },
        {
          questionId: 12,
          canonicalId: 12,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          flagged: true,
        },
        {
          questionId: 13,
          canonicalId: 13,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 2,
      maxScore: 3,
      correctCount: 2,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 0,
      startedAt: 10,
      settledAt: 20,
      updatedAt: 20,
    }

    const activeSingle = collectPracticeReviewEntries({
      scope: 'single',
      currentQuestion: q1,
      currentIndex: 0,
      isSettled: false,
      shuffleOptions: false,
      displayedOptions: buildDisplayedOptions(q1.options),
      currentSelected: ['B'],
      currentScore: { outcome: 'wrong', earnedScore: 0, maxScore: 1 },
      currentFlagged: true,
      noteDraft: '未交卷即时想法',
      stats: new Map(),
      qById,
    })
    expect(activeSingle.scopeLabel).toBe('第 1 题单题复盘')
    expect(activeSingle.entries).toHaveLength(1)
    expect(activeSingle.entries[0]?.note).toBe('未交卷即时想法')
    expect(activeSingle.entries[0]?.flagged).toBe(true)

    const settledSingle = collectPracticeReviewEntries({
      scope: 'single',
      currentQuestion: q1,
      currentIndex: 0,
      isSettled: true,
      currentSettledItem: settledRun.items[0],
      settledRun,
      shuffleOptions: true,
      displayedOptions: buildDisplayedOptions(q1.options, `${settledRun.id}:${q1.id}`),
      currentSelected: ['B'],
      currentScore: null,
      currentFlagged: false,
      noteDraft: '当前题实时复盘草稿',
      stats: new Map(),
      qById,
    })
    expect(settledSingle.entries[0]?.note).toBe('交卷时错题笔记')
    expect(settledSingle.entries[0]?.reviewNote).toBe('当前题实时复盘草稿')
    expect(settledSingle.entries[0]?.displayedOptions).toHaveLength(2)

    const wrongOnly = collectPracticeReviewEntries({
      scope: 'wrong',
      currentQuestion: q1,
      currentIndex: 0,
      isSettled: true,
      currentSettledItem: settledRun.items[0],
      settledRun,
      shuffleOptions: true,
      displayedOptions: buildDisplayedOptions(q1.options, `${settledRun.id}:${q1.id}`),
      currentSelected: ['B'],
      currentScore: null,
      currentFlagged: false,
      noteDraft: '当前题实时复盘草稿',
      stats: new Map(),
      qById,
    })
    expect(wrongOnly.scopeLabel).toBe('错题与未全对题')
    expect(wrongOnly.entries.map((e) => e.question.id)).toEqual([11])
    expect(wrongOnly.entries[0]?.reviewNote).toBe('当前题实时复盘草稿')

    const wrongOrFlagged = collectPracticeReviewEntries({
      scope: 'wrong_or_flagged',
      currentQuestion: q3,
      currentIndex: 2,
      isSettled: true,
      currentSettledItem: settledRun.items[2],
      settledRun,
      shuffleOptions: true,
      displayedOptions: buildDisplayedOptions(q3.options, `${settledRun.id}:${q3.id}`),
      currentSelected: ['A'],
      currentScore: null,
      currentFlagged: false,
      noteDraft: '',
      stats: new Map(),
      qById,
    })
    expect(wrongOrFlagged.scopeLabel).toBe('错题与存疑题')
    expect(wrongOrFlagged.entries.map((e) => e.question.id)).toEqual([11, 12])

    const allEntries = collectPracticeReviewEntries({
      scope: 'all',
      currentQuestion: q3,
      currentIndex: 2,
      isSettled: true,
      currentSettledItem: settledRun.items[2],
      settledRun,
      shuffleOptions: true,
      displayedOptions: buildDisplayedOptions(q3.options, `${settledRun.id}:${q3.id}`),
      currentSelected: ['A'],
      currentScore: null,
      currentFlagged: false,
      noteDraft: '',
      stats: new Map(),
      qById,
    })
    expect(allEntries.scopeLabel).toBe('本轮全部题目')
    expect(allEntries.entries.map((e) => e.question.id)).toEqual([11, 12, 13])
  })

  it('appends precise lectureRef page and section anchor to matched KP lines in AI review prompt', () => {
    const q: Question = {
      id: 903671,
      canonicalId: 903671,
      sourceKey: 'fire-technical|2026|Q10',
      year: '2026',
      questionNo: 10,
      sourceLabel: '2026年真题 第10题',
      type: 'single_choice',
      stem: '关于防火门的设置及标识，错误的是（ ）。',
      options: [
        { id: 'A', text: '选项A' },
        { id: 'B', text: '选项B' },
      ],
      correctOptionIds: ['A'],
      explanation: '防火门按现行规范设置。',
      kpIds: [704],
      lectureRef: {
        kpId: 704,
        page: 95,
        sectionId: 's1',
        sectionTitle: '三、防火门、防火窗',
        matchType: 'topic',
      },
    }
    const kpById = new Map<number, KnowledgePoint>([
      [
        704,
        {
          id: 704,
          code: 'fire_technical.lecture2026.lesson029',
          title: '第29讲 防火分隔构件（设施）（二）',
          kind: 'section',
          group: '2026教材精讲班',
          sourceTitle: '2026 消防安全技术实务 教材精讲班 黄明峰',
          pageStart: 93,
          pageEnd: 101,
        },
      ],
    ])
    const prompt = buildReviewPrompt({
      subjectName: '消防安全技术实务',
      runTitle: '2026年真题',
      entries: [
        {
          index: 1,
          question: q,
          selected: ['B'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
        },
      ],
      kpById,
    })
    expect(prompt).toContain('第29讲 防火分隔构件（设施）（二）（P93–P101 · 定位 P95「三、防火门、防火窗」）')
  })

  it('uses the explicit entry count when cross-subject review batches provide their own question blocks', () => {
    const prompt = buildReviewPrompt({
      subjectName: '技术实务 + 综合能力联查',
      runTitle: '跨科检索',
      entries: [],
      kpById: new Map(),
      scopeLabel: '跨科检索，实际复制 12 题',
      entryCount: 12,
    })
    expect(prompt).toContain('共 12 题')
    expect(prompt).not.toContain('共 0 题')
  })

  it('deduplicates repeated referenceAnswer inside short_answer explanation prompts', () => {
    const q: Question = {
      id: 910999,
      canonicalId: 910999,
      sourceKey: 'fire-case|2026|Q99',
      year: '2026',
      questionNo: 99,
      sourceLabel: '2026年真题 案例第99问',
      type: 'short_answer',
      stem: '简述消防水泵吸水管设置要求。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '吸水管应采用自灌式吸水。',
      maxScore: 5,
      rubric: [{ id: 'r1', text: '自灌式吸水', score: 5 }],
      explanation: '参考答案：吸水管应采用自灌式吸水。\n依据：消水规 5.1.12 条。',
      kpIds: [],
    }
    const item: SettledItem = {
      questionId: 910999,
      canonicalId: 910999,
      questionType: 'short_answer',
      selected: [],
      correctOptionIds: [],
      textAnswer: '设自灌式吸水',
      outcome: 'correct',
      earnedScore: 5,
      maxScore: 5,
      note: '',
      noteUpdatedAt: 0,
    }
    const entry = buildSettledReviewEntry({ index: 0, question: q, item })
    const prompt = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '2026案例',
      entries: [entry],
      kpById: new Map(),
    })

    expect(prompt.match(/吸水管应采用自灌式吸水。/g)).toHaveLength(1)
    expect(prompt).toContain('消水规 5.1.12 条')
  })
})

describe('copyAsyncTextToClipboard', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('uses ClipboardItem with text/plain Blob Promise when supported', async () => {
    const writtenItems: unknown[] = []
    class MockClipboardItem {
      data: Record<string, Promise<Blob>>
      constructor(data: Record<string, Promise<Blob>>) {
        this.data = data
      }
    }
    vi.stubGlobal('ClipboardItem', MockClipboardItem)
    vi.stubGlobal('navigator', {
      clipboard: {
        write: vi.fn(async (items: unknown[]) => {
          writtenItems.push(...items)
        }),
        writeText: vi.fn(async () => {}),
      },
    })

    const ok = await copyAsyncTextToClipboard(Promise.resolve('异步复制内容'))
    expect(ok).toBe(true)
    expect(writtenItems).toHaveLength(1)
    const item = writtenItems[0] as MockClipboardItem
    const blob = await item.data['text/plain']
    expect(await blob.text()).toBe('异步复制内容')
  })

  it('falls back to copyTextToClipboard when ClipboardItem is unavailable and handles rejected text promises cleanly', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('ClipboardItem', undefined)
    vi.stubGlobal('navigator', {
      clipboard: { writeText },
    })

    expect(await copyAsyncTextToClipboard(Promise.resolve('回退文本'))).toBe(true)
    expect(writeText).toHaveBeenCalledWith('回退文本')

    expect(await copyAsyncTextToClipboard(Promise.reject(new Error('load failed')))).toBe(false)
  })
})
