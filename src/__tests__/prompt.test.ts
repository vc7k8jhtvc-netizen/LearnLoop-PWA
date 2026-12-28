import { describe, expect, it } from 'vitest'
import { collectPracticeReviewEntries } from '../components/practice/practiceReviewHelper'
import { AI_GRADING_PROMPT_BUDGET_CHARS } from '../lib/aiBudget'
import { computeAnswerDigest } from '../lib/aiGradeBinding'
import { PROMPT_PRESETS, buildReviewPrompt, buildSettledReviewEntry } from '../lib/prompt'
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

  it('bounds large multi-question grading prompts while retaining every receipt binding', () => {
    const material = {
      id: 'case-bound',
      year: '2026',
      caseNo: 1,
      kind: 'subjective' as const,
      title: '大型案例',
      content: '背'.repeat(20_000),
    }
    const entries = Array.from({ length: 18 }, (_, index) => {
      const id = 920_000 + index
      const question: Question = {
        id,
        canonicalId: id,
        sourceKey: `fire-case|2026|bound-${index}`,
        year: '2026',
        questionNo: index + 1,
        sourceLabel: `2026年真题 案例第${index + 1}问`,
        type: 'short_answer',
        caseId: material.id,
        stem: '简述消防设施设置要求。',
        options: [],
        correctOptionIds: [],
        referenceAnswer: '按要求设置。',
        maxScore: 4,
        rubric: [{ id: 'r1', text: '设置要求', score: 4 }],
        explanation: '依据相关规范。',
        kpIds: [],
      }
      return {
        index,
        question,
        selected: [],
        outcome: 'wrong' as const,
        earnedScore: 0,
        maxScore: 4,
        gradingStatus: 'pending' as const,
        textAnswer: `作答${index}-${'答'.repeat(300)}`,
        note: '笔'.repeat(12_000),
        reviewNote: '复'.repeat(12_000),
      }
    })
    const prompt = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '2026年真题',
      entries,
      kpById: new Map(),
      caseMaterials: [material],
      gradingRunId: 'run-bounded',
    })
    expect(prompt.length).toBeLessThanOrEqual(AI_GRADING_PROMPT_BUDGET_CHARS)
    expect(prompt).toContain('作答0-')
    expect(prompt).toContain('作答17-')
    expect(prompt.match(/判分回执绑定/g)).toHaveLength(18)
    expect(prompt).toContain('run-bounded')
    expect(prompt).not.toContain('背'.repeat(5_001))
    expect(prompt).not.toContain('笔'.repeat(2_000))
    expect(prompt).toContain(`answerDigest：\`${computeAnswerDigest(entries[0].textAnswer)}\``)
  })

  it('rejects any answer truncation in grading prompts instead of binding a clipped answer (C2)', () => {
    const longAnswer = `开头要点-${'详'.repeat(12_000)}-结尾`
    const expectedDigest = computeAnswerDigest(longAnswer)
    const question: Question = {
      id: 921_001,
      canonicalId: 921_001,
      sourceKey: 'fire-case|2026|clip-digest',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '简述耐火极限要求。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '按规范执行。',
      maxScore: 4,
      rubric: [{ id: 'r1', text: '耐火极限', score: 4 }],
      explanation: '依据规范。',
      kpIds: [],
    }
    const prompt = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '2026年真题',
      entries: [
        {
          index: 0,
          question,
          selected: [],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 4,
          gradingStatus: 'pending',
          textAnswer: longAnswer,
          note: '笔'.repeat(40_000),
        },
      ],
      kpById: new Map(),
      gradingRunId: 'run-digest',
    })
    expect(prompt).toContain(`answerDigest：\`${expectedDigest}\``)

    // Answers up to the raised batch grading cap may be sent in full while
    // still binding the digest to the complete submitted answer.
    const answer21k = '答'.repeat(21_000)
    const withinCap = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '2026年真题',
      entries: [
        {
          index: 0,
          question,
          selected: [],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 4,
          gradingStatus: 'pending',
          textAnswer: answer21k,
          note: '',
        },
      ],
      kpById: new Map(),
      gradingRunId: 'run-digest',
    })
    expect(withinCap).toContain(answer21k)
    expect(withinCap).toContain(`answerDigest：\`${computeAnswerDigest(answer21k)}\``)

    // Answers beyond the per-question cap still fail closed with actionable guidance
    // for settled runs where the submitted answer can no longer be edited.
    expect(() =>
      buildReviewPrompt({
        subjectName: '消防安全案例分析',
        runTitle: '2026年真题',
        entries: [
          {
            index: 0,
            question,
            selected: [],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 4,
            gradingStatus: 'pending',
            textAnswer: '答'.repeat(50_000),
            note: '',
          },
        ],
        kpById: new Map(),
        gradingRunId: 'run-digest',
      }),
    ).toThrow(/截断/)
    expect(() =>
      buildReviewPrompt({
        subjectName: '消防安全案例分析',
        runTitle: '2026年真题',
        entries: [
          {
            index: 0,
            question,
            selected: [],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 4,
            gradingStatus: 'pending',
            textAnswer: '答'.repeat(50_000),
            note: '',
          },
        ],
        kpById: new Map(),
        gradingRunId: 'run-digest',
      }),
    ).toThrow(/已交卷作答不可修改.*分批批改或手动自评/)

    const crowdedEntries = Array.from({ length: 120 }, (_, index) => ({
      index,
      question: {
        ...question,
        id: 930_000 + index,
        canonicalId: 930_000 + index,
        sourceKey: `fire-case|2026|crowd-${index}`,
        stem: '题'.repeat(400),
      },
      selected: [] as string[],
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 4,
      gradingStatus: 'pending' as const,
      textAnswer: '答'.repeat(200),
      note: '',
    }))
    expect(() =>
      buildReviewPrompt({
        subjectName: '消防安全案例分析',
        runTitle: '超载批量批改',
        entries: crowdedEntries,
        kpById: new Map(),
        gradingRunId: 'run-crowd',
      }),
    ).toThrow(/已交卷作答不可修改.*分批批改或手动自评/)
  })

  it('fails closed when fixed question metadata alone exceeds the grading prompt budget', () => {
    const question: Question = {
      id: 922_001,
      canonicalId: 922_001,
      sourceKey: 'fire-case|2026|meta-overflow',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '题'.repeat(4_000),
      options: [],
      correctOptionIds: [],
      referenceAnswer: '参'.repeat(5_000),
      maxScore: 4,
      rubric: Array.from({ length: 20 }, (_, index) => ({
        id: `r${index}`,
        text: `要点${index}${'要'.repeat(790)}`,
        score: 0.2,
      })),
      explanation: '解'.repeat(6_000),
      kpIds: [],
    }
    const entries = Array.from({ length: 18 }, (_, index) => ({
      index,
      question: { ...question, id: 922_100 + index, canonicalId: 922_100 + index },
      selected: [] as string[],
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 4,
      gradingStatus: 'pending' as const,
      textAnswer: '简短作答',
      note: '',
    }))
    expect(() =>
      buildReviewPrompt({
        subjectName: '消防安全案例分析',
        runTitle: '超长元信息',
        entries,
        kpById: new Map(),
        gradingRunId: 'run-meta',
      }),
    ).toThrow(/安全预算.*已交卷作答不可修改.*分批批改或手动自评/)
  })

  it('shows 待自评 for short_answer entries without an explicit gradingStatus', () => {
    const question: Question = {
      id: 923_001,
      canonicalId: 923_001,
      sourceKey: 'fire-case|2026:pending-status',
      year: '2026',
      questionNo: 1,
      sourceLabel: '2026年真题 案例第1问',
      type: 'short_answer',
      stem: '简述防火分区检查要点。',
      options: [],
      correctOptionIds: [],
      referenceAnswer: '按规范核对。',
      maxScore: 4,
      rubric: [{ id: 'r1', text: '要点', score: 4 }],
      explanation: '依据规范。',
      kpIds: [],
    }
    const prompt = buildReviewPrompt({
      subjectName: '消防安全案例分析',
      runTitle: '学习模式单题',
      entries: [
        {
          index: 0,
          question,
          selected: [],
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          textAnswer: '我的作答',
          note: '',
        },
      ],
      kpById: new Map(),
    })
    expect(prompt).toContain('**当前评分状态**：待自评')
    expect(prompt).not.toContain('**当前评分状态**：0/4分')
  })
})
