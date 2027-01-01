import crypto from 'node:crypto'
import type { ActiveRun, Question, SettledRun, SubjectPack } from '../../types'

export function shortSha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
}

export function makeSampleSubjectPack(): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-07T00:00:00Z',
    baseline: 'test-pack',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2025'],
    knowledgePoints: [
      {
        id: 10,
        code: 'kp.10',
        title: '建筑耐火等级',
        kind: 'section',
        group: '第二篇 建筑防火',
        sourceTitle: '2026 教材精讲',
        pageStart: 10,
        pageEnd: 15,
      },
      {
        id: 11,
        code: 'kp.11',
        title: '防火分区',
        kind: 'section',
        group: '第二篇 建筑防火',
        sourceTitle: '2026 教材精讲',
        pageStart: 16,
        pageEnd: 20,
      },
    ],
    caseMaterials: [
      {
        id: 'case-1',
        year: '2025',
        caseNo: 1,
        kind: 'objective',
        title: '案例一',
        content: '某高层综合楼',
      },
    ],
    questions: [
      {
        id: 1,
        canonicalId: 1,
        sourceKey: '2025-1',
        year: '2025',
        questionNo: 1,
        type: 'single_choice',
        stem: '单选题题干',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
          { id: 'C', text: '选项C' },
          { id: 'D', text: '选项D' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析',
        kpIds: [10],
        sourceLabel: '2025年·第1题',
        maxScore: 1,
      },
      {
        id: 2,
        canonicalId: 2,
        sourceKey: '2025-2',
        year: '2025',
        questionNo: 2,
        type: 'multiple_choice',
        stem: '多选题题干',
        options: [
          { id: 'A', text: 'A' },
          { id: 'B', text: 'B' },
          { id: 'C', text: 'C' },
          { id: 'D', text: 'D' },
        ],
        correctOptionIds: ['A', 'B'],
        explanation: '解析2',
        kpIds: [11],
        sourceLabel: '2025年·第2题',
        maxScore: 2,
      },
      {
        id: 3,
        canonicalId: 3,
        sourceKey: '2025-3',
        year: '2025',
        questionNo: 3,
        type: 'short_answer',
        stem: '简答题题干',
        options: [],
        correctOptionIds: [],
        explanation: '参考答案',
        referenceAnswer: '参考答案要点：防烟、排烟',
        kpIds: [10],
        sourceLabel: '2025年·第3题',
        caseId: 'case-1',
        maxScore: 4,
        rubric: [
          { id: 'r1', text: '完整说明防烟分区设置要求', score: 2, keywords: ['防烟'] },
          { id: 'r2', text: '完整说明排烟系统控制要求', score: 2, keywords: ['排烟'] },
        ],
      },
      {
        id: 4,
        canonicalId: 4,
        sourceKey: '2025-4',
        year: '2025',
        questionNo: 4,
        type: 'single_choice',
        stem: '隔离题',
        options: [
          { id: 'A', text: 'A' },
          { id: 'B', text: 'B' },
        ],
        correctOptionIds: ['A'],
        explanation: '隔离',
        kpIds: [10],
        sourceLabel: '2025年·第4题',
        maxScore: 1,
        isolated: true,
        notice: { level: 'substantive_issue', label: '核验中', detail: '题干待校准' },
      },
    ],
  }
}

export function makeQuestion(overrides: Partial<Question> = {}): Question {
  const id = overrides.id ?? overrides.canonicalId ?? 1
  return {
    id,
    canonicalId: overrides.canonicalId ?? id,
    sourceKey: `test-${id}`,
    year: '2026',
    questionNo: id,
    sourceLabel: `2026年·第${id}题`,
    type: 'single_choice',
    stem: `测试题干 ${id}`,
    options: [
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
      { id: 'C', text: '选项C' },
      { id: 'D', text: '选项D' },
    ],
    correctOptionIds: ['A'],
    explanation: '解析',
    kpIds: [],
    maxScore: 1,
    ...overrides,
  }
}

export function makeActiveRun(overrides: Partial<ActiveRun> = {}): ActiveRun {
  return {
    id: 'run-test',
    subjectCode: 'fire_technical',
    title: '测试练习',
    subtitle: '共 1 题',
    scopeKind: 'kp',
    mode: 'study',
    questionIds: [1],
    currentIndex: 0,
    currentIndexUpdatedAt: 1000,
    drafts: {},
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

export function makeSettledRun(overrides: Partial<SettledRun> = {}): SettledRun {
  return {
    id: 'settled-test',
    subjectCode: 'fire_technical',
    title: '测试成绩',
    subtitle: '共 1 题',
    scopeKind: 'kp',
    mode: 'study',
    questionIds: [1],
    items: [],
    totalScore: 0,
    maxScore: 1,
    correctCount: 0,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 1000,
    settledAt: 2000,
    updatedAt: 2000,
    ...overrides,
  }
}
