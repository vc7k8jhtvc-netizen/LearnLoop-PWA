import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildAiGradingSchemaSnippet, extractJsonCandidates, parseAiGradePayload } from '../lib/aiGradeImport'
import { buildKnowledgePointAdaptiveStats } from '../lib/adaptive'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress } from '../lib/merge'
import { validateLecturePack, validateManifest, validateSubjectPack } from '../lib/packLoader'
import {
  hasSubjectiveProgressData,
  sanitizeImportedProgress,
  sanitizeProgressWithReport,
  sanitizeRubricScores,
} from '../lib/progressSanitize'
import { buildReviewPrompt, buildSettledReviewEntry, PROMPT_PRESETS } from '../lib/prompt'
import { buildSettledRunFromActive, recomputeSettledRunTotals } from '../lib/runBuilder'
import {
  getQuestionMaxScore,
  getQuestionTypeLabel,
  isDraftAnswered,
  isMultiSelectQuestionType,
  isSettledItemAnswered,
  isSettledItemPending,
  isSubjectiveQuestion,
  roundToHalf,
  scoreAnswer,
  scoreQuestion,
  scoreSubjectiveQuestion,
  subjectiveOutcomeFromScore,
} from '../lib/scoring'
import { searchQuestions } from '../lib/search'
import { shuffleQuestionsPreservingCases } from '../lib/shuffle'
import { buildHistoryDiagnostics, buildMockExamQuestions, buildSubjectStats } from '../lib/stats'
import type {
  ActiveRun,
  CaseMaterial,
  KnowledgePoint,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'

const DATA_DIR = path.resolve(__dirname, '../../public/data')
const PUBLIC_DIR = path.resolve(__dirname, '../../public')

function makeRubricQuestion(id: number, caseId = '2026-C4', maxScore = 4): Question {
  return {
    id,
    canonicalId: id,
    sourceKey: `fire_case:2026:${id}`,
    year: '2026',
    questionNo: id % 100,
    sourceLabel: `2026年真题 · 案例四 第${id % 100}问`,
    type: 'short_answer',
    caseId,
    maxScore,
    scoreSource: 'estimated',
    stem: `指出案例 ${caseId} 的防火问题并说明理由。`,
    options: [],
    correctOptionIds: [],
    referenceAnswer: '1. 防火分区超限（2分）；2. 疏散距离超限（2分）。',
    rubric: [
      { id: 'r1', text: '防火分区超限，应不大于 2500m²', score: 2, keywords: ['防火分区', '2500'] },
      { id: 'r2', text: '疏散距离超限，应不大于 30m', score: maxScore - 2, keywords: ['疏散距离', '30m'] },
    ],
    explanation: '依据 GB 55037-2022 相关条款判定。',
    kpIds: [901],
  }
}

function makeIndefiniteQuestion(id: number, correctOptionIds: string[], caseId = '2026-C1'): Question {
  return {
    id,
    canonicalId: id,
    sourceKey: `fire_case:2026:${id}`,
    year: '2026',
    questionNo: id % 100,
    sourceLabel: `2026年真题 · 案例一 第${id % 100}题`,
    type: 'indefinite_choice',
    caseId,
    maxScore: 2,
    stem: '关于该建筑耐火等级与平面布置，下列说法正确的有（ ）。',
    options: [
      { id: 'A', text: '选项 A' },
      { id: 'B', text: '选项 B' },
      { id: 'C', text: '选项 C' },
      { id: 'D', text: '选项 D' },
      { id: 'E', text: '选项 E' },
    ],
    correctOptionIds,
    explanation: '选项解析完整。',
    kpIds: [901],
  }
}

function makeCaseMaterial(id: string, year: string, caseNo: number, kind: 'objective' | 'subjective'): CaseMaterial {
  return {
    id,
    year,
    caseNo,
    kind,
    title: `案例${caseNo}（${kind === 'objective' ? '客观' : '主观'}）`,
    content: `某${year}年高层综合体建筑背景，含高位消防水箱 36m³ 与湿式自动喷水灭火系统。`,
    imageAltTexts: kind === 'subjective' ? ['消防给水系统原理示意图'] : undefined,
  }
}

function makeMiniCasePack(): SubjectPack {
  const kps: KnowledgePoint[] = [
    {
      id: 901,
      code: 'C01',
      title: '建筑防火与平面布置',
      kind: 'topic',
      group: '案例专题',
      sourceTitle: '消防安全案例分析',
      pageStart: 1,
      pageEnd: 10,
    },
  ]
  const caseMaterials: CaseMaterial[] = [
    makeCaseMaterial('2026-C1', '2026', 1, 'objective'),
    makeCaseMaterial('2026-C4', '2026', 4, 'subjective'),
  ]
  return {
    schemaVersion: 2,
    exportedAt: '2026-12-05T00:00:00Z',
    baseline: '2021-2026',
    subject: {
      code: 'fire_case',
      name: '消防安全案例分析',
      shortName: '案例分析',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    examConfig: {
      fullScore: 120,
      durationSec: 10800,
      paperSummary: '3 个客观案例 + 3 个主观案例',
      mockPolicy: 'case_3_3',
    },
    caseMaterials,
    knowledgePoints: kps,
    questions: [
      makeIndefiniteQuestion(910001, ['A']),
      makeIndefiniteQuestion(910002, ['A', 'B', 'C', 'D']),
      makeRubricQuestion(910025, '2026-C4', 4),
      makeRubricQuestion(910026, '2026-C4', 4),
    ],
  }
}

describe('case analysis scoring rules', () => {
  it('scores indefinite_choice accurately for 1-answer, subset, 4-answer subset cap, and wrong choice', () => {
    const q1 = makeIndefiniteQuestion(910001, ['B'])
    expect(scoreQuestion(q1, ['B'])).toMatchObject({
      outcome: 'correct',
      earnedScore: 2,
      maxScore: 2,
      label: '全对',
    })
    expect(scoreQuestion(q1, ['B', 'C']).earnedScore).toBe(0)
    expect(scoreQuestion(q1, ['B', 'C']).outcome).toBe('wrong')
    expect(scoreQuestion(q1, []).outcome).toBe('skipped')

    const q4 = makeIndefiniteQuestion(910002, ['A', 'B', 'C', 'D'])
    expect(scoreQuestion(q4, ['A'])).toMatchObject({ outcome: 'omission', earnedScore: 0.5, maxScore: 2 })
    expect(scoreQuestion(q4, ['A', 'B'])).toMatchObject({ outcome: 'omission', earnedScore: 1, maxScore: 2 })
    expect(scoreQuestion(q4, ['A', 'B', 'C'])).toMatchObject({ outcome: 'omission', earnedScore: 1.5, maxScore: 2 })
    expect(scoreQuestion(q4, ['A', 'B', 'C', 'D'])).toMatchObject({ outcome: 'correct', earnedScore: 2, maxScore: 2 })
    expect(scoreQuestion(q4, ['A', 'E'])).toMatchObject({ outcome: 'wrong', earnedScore: 0, maxScore: 2 })

    // 5-answer subset (4 picked) must still cap at 1.5
    const fiveRes = scoreAnswer('indefinite_choice', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D', 'E'])
    expect(fiveRes.outcome).toBe('omission')
    expect(fiveRes.earnedScore).toBe(1.5)
  })

  it('scores short_answer 3-state rubric, half-step rounding, pending state, and manual override', () => {
    const q = makeRubricQuestion(910025, '2026-C4', 4)
    expect(isSubjectiveQuestion(q)).toBe(true)
    expect(isMultiSelectQuestionType('indefinite_choice')).toBe(true)
    expect(isMultiSelectQuestionType('short_answer')).toBe(false)
    expect(getQuestionTypeLabel('indefinite_choice')).toBe('不定项选择题')
    expect(getQuestionTypeLabel('indefinite_choice', true)).toBe('不定项')
    expect(getQuestionTypeLabel('short_answer')).toBe('主观简答题')
    expect(getQuestionTypeLabel('short_answer', true)).toBe('主观题')
    expect(getQuestionMaxScore(q)).toBe(4)
    expect(roundToHalf(2.26)).toBe(2.5)
    expect(roundToHalf(2.24)).toBe(2)

    const pending = scoreSubjectiveQuestion({
      rubric: q.rubric,
      maxScore: 4,
      rubricScores: { r1: 1 },
      gradingStatus: 'pending',
    })
    expect(pending.outcome).toBe('skipped')
    expect(pending.earnedScore).toBe(0)
    expect(pending.gradingStatus).toBe('pending')

    const partial = scoreSubjectiveQuestion({
      rubric: q.rubric,
      maxScore: 4,
      rubricScores: { r1: 1, r2: 0.5 },
      gradingStatus: 'self',
    })
    expect(partial).toMatchObject({
      outcome: 'omission',
      earnedScore: 3,
      maxScore: 4,
      hitFullCount: 1,
      hitHalfCount: 1,
      usedOverride: false,
    })

    const full = scoreSubjectiveQuestion({
      rubric: q.rubric,
      maxScore: 4,
      rubricScores: { r1: 1, r2: 1 },
      gradingStatus: 'self',
    })
    expect(full).toMatchObject({ outcome: 'correct', earnedScore: 4 })

    const overridden = scoreSubjectiveQuestion({
      rubric: q.rubric,
      maxScore: 4,
      rubricScores: { r1: 0, r2: 0 },
      manualScoreOverride: 2.5,
      gradingStatus: 'self',
    })
    expect(overridden).toMatchObject({ outcome: 'omission', earnedScore: 2.5, usedOverride: true })

    // Clamps overflow
    const clamped = scoreSubjectiveQuestion({
      rubric: [{ id: 'r1', text: 'a', score: 5 }],
      maxScore: 4,
      rubricScores: { r1: 1 },
      manualScoreOverride: 99,
      gradingStatus: 'self',
    })
    expect(clamped.earnedScore).toBe(4)
    expect(subjectiveOutcomeFromScore(0, 4)).toBe('wrong')
    expect(subjectiveOutcomeFromScore(2, 4)).toBe('omission')
    expect(subjectiveOutcomeFromScore(4, 4)).toBe('correct')

    expect(
      isDraftAnswered(q, {
        selected: [],
        excluded: [],
        note: '',
        textAnswer: '   ',
        updatedAt: 1,
      }),
    ).toBe(false)
    expect(
      isDraftAnswered(q, {
        selected: [],
        excluded: [],
        note: '',
        textAnswer: '防火分区超限',
        updatedAt: 1,
      }),
    ).toBe(true)
    expect(
      isDraftAnswered(q, {
        selected: [],
        excluded: [],
        note: '',
        gradingStatus: 'self',
        updatedAt: 1,
      }),
    ).toBe(true)
  })
})

describe('aiGradeImport security & parsing matrix', () => {
  const objQ = makeIndefiniteQuestion(910001, ['A'])
  const subjQ1 = makeRubricQuestion(910025, '2026-C4', 4)
  const subjQ2 = makeRubricQuestion(910026, '2026-C4', 6)
  const allowed = [objQ, subjQ1, subjQ2]

  it('extracts JSON from direct input, markdown fenced blocks, and prose', () => {
    const fenced =
      '下面是你的判分结果：\n```json\n{"grades":[{"questionId":910025,"rubricScores":{"r1":1,"r2":0.5},"comment":"要点1完整"}]}\n```\n继续加油！'
    const res = parseAiGradePayload(fenced, allowed)
    expect(res.errors).toEqual([])
    expect(res.items).toHaveLength(1)
    expect(res.items[0]).toMatchObject({
      questionId: 910025,
      computedScore: 3,
      maxScore: 4,
      rubricScores: { r1: 1, r2: 0.5 },
      comment: '要点1完整',
    })

    const prose = '综合分析如下 {"grades":[{"questionId":910025,"rubricScores":{"r1":1,"r2":1}}]} 以上供参考。'
    const proseRes = parseAiGradePayload(prose, allowed)
    expect(proseRes.errors).toEqual([])
    expect(proseRes.items[0]?.computedScore).toBe(4)

    expect(extractJsonCandidates('   ')).toEqual([])
    const snippet = buildAiGradingSchemaSnippet(allowed)
    expect(snippet).toContain('"questionId": 910025')
    expect(snippet).not.toContain('910001')
  })

  it('blocks prototype pollution keys (__proto__, constructor, prototype)', () => {
    const malicious =
      '{"__proto__":{"polluted":true},"grades":[{"questionId":910025,"rubricScores":{"__proto__":1,"constructor":1,"prototype":1,"r1":1,"r2":0},"comment":"ok"}]}'
    const res = parseAiGradePayload(malicious, allowed)
    expect(res.errors).toEqual([])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(res.items[0]?.rubricScores ?? {}, '__proto__')).toBe(false)
    expect(res.items[0]?.computedScore).toBe(2)
  })

  it('rejects duplicate questionIds, objective questions, unknown questions, and oversized payloads', () => {
    const dup = JSON.stringify({
      grades: [
        { questionId: 910025, rubricScores: { r1: 1 } },
        { questionId: 910025, rubricScores: { r1: 0 } },
      ],
    })
    expect(parseAiGradePayload(dup, allowed).errors.some((e) => e.includes('重复'))).toBe(true)

    const objAttempt = JSON.stringify({
      grades: [{ questionId: 910001, rubricScores: { r1: 1 } }],
    })
    expect(parseAiGradePayload(objAttempt, allowed).errors.some((e) => e.includes('客观选择题'))).toBe(true)

    const unknownAttempt = JSON.stringify({
      grades: [{ questionId: 999999, rubricScores: { r1: 1 } }],
    })
    expect(parseAiGradePayload(unknownAttempt, allowed).errors.length).toBeGreaterThan(0)

    const huge = 'a'.repeat(200_005)
    expect(parseAiGradePayload(huge, allowed).errors.some((e) => e.includes('200'))).toBe(true)
  })

  it('warns on declared score mismatch, handles unknown rubric keys, and truncates surrogate-pair comments at 1000 codepoints', () => {
    const emojiComment = '🔥'.repeat(1050)
    const payload = JSON.stringify({
      grades: [
        {
          questionId: 910025,
          rubricScores: { r1: 1, r2: 0, unknown_key: 1 },
          totalScore: 3.5,
          comment: emojiComment,
        },
      ],
    })
    const res = parseAiGradePayload(payload, allowed)
    expect(res.errors).toEqual([])
    expect(res.items).toHaveLength(1)
    const item = res.items[0]
    expect(item.computedScore).toBe(2)
    expect(item.warnings.some((w) => w.includes('3.5') || w.includes('不一致'))).toBe(true)
    // 1000 🔥 codepoints + 1 '…' ellipsis, no broken surrogate pairs
    const chars = Array.from(item.comment ?? '')
    expect(chars.length).toBe(1001)
    expect(chars[999]).toBe('🔥')
    expect(chars[1000]).toBe('…')
  })

  it('snaps non-half-step manualScoreOverride with warning or accepts half-step score-only item', () => {
    const payload = JSON.stringify({
      grades: [{ questionId: 910026, manualScoreOverride: 3.5 }],
    })
    const res = parseAiGradePayload(payload, allowed)
    expect(res.errors).toEqual([])
    expect(res.items[0]?.computedScore).toBe(3.5)
  })
})

describe('schemaVersion v1/v2 sanitization & CRDT merge invariants', () => {
  function makeSettledSubjRun(itemOverride: Partial<SettledItem>, updatedAt = 2000, settledAt = 1000): SettledRun {
    const item: SettledItem = {
      questionId: 910025,
      canonicalId: 910025,
      questionType: 'short_answer',
      selected: [],
      correctOptionIds: [],
      textAnswer: '防火分区超限',
      gradingStatus: 'pending',
      rubricScores: {},
      selfGradedAt: 1000,
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: 4,
      note: '',
      noteUpdatedAt: 0,
      ...itemOverride,
    }
    const totals = recomputeSettledRunTotals([item])
    return {
      id: 'run-case-1',
      subjectCode: 'fire_case',
      title: '2026年真题 · 主观案例',
      subtitle: '1 题',
      scopeKind: 'annual',
      paperYear: '2026',
      isFullPaper: false,
      mode: 'exam',
      questionIds: [910025],
      items: [item],
      totalScore: totals.totalScore,
      maxScore: totals.maxScore,
      correctCount: totals.correctCount,
      omissionCount: totals.omissionCount,
      wrongCount: totals.wrongCount,
      skippedCount: totals.skippedCount,
      ...(totals.pendingCount > 0 ? { pendingCount: totals.pendingCount } : {}),
      startedAt: 500,
      settledAt,
      updatedAt,
    }
  }

  it('preserves schemaVersion 1 for objective-only progress and upgrades to 2 when subjective data exists', () => {
    const empty = createEmptyProgress()
    expect(empty.schemaVersion).toBe(1)
    expect(hasSubjectiveProgressData(empty.activeRuns, empty.settledRuns)).toBe(false)

    const withSubj: SyncableProgress = {
      ...empty,
      schemaVersion: 2,
      updatedAt: 2000,
      settledRuns: {
        'run-case-1': makeSettledSubjRun({ gradingStatus: 'self', earnedScore: 3, outcome: 'omission' }),
      },
    }
    expect(hasSubjectiveProgressData(withSubj.activeRuns, withSubj.settledRuns)).toBe(true)
    const sanitized = sanitizeImportedProgress(withSubj)
    expect(sanitized.schemaVersion).toBe(2)
    expect(sanitized.settledRuns['run-case-1']?.items[0]?.gradingStatus).toBe('self')

    // Rejects unknown schemaVersion >= 3 explicitly
    expect(() => sanitizeProgressWithReport({ schemaVersion: 99 })).toThrow(/不支持的备份版本/)

    // sanitizeRubricScores is fail-closed on invalid hit numbers and forbidden keys
    expect(sanitizeRubricScores({ r1: 1, bad: 0.3 })).toBeNull()
    expect(sanitizeRubricScores(JSON.parse('{"r1":1,"__proto__":1}'))).toBeNull()
    expect(sanitizeRubricScores({ r1: 1, r2: 0.5, r3: 0 })).toEqual({ r1: 1, r2: 0.5, r3: 0 })
  })

  it('satisfies commutativity, associativity, and idempotency for SubjectiveGradeBundle CRDT merge', () => {
    const base = createEmptyProgress()
    const pendingState: SyncableProgress = {
      ...base,
      schemaVersion: 2,
      updatedAt: 1500,
      settledRuns: {
        'run-case-1': makeSettledSubjRun(
          {
            gradingStatus: 'pending',
            selfGradedAt: 1500,
            earnedScore: 0,
            outcome: 'skipped',
          },
          1500,
        ),
      },
    }
    const aiState: SyncableProgress = {
      ...base,
      schemaVersion: 2,
      updatedAt: 2000,
      settledRuns: {
        'run-case-1': makeSettledSubjRun(
          {
            gradingStatus: 'ai_assisted',
            rubricScores: { r1: 1, r2: 0 },
            selfGradedAt: 2000,
            earnedScore: 2,
            outcome: 'omission',
            aiComment: '要点1正确',
          },
          2000,
        ),
      },
    }
    const selfSameTsState: SyncableProgress = {
      ...base,
      schemaVersion: 2,
      updatedAt: 2000,
      settledRuns: {
        'run-case-1': makeSettledSubjRun(
          {
            gradingStatus: 'self',
            rubricScores: { r1: 1, r2: 0.5 },
            selfGradedAt: 2000,
            earnedScore: 3,
            outcome: 'omission',
          },
          2000,
        ),
      },
    }

    // Same selfGradedAt: self beats ai_assisted beats pending
    const m1 = mergeProgress(aiState, selfSameTsState)
    const m2 = mergeProgress(selfSameTsState, aiState)
    expect(canonicalProgressFingerprint(m1)).toBe(canonicalProgressFingerprint(m2))
    expect(m1.settledRuns['run-case-1']?.items[0]?.gradingStatus).toBe('self')
    expect(m1.settledRuns['run-case-1']?.totalScore).toBe(3)
    expect(m1.settledRuns['run-case-1']?.pendingCount ?? 0).toBe(0)

    // Associativity: merge(merge(a, b), c) === merge(a, merge(b, c))
    const leftAssoc = mergeProgress(mergeProgress(pendingState, aiState), selfSameTsState)
    const rightAssoc = mergeProgress(pendingState, mergeProgress(aiState, selfSameTsState))
    expect(canonicalProgressFingerprint(leftAssoc)).toBe(canonicalProgressFingerprint(rightAssoc))

    // Idempotency: merge(a, a) === a
    const idem = mergeProgress(aiState, aiState)
    expect(canonicalProgressFingerprint(idem)).toBe(canonicalProgressFingerprint(aiState))

    // Higher selfGradedAt always wins even if ai_assisted
    const newerAi: SyncableProgress = {
      ...base,
      schemaVersion: 2,
      updatedAt: 5000,
      settledRuns: {
        'run-case-1': makeSettledSubjRun(
          {
            gradingStatus: 'ai_assisted',
            rubricScores: { r1: 1, r2: 1 },
            selfGradedAt: 5000,
            earnedScore: 4,
            outcome: 'correct',
            aiComment: '复评满分',
          },
          5000,
        ),
      },
    }
    const mergedNewer = mergeProgress(selfSameTsState, newerAi)
    expect(mergedNewer.settledRuns['run-case-1']?.items[0]?.gradingStatus).toBe('ai_assisted')
    expect(mergedNewer.settledRuns['run-case-1']?.totalScore).toBe(4)
  })
})

describe('case grouping shuffle, run settlement, mock exam, prompt dedup, search & export', () => {
  it('shuffles case blocks while preserving question order inside each case', () => {
    const qs: Question[] = [
      makeIndefiniteQuestion(1, ['A'], 'C1'),
      makeIndefiniteQuestion(2, ['B'], 'C1'),
      makeIndefiniteQuestion(3, ['C'], 'C1'),
      makeIndefiniteQuestion(4, ['A'], 'C2'),
      makeIndefiniteQuestion(5, ['B'], 'C2'),
      makeRubricQuestion(6, 'C3', 4),
      makeRubricQuestion(7, 'C3', 4),
    ]
    const qById = new Map(qs.map((q) => [q.id, q]))
    const shuffledIds = shuffleQuestionsPreservingCases(
      qs.map((q) => q.id),
      qById,
      'seed-42',
    )
    expect(shuffledIds).toHaveLength(7)
    // Verify each case block stays contiguous and internal question order is intact
    const seenFinished = new Set<string>()
    let prevCase = ''
    const byCase = new Map<string, number[]>()
    for (const qid of shuffledIds) {
      const q = qById.get(qid)!
      const cid = q.caseId ?? ''
      if (cid !== prevCase) {
        if (prevCase) seenFinished.add(prevCase)
        expect(seenFinished.has(cid)).toBe(false)
        prevCase = cid
      }
      const arr = byCase.get(cid) ?? []
      arr.push(q.id)
      byCase.set(cid, arr)
    }
    expect(byCase.get('C1')).toEqual([1, 2, 3])
    expect(byCase.get('C2')).toEqual([4, 5])
    expect(byCase.get('C3')).toEqual([6, 7])
  })

  it('settles exam-mode short_answer as pending, excludes pending from adaptive/stats until graded', () => {
    const pack = makeMiniCasePack()
    const active: ActiveRun = {
      id: 'active-exam-1',
      subjectCode: 'fire_case',
      title: '2026年真题 · 整卷',
      subtitle: '4 题',
      scopeKind: 'annual',
      paperYear: '2026',
      isFullPaper: true,
      mode: 'exam',
      questionIds: pack.questions.map((q) => q.id),
      currentIndex: 0,
      drafts: {
        910001: { selected: ['A'], excluded: [], note: '', updatedAt: 100 },
        910025: { selected: [], excluded: [], textAnswer: '防火分区超限', note: '待复核', updatedAt: 120 },
      },
      createdAt: 50,
      updatedAt: 120,
    }
    const built = buildSettledRunFromActive(active, pack, {}, { now: 500 })
    const settled = built.settled!
    expect(settled.pendingCount).toBe(2)
    expect(settled.totalScore).toBe(2)
    expect(settled.maxScore).toBe(12)
    const subjItem = settled.items.find((it) => it.questionId === 910025)!
    expect(isSettledItemPending(subjItem)).toBe(true)
    expect(isSettledItemAnswered(subjItem)).toBe(false)
    expect(isSettledItemAnswered({ ...subjItem, gradingStatus: 'self', earnedScore: 3, outcome: 'omission' })).toBe(
      true,
    )

    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 500,
      settledRuns: { [settled.id]: settled },
    }
    const stats = buildSubjectStats(pack, progress, 1000)
    expect(stats.get(910025)?.attemptCount ?? 0).toBe(0)

    const diag = buildHistoryDiagnostics([settled], { fire_case: pack }, 'fire_case')
    expect(diag.typeBreakdown.subjectivePending).toBe(2)
    expect(diag.typeBreakdown.indefiniteCorrect).toBe(1)

    const adaptive = buildKnowledgePointAdaptiveStats(pack, progress, 1000)
    expect(adaptive.get(901)?.attemptCount).toBe(1) // only objective 910001 counted
  })

  it('deduplicates shared caseId background once in buildReviewPrompt and includes case_grading preset', () => {
    const pack = makeMiniCasePack()
    const kpById = new Map(pack.knowledgePoints.map((k) => [k.id, k]))
    const q1 = pack.questions[2]
    const q2 = pack.questions[3]
    const entry1 = buildSettledReviewEntry({
      index: 1,
      question: q1,
      item: {
        questionId: q1.id,
        canonicalId: q1.canonicalId,
        questionType: 'short_answer',
        selected: [],
        correctOptionIds: [],
        textAnswer: '回答1',
        gradingStatus: 'pending',
        outcome: 'skipped',
        earnedScore: 0,
        maxScore: 4,
        note: '',
        noteUpdatedAt: 0,
      },
      historyStat: undefined,
    })
    const entry2 = buildSettledReviewEntry({
      index: 2,
      question: q2,
      item: {
        questionId: q2.id,
        canonicalId: q2.canonicalId,
        questionType: 'short_answer',
        selected: [],
        correctOptionIds: [],
        textAnswer: '回答2',
        gradingStatus: 'pending',
        outcome: 'skipped',
        earnedScore: 0,
        maxScore: 4,
        note: '',
        noteUpdatedAt: 0,
      },
      historyStat: undefined,
    })
    const gradingPreset = PROMPT_PRESETS.find((p) => p.id === 'case_grading')
    expect(gradingPreset).toBeTruthy()
    const md = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: '2026年真题',
      entries: [entry1, entry2],
      kpById,
      caseMaterials: pack.caseMaterials,
      template: gradingPreset?.text,
      scopeLabel: '待自评主观题',
    })
    const bgMatches = md.match(/## 案例背景｜2026年 案例4/g) ?? []
    expect(bgMatches).toHaveLength(1)
    expect(md).toContain('附带图示：消防给水系统原理示意图')
    expect(md).toContain('回答1')
    expect(md).toContain('回答2')
  })

  it('searches case background text & filters by indefinite_choice / short_answer, and exports subjective markdown notes', () => {
    const pack = makeMiniCasePack()
    const bgHits = searchQuestions({
      questions: pack.questions,
      caseMaterials: pack.caseMaterials,
      query: '高位消防水箱',
      scope: 'all',
      typeFilter: 'all',
      yearFilter: 'all',
      questionNotes: {},
    })
    expect(bgHits.length).toBe(4)
    expect(bgHits[0]?.matchedFields).toContain('background')

    const subjOnly = searchQuestions({
      questions: pack.questions,
      caseMaterials: pack.caseMaterials,
      query: '高位消防水箱',
      scope: 'all',
      typeFilter: 'short_answer',
      yearFilter: 'all',
      questionNotes: {},
    })
    expect(subjOnly.every((h) => h.question.type === 'short_answer')).toBe(true)

    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: {
        '910025': { canonicalId: 910025, text: '注意防火分区面积上限', updatedAt: 1000 },
      },
    }
    const handbook = buildNotesMarkdownHandbook({
      subjects: [
        {
          code: 'fire_case',
          name: '消防安全案例分析',
          shortName: '案例分析',
          exam: '一级注册消防工程师',
          file: 'data/fire_case.json',
          sha: 'test',
          questionCount: pack.questions.length,
          eligibleCount: pack.questions.length,
          kpCount: pack.knowledgePoints.length,
          years: ['2026'],
        },
      ],
      packs: { fire_case: pack },
      progress,
      scope: 'notes',
    })
    expect(handbook.markdown).toContain('注意防火分区面积上限')
    expect(handbook.markdown).toContain('主观简答')
    expect(handbook.markdown).toContain('防火分区超限')
  })
})

describe('real public/data/fire_case.json integrity & case_3_3 mock exam', () => {
  it('verifies 6 years (2021-2026), 120 points per year, 36 cases, 247 questions, and 12 existing diagrams', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const sub = manifest.subjects.find((s) => s.code === 'fire_case')
    expect(sub).toBeTruthy()
    const pack = validateSubjectPack(JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, sub!.file), 'utf-8')), sub!)

    expect(pack.caseMaterials).toHaveLength(36)
    expect(pack.questions).toHaveLength(247)
    expect(pack.knowledgePoints).toHaveLength(62)
    expect(pack.examConfig).toMatchObject({
      fullScore: 120,
      durationSec: 10800,
      mockPolicy: 'case_3_3',
    })

    let imageTotal = 0
    const caseById = new Map((pack.caseMaterials ?? []).map((cm) => [cm.id, cm]))
    for (const cm of pack.caseMaterials ?? []) {
      for (const rel of cm.imagePaths ?? []) {
        imageTotal += 1
        const abs = path.resolve(PUBLIC_DIR, rel.replace(/^\.\//, ''))
        expect(fs.existsSync(abs), `missing case image ${rel}`).toBe(true)
      }
      if (cm.imagePaths && cm.imagePaths.length > 0) {
        expect(cm.imageAltTexts?.length).toBe(cm.imagePaths.length)
        for (const alt of cm.imageAltTexts ?? []) {
          expect(alt.trim().length).toBeGreaterThan(4)
        }
      }
    }
    expect(imageTotal).toBe(12)

    const years = ['2026', '2025', '2024', '2023', '2022', '2021']
    for (const y of years) {
      const yQs = pack.questions.filter((q) => q.year === y)
      const totalPt = yQs.reduce((acc, q) => acc + getQuestionMaxScore(q), 0)
      expect(totalPt, `year ${y} total score`).toBe(120)
      const yCases = new Set(yQs.map((q) => q.caseId))
      expect(yCases.size, `year ${y} case count`).toBe(6)
      for (const cid of yCases) {
        expect(caseById.has(cid!), `missing caseMaterial ${cid}`).toBe(true)
      }
    }

    // Build case_3_3 mock exams (balanced + weak_first)
    const emptyStats = buildSubjectStats(pack, createEmptyProgress(), Date.now())
    const balanced = buildMockExamQuestions(pack.questions, emptyStats, {
      policy: 'case_3_3',
      strategy: 'balanced',
      seed: 'mock-2026-a',
    })
    const objCases = new Set(balanced.filter((q) => q.type === 'indefinite_choice').map((q) => q.caseId))
    const subjCases = new Set(balanced.filter((q) => q.type === 'short_answer').map((q) => q.caseId))
    expect(objCases.size).toBe(3)
    expect(subjCases.size).toBe(3)

    const weakFirst = buildMockExamQuestions(pack.questions, emptyStats, {
      policy: 'case_3_3',
      strategy: 'weak_first',
      seed: 'mock-2026-b',
    })
    expect(new Set(weakFirst.map((q) => q.caseId)).size).toBe(6)
  })

  it('enforces fire_case P1/P2/P3 content, notice, rubric, and formatting invariants', () => {
    const manifest = validateManifest(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/manifest.json'), 'utf-8')) as unknown,
    )
    const caseEntry = manifest.subjects.find((s) => s.code === 'fire_case')!
    const pack = validateSubjectPack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/fire_case.json'), 'utf-8')) as unknown,
      caseEntry,
    )

    const allTexts: string[] = []
    for (const cm of pack.caseMaterials ?? []) {
      allTexts.push(cm.content)
    }
    let noticeCount = 0
    for (const q of pack.questions) {
      allTexts.push(q.stem, q.explanation)
      if (q.referenceAnswer) allTexts.push(q.referenceAnswer)
      for (const opt of q.options) {
        expect(opt.text, `Q${q.id}:${opt.id} duplicate option prefix`).not.toMatch(/^[A-E][.．、]/)
        allTexts.push(opt.text)
      }
      if (q.notice) noticeCount += 1
      const blob = `${q.stem}\n${q.explanation}\n${q.referenceAnswer ?? ''}`
      if (/考点已过期|【新规】|新规规定/.test(blob)) {
        expect(q.notice, `Q${q.id} missing verification_pending notice`).toBeDefined()
      }
      if (q.type === 'short_answer') {
        expect(q.rubric?.length ?? 0, `Q${q.id} rubric count >= 2`).toBeGreaterThanOrEqual(2)
        expect(q.referenceAnswer ?? '', `Q${q.id} no leading 答：`).not.toMatch(/^答：/)
        for (const r of q.rubric ?? []) {
          allTexts.push(r.text)
          expect(r.keywords?.length ?? 0, `Q${q.id}:${r.id} keywords non-empty`).toBeGreaterThan(0)
        }
      }
    }
    expect(noticeCount).toBe(14)

    for (const txt of allTexts) {
      expect(txt).not.toContain('"')
      expect(txt).not.toContain('㎡')
      expect(txt).not.toContain('°C')
      expect(txt).not.toMatch(/[\d\s/／每]m[23](?![0-9A-Za-z])/)
      expect((txt.match(/“/g) ?? []).length).toBe((txt.match(/”/g) ?? []).length)
      expect(txt).not.toMatch(/洒水喷头头|警铃声声强|顶板的距不大于|情况的进行确认|建筑（室）室|（可写）/)
    }
    expect(pack.questions.find((q) => q.id === 910155)?.kpIds[0]).toBe(961)
    expect(pack.questions.find((q) => q.id === 910139)?.explanation).not.toContain('如图')
  })

  it('verifies current fire-code review writebacks across all 14 flagged questions', () => {
    const manifest = validateManifest(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/manifest.json'), 'utf-8')) as unknown,
    )
    const caseEntry = manifest.subjects.find((s) => s.code === 'fire_case')!
    const pack = validateSubjectPack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/fire_case.json'), 'utf-8')) as unknown,
      caseEntry,
    )
    const byId = new Map(pack.questions.map((q) => [q.id, q]))
    const flagged = pack.questions.filter((q) => q.notice)
    expect(flagged).toHaveLength(14)
    for (const q of flagged) {
      const notice = q.notice!
      expect(notice.level).toBe('verification_pending')
      expect(notice.detail).not.toContain('"')
      expect(notice.detail).not.toContain('㎡')
      expect((notice.detail.match(/“/g) ?? []).length).toBe((notice.detail.match(/”/g) ?? []).length)
    }

    const q195 = byId.get(910195)!
    expect(q195.referenceAnswer).toContain('直通室外地面的楼层')
    expect(q195.referenceAnswer).toContain('无开口的防火隔墙')
    expect(q195.referenceAnswer).not.toContain('考点已过期')
    expect(q195.rubric?.reduce((s, r) => s + r.score, 0)).toBe(4)

    const q244 = byId.get(910244)!
    expect(q244.referenceAnswer).toContain('直接服务于生产')
    expect(q244.referenceAnswer).toContain('2.00h')
    expect(q244.rubric).toHaveLength(4)
    expect(q244.rubric?.every((r) => !r.text.includes('考点已过期'))).toBe(true)
    expect(q244.rubric?.reduce((s, r) => s + r.score, 0)).toBe(4)

    const q026 = byId.get(910026)!
    expect(q026.referenceAnswer).not.toContain('地上：1个防火分区地下一层')
    expect(q026.referenceAnswer).toContain('地上各层：每层至少划分1个防火分区')
    expect(q026.rubric?.reduce((s, r) => s + r.score, 0)).toBe(4)

    const q197 = byId.get(910197)!
    expect(q197.referenceAnswer).toContain('11.0.19')
    expect(q197.rubric).toHaveLength(5)
    expect(q197.rubric?.every((r) => !r.text.includes('消火栓按钮'))).toBe(true)
    expect(q197.rubric?.reduce((s, r) => s + r.score, 0)).toBe(4)

    const q175 = byId.get(910175)!
    expect(q175.explanation).toContain('4.5m×10%')
    expect(q175.explanation).not.toContain('600mm＞5.4m×10%')

    expect(byId.get(910169)?.notice?.detail).toContain('B2')
    expect(byId.get(910176)?.notice?.label).toContain('已复核')
    expect(byId.get(910029)?.rubric?.[3]?.text).toContain('12.76m²')
  })

  it('validates fire_case_lectures.json 62 lectures (901-962) and all 247 question lectureRef anchors', () => {
    const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
    const caseEntry = manifest.subjects.find((s) => s.code === 'fire_case')!
    expect(caseEntry.lectureFile).toBe('data/fire_case_lectures.json')
    expect(caseEntry.lectureSha).toBeTruthy()

    const pack = validateSubjectPack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, caseEntry.file), 'utf-8')),
      caseEntry,
    )
    const lecturePack = validateLecturePack(
      JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, caseEntry.lectureFile!), 'utf-8')),
      'fire_case',
    )
    expect(lecturePack.schemaVersion).toBe(1)
    expect(lecturePack.subjectCode).toBe('fire_case')
    expect(lecturePack.lectures).toHaveLength(62)
    expect(lecturePack.lectures.map((l) => l.kpId)).toEqual(Array.from({ length: 62 }, (_, i) => 901 + i))

    const lecMap = new Map(lecturePack.lectures.map((l) => [l.kpId, l]))
    for (const q of pack.questions) {
      expect(q.lectureRef, `Q${q.id} missing lectureRef`).toBeDefined()
      const lec = lecMap.get(q.lectureRef!.kpId)
      expect(lec, `Q${q.id} missing target lecture ${q.lectureRef!.kpId}`).toBeDefined()
      expect(lec!.sections.some((s) => s.id === q.lectureRef!.sectionId)).toBe(true)
    }
  })
})
