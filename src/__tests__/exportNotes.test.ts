import { describe, expect, it } from 'vitest'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import { createEmptyProgress } from '../lib/merge'
import type { ManifestSubject, SubjectPack } from '../types'

describe('buildNotesMarkdownHandbook', () => {
  const subjects: ManifestSubject[] = [
    {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: 'abcdef123456',
      questionCount: 2,
      eligibleCount: 2,
      kpCount: 1,
      years: ['2026'],
    },
  ]

  const pack: SubjectPack = {
    schemaVersion: 1,
    exportedAt: '2026-11-30',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [
      {
        id: 1,
        code: 'kp1',
        title: '第12讲 防火分区与分隔',
        kind: 'section',
        group: '2026教材精讲班',
        sourceTitle: '精讲',
        pageStart: 42,
        pageEnd: 48,
      },
    ],
    questions: [
      {
        id: 101,
        canonicalId: 101,
        sourceKey: 'ft|2026|1',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年真题 第1题',
        type: 'single_choice',
        stem: '关于防火墙耐火极限的说法，正确的是（ ）。',
        options: [
          { id: 'A', text: '不应低于 3.00h' },
          { id: 'B', text: '不应低于 2.00h' },
        ],
        correctOptionIds: ['A'],
        explanation: '甲乙类厂房及一般防火墙耐火极限不低于 3.00h。',
        kpIds: [1],
      },
      {
        id: 102,
        canonicalId: 102,
        sourceKey: 'ft|2026|2',
        year: '2026',
        questionNo: 2,
        sourceLabel: '2026年真题 第2题',
        type: 'single_choice',
        stem: '无笔记的错题测试（ ）。',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析正文',
        kpIds: [1],
      },
    ],
  }

  it('exports notes-only and wrong+notes Markdown handbooks grouped by lecture hierarchy', () => {
    const progress = createEmptyProgress()
    progress.questionNotes['101'] = {
      canonicalId: 101,
      text: '甲乙类厂房和仓库防火墙为 4.00h，其余一般为 3.00h。',
      updatedAt: 1000,
    }
    progress.starredQuestions = {
      '101': { canonicalId: 101, starred: true, updatedAt: 1000 },
    }
    progress.settledRuns = {
      r1: {
        id: 'r1',
        subjectCode: 'fire_technical',
        title: '测试',
        subtitle: '技术实务',
        scopeKind: 'annual',
        mode: 'exam',
        questionIds: [102],
        items: [
          {
            questionId: 102,
            canonicalId: 102,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        totalScore: 0,
        maxScore: 1,
        correctCount: 0,
        omissionCount: 0,
        wrongCount: 1,
        skippedCount: 0,
        startedAt: 900,
        settledAt: 1000,
        updatedAt: 1000,
      },
    }

    const notesOnly = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: pack },
      progress,
      scope: 'notes',
    })
    expect(notesOnly.questionCount).toBe(1)
    expect(notesOnly.noteCount).toBe(1)
    expect(notesOnly.markdown).toContain('## 消防安全技术实务')
    expect(notesOnly.markdown).toContain('### 2026教材精讲班')
    expect(notesOnly.markdown).toContain('#### 第12讲 防火分区与分隔（P42–P48）')
    expect(notesOnly.markdown).toContain('★ 已收藏')
    expect(notesOnly.markdown).toContain('首次提交笔记（只读）')
    expect(notesOnly.markdown).not.toContain('2026年真题 第2题')

    const combined = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: pack },
      progress,
      scope: 'wrong_and_notes',
    })
    expect(combined.questionCount).toBe(2)
    expect(combined.markdown).toContain('2026年真题 第2题')
    expect(combined.markdown).toContain('错选待修')
  })

  it('aggregates 3-part notes from settledRuns, deduplicates canonicalId, uses primary KP, and keeps groups contiguous (P1-11)', () => {
    const complexPack: SubjectPack = {
      ...pack,
      knowledgePoints: [
        {
          id: 1,
          code: 'kp1',
          title: '第1讲 建筑分类',
          kind: 'section',
          group: '分组A',
          sourceTitle: '精讲',
          pageStart: 1,
          pageEnd: 5,
        },
        {
          id: 2,
          code: 'kp2',
          title: '第2讲 安全疏散',
          kind: 'topic',
          group: '分组B',
          sourceTitle: '精讲',
          pageStart: 10,
          pageEnd: 15,
        },
        {
          id: 3,
          code: 'kp3',
          title: '第3讲 耐火极限',
          kind: 'section',
          group: '分组A',
          sourceTitle: '精讲',
          pageStart: 20,
          pageEnd: 25,
        },
      ],
      questions: [
        { ...pack.questions[0], id: 201, canonicalId: 201, kpIds: [1] },
        // Duplicate canonicalId=201 should be deduplicated
        { ...pack.questions[0], id: 202, canonicalId: 201, kpIds: [1] },
        // Multi-KP: topic (id=2, 分组B) should beat section (id=1, 分组A) via getPrimaryKnowledgePointId
        { ...pack.questions[1], id: 203, canonicalId: 203, sourceLabel: '2026年真题 第3题', kpIds: [1, 2] },
        // Belongs to 分组A again (after 分组B in knowledgePoints order) -> should stay grouped under single ### 分组A
        { ...pack.questions[1], id: 204, canonicalId: 204, sourceLabel: '2026年真题 第4题', kpIds: [3] },
      ],
    }

    const progress = createEmptyProgress()
    progress.settledRuns = {
      r1: {
        id: 'r1',
        subjectCode: 'fire_technical',
        title: '测试1',
        subtitle: '技术实务',
        scopeKind: 'annual',
        mode: 'exam',
        questionIds: [201, 203, 204],
        items: [
          {
            questionId: 201,
            canonicalId: 201,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '首次做题直觉选错了',
            noteUpdatedAt: 1000,
            reviewNote: '复盘确认防火墙耐火极限',
            reviewNoteUpdatedAt: 1200,
            mistakeAnnotation: {
              reasons: ['memory_error'],
              note: '混淆了 3.00h 和 4.00h',
              updatedAt: 1300,
            },
          },
          {
            questionId: 203,
            canonicalId: 203,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            reviewNote: '仅有复盘补记的题目',
            reviewNoteUpdatedAt: 1400,
          },
          {
            questionId: 204,
            canonicalId: 204,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
            mistakeAnnotation: {
              reasons: ['careless_reading'],
              note: '',
              updatedAt: 1500,
            },
          },
        ],
        totalScore: 1,
        maxScore: 3,
        correctCount: 1,
        omissionCount: 0,
        wrongCount: 2,
        skippedCount: 0,
        startedAt: 900,
        settledAt: 1000,
        updatedAt: 1500,
      },
    }

    const result = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: complexPack },
      progress,
      scope: 'notes',
    })

    // All 3 distinct canonicalIds included (even reviewNote-only and mistakeAnnotation-only); duplicate 202 excluded
    expect(result.questionCount).toBe(3)
    expect(result.noteCount).toBe(3)
    expect(result.markdown).toContain('- **首次提交笔记（只读）**：\n  > 首次做题直觉选错了')
    expect(result.markdown).toContain('- **复盘补记**：\n  > 复盘确认防火墙耐火极限')
    expect(result.markdown).toContain('- **错因标注**：记忆错误；混淆了 3.00h 和 4.00h')
    expect(result.markdown).toContain('仅有复盘补记的题目')
    expect(result.markdown).toContain('- **错因标注**：审题失误')

    // ### 分组A must appear only once (contiguous)
    const groupAMatches = result.markdown.match(/### 分组A/g) ?? []
    expect(groupAMatches).toHaveLength(1)
    expect(result.markdown).toContain('### 分组B')
  })

  it('does not duplicate a review-only note and respects an explicit review-note clear', () => {
    const makeRun = (reviewNote: string, reviewNoteUpdatedAt: number) => ({
      id: 'r-review',
      subjectCode: 'fire_technical',
      title: '复盘',
      subtitle: '技术实务',
      scopeKind: 'annual' as const,
      mode: 'exam' as const,
      questionIds: [101],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct' as const,
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          reviewNote,
          reviewNoteUpdatedAt,
        },
      ],
      totalScore: 1,
      maxScore: 1,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1000,
      settledAt: 2000,
      updatedAt: 2000,
    })

    const draft = createEmptyProgress()
    draft.questionNotes['101'] = {
      canonicalId: 101,
      text: '复盘补记',
      updatedAt: 2000,
    }
    draft.settledRuns = { r: makeRun('复盘补记', 2000) }
    const exported = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: pack },
      progress: draft,
      scope: 'notes',
      nowMs: 3000,
    })
    expect(exported.markdown.match(/- \*\*复盘补记\*\*/g) ?? []).toHaveLength(1)
    expect(exported.markdown.match(/^ {2}> 复盘补记$/gm) ?? []).toHaveLength(1)
    expect(exported.markdown).toContain('复盘补记')

    const cleared = createEmptyProgress()
    cleared.questionNotes['101'] = {
      canonicalId: 101,
      text: '旧复盘',
      updatedAt: 1000,
    }
    cleared.settledRuns = { r: makeRun('', 3000) }
    const clearedExport = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: pack },
      progress: cleared,
      scope: 'notes',
      nowMs: 4000,
    })
    expect(clearedExport.markdown).not.toContain('旧复盘')
    expect(clearedExport.questionCount).toBe(0)
  })
})
