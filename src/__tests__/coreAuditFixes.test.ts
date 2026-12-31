import { describe, expect, it } from 'vitest'
import {
  applyChangeRunMode,
  applyChangeTextAnswer,
  applyDraftPatch,
  applyToggleFlag,
  applyToggleOption,
} from '../hooks/progress/activeRunMutations'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import {
  MAX_ACTIVE_RUNS,
  MAX_QUESTION_NOTES,
  MAX_RUN_TOMBSTONES,
  sanitizeProgressWithReport,
} from '../lib/progressSanitize'
import { createEmptyProgress, mergeProgress } from '../lib/merge'
import { mergeReviewNoteIntoCanonicalNote } from '../lib/noteMerge'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import { MAX_NOTE_TEXT_LEN, validateSettledRun } from '../lib/sanitize/validateRuns'
import { validateActiveRun } from '../lib/sanitize/validateActive'
import { buildSnippetAround, splitHighlightSegments } from '../lib/search/common'
import { filterMaskableTables, extractMaskableTables } from '../lib/tableDrill'
import { splitMaskableTableCell } from '../lib/tableMask'
import type {
  ActiveRun,
  DraftItem,
  ManifestSubject,
  SettledRun,
  SubjectLecturePack,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

function makeActiveRun(id: string, overrides: Partial<ActiveRun> = {}): ActiveRun {
  return {
    id,
    subjectCode: 'fire_technical',
    title: '测试轮次',
    subtitle: '共 1 题',
    scopeKind: 'kp',
    mode: 'exam',
    questionIds: [1],
    currentIndex: 0,
    drafts: {},
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  }
}

function makeSettledRun(id: string, updatedAt = 200): SettledRun {
  return {
    id,
    subjectCode: 'fire_technical',
    title: '已交卷',
    subtitle: '共 1 题',
    scopeKind: 'kp',
    mode: 'exam',
    questionIds: [1],
    items: [
      {
        questionId: 1,
        canonicalId: 1,
        questionType: 'single_choice',
        selected: ['A'],
        correctOptionIds: ['A'],
        outcome: 'correct',
        earnedScore: 1,
        maxScore: 1,
        note: '',
        noteUpdatedAt: 0,
      },
    ],
    totalScore: 1,
    maxScore: 1,
    correctCount: 1,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 100,
    settledAt: 200,
    updatedAt,
  }
}

function makeProgress(activeRuns: Record<string, ActiveRun> = {}): SyncableProgress {
  return {
    ...createEmptyProgress(),
    schemaVersion: 2,
    updatedAt: 100,
    activeRuns,
  }
}

function makeExportPack(): SubjectPack {
  return {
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
        title: '第1讲 防火分区',
        kind: 'section',
        group: '教材精讲班',
        sourceTitle: '精讲',
        pageStart: 1,
        pageEnd: 2,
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
        stem: '关于防火分区的说法，正确的是（ ）。',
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
}

const EXPORT_SUBJECTS: ManifestSubject[] = [
  {
    code: 'fire_technical',
    name: '消防安全技术实务',
    shortName: '技术实务',
    exam: '一级注册消防工程师',
    file: 'data/fire_technical.json',
    sha: 'abcdef123456',
    questionCount: 1,
    eligibleCount: 1,
    kpCount: 1,
    years: ['2026'],
  },
]

function exportNote(noteText: string): string {
  const progress = createEmptyProgress()
  progress.questionNotes['101'] = { canonicalId: 101, text: noteText, updatedAt: 5000 }
  return buildNotesMarkdownHandbook({
    subjects: EXPORT_SUBJECTS,
    packs: { fire_technical: makeExportPack() },
    progress,
    scope: 'notes',
    nowMs: 6000,
  }).markdown
}

describe('CRDT mode switching and field-level draft registers (P1-3/P1-4)', () => {
  const runId = 'mode-merge-run'
  const draft: DraftItem = {
    selected: ['A'],
    excluded: [],
    note: '原始笔记',
    textAnswer: '原始作答',
    textAnswerUpdatedAt: 100,
    gradingStatus: 'self',
    rubricScores: { r1: 1 },
    selfGradedAt: 120,
    revealed: true,
    revealedAt: 120,
    flagged: true,
    updatedAt: 120,
  }

  it('does not roll back a mode switch when a stale peer performs a later ordinary edit', () => {
    const studyRun = makeActiveRun(runId, { mode: 'study', drafts: { 1: { ...draft } }, updatedAt: 120 })
    const study = makeProgress({ [runId]: studyRun })
    const examined = applyChangeRunMode(study, runId, 'exam', 200)
    const stalePeer = makeProgress({
      [runId]: {
        ...studyRun,
        updatedAt: 500,
        drafts: { 1: { ...draft, note: '旧端普通编辑', noteUpdatedAt: 500, updatedAt: 500 } },
      },
    })

    const mergedAB = mergeProgress(examined, stalePeer)
    const mergedBA = mergeProgress(stalePeer, examined)
    expect(mergedAB).toEqual(mergedBA)
    const mergedRun = mergedAB.activeRuns[runId]
    expect(mergedRun.mode).toBe('exam')
    expect(mergedRun.modeChangedAt).toBe(200)
    expect(mergedRun.updatedAt).toBe(500)
    expect(mergedRun.drafts[1]?.note).toBe('旧端普通编辑')
    const mergedDraft = mergedRun.drafts[1]
    expect(mergedDraft).not.toHaveProperty('revealed')
    expect(mergedDraft).not.toHaveProperty('revealedAt')
    expect(mergedDraft).not.toHaveProperty('gradingStatus')
    expect(mergedDraft).not.toHaveProperty('rubricScores')
    expect(mergedDraft).not.toHaveProperty('selfGradedAt')
    expect(mergedDraft).toMatchObject({ selected: ['A'], textAnswer: '原始作答', flagged: true })

    // A fresh reveal created after the mode switch survives even against the later stale edit.
    const freshReveal = applyDraftPatch(examined, {}, runId, 1, { revealed: true }, 220)
    const mergedFresh = mergeProgress(freshReveal, stalePeer)
    expect(mergedFresh.activeRuns[runId].drafts[1]).toMatchObject({ revealed: true, revealedAt: 220 })

    // Associativity/commutativity hold across mode-resolved snapshots.
    const third = applyDraftPatch(examined, {}, runId, 1, { flagged: false }, 230)
    expect(mergeProgress(mergedAB, third)).toEqual(mergeProgress(third, mergedAB))
    expect(mergeProgress(mergeProgress(examined, stalePeer), third)).toEqual(
      mergeProgress(examined, mergeProgress(stalePeer, third)),
    )
    expect(validateActiveRun(runId, mergeProgress(mergedAB, third).activeRuns[runId])).not.toBeNull()
  })

  it('resolves equal modeChangedAt ties associatively even with mixed legacy peers', () => {
    const snapshot = (mode: ActiveRun['mode'], modeChangedAt: number | undefined, updatedAt: number) => {
      const run = makeActiveRun(runId, {
        mode,
        updatedAt,
        ...(modeChangedAt !== undefined ? { modeChangedAt } : {}),
      })
      return makeProgress({ [runId]: run })
    }
    const a = snapshot('study', 200, 50)
    const b = snapshot('exam', undefined, 300)
    const c = snapshot('exam', 200, 100)
    const ab_c = mergeProgress(mergeProgress(a, b), c)
    const a_bc = mergeProgress(a, mergeProgress(b, c))
    const ac_b = mergeProgress(mergeProgress(a, c), b)
    expect(ab_c.activeRuns[runId].mode).toBe('study')
    expect(ab_c).toEqual(a_bc)
    expect(ab_c).toEqual(ac_b)
    expect(ab_c).toEqual(mergeProgress(c, mergeProgress(b, a)))
  })

  it('keeps selection and flag versions independent from text, note, and flag edits', () => {
    const baseRun = makeActiveRun(runId, {
      drafts: { 1: { selected: [], excluded: [], note: '', updatedAt: 100 } },
    })
    const base = makeProgress({ [runId]: baseRun })

    // Device A selects option A at t=200; Device B flags at t=300 from the same base.
    const selected = applyToggleOption(base, runId, 1, 'single_choice', 'A', 200).next
    const flagged = applyToggleFlag(base, runId, 1, 300)
    expect(selected.activeRuns[runId].drafts[1].selectionUpdatedAt).toBe(200)
    expect(flagged.activeRuns[runId].drafts[1].flaggedUpdatedAt).toBe(300)

    for (const merged of [mergeProgress(selected, flagged), mergeProgress(flagged, selected)]) {
      expect(merged.activeRuns[runId].drafts[1]).toMatchObject({
        selected: ['A'],
        flagged: true,
      })
    }

    // Reverse order: flag first, selection later.
    const flaggedEarly = applyToggleFlag(base, runId, 1, 200)
    const selectedLate = applyToggleOption(base, runId, 1, 'single_choice', 'A', 300).next
    for (const merged of [mergeProgress(flaggedEarly, selectedLate), mergeProgress(selectedLate, flaggedEarly)]) {
      expect(merged.activeRuns[runId].drafts[1]).toMatchObject({
        selected: ['A'],
        flagged: true,
      })
    }

    // A later text answer edit on one device must not overwrite a peer's newer selection.
    const textEdit = applyChangeTextAnswer(base, runId, 1, '我的作答', 400)
    for (const merged of [mergeProgress(selected, textEdit), mergeProgress(textEdit, selected)]) {
      expect(merged.activeRuns[runId].drafts[1]).toMatchObject({
        selected: ['A'],
        textAnswer: '我的作答',
        textAnswerUpdatedAt: 400,
      })
    }

    // Three-way merge (selection / flag / text) stays commutative, associative and idempotent.
    const mergedAB = mergeProgress(selected, flagged)
    expect(mergedAB).toEqual(mergeProgress(flagged, selected))
    expect(mergeProgress(mergedAB, mergedAB)).toEqual(mergedAB)
    expect(mergeProgress(mergedAB, textEdit)).toEqual(mergeProgress(textEdit, mergedAB))
    expect(mergeProgress(mergeProgress(selected, flagged), textEdit)).toEqual(
      mergeProgress(selected, mergeProgress(flagged, textEdit)),
    )
    const finalDraft = mergeProgress(mergeProgress(selected, flagged), textEdit).activeRuns[runId].drafts[1]
    expect(finalDraft).toMatchObject({ selected: ['A'], flagged: true, textAnswer: '我的作答' })
    // Persisted independent versions survive strict sanitization.
    const sanitized = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { [runId]: mergeProgress(mergeProgress(selected, flagged), textEdit).activeRuns[runId] },
    })
    expect(sanitized.droppedActiveRuns).toBe(0)
    expect(sanitized.progress.activeRuns[runId]?.drafts[1]).toMatchObject({
      selected: ['A'],
      flagged: true,
      selectionUpdatedAt: 200,
      flaggedUpdatedAt: 300,
    })
  })

  it('freezes legacy draft selection/flag versions when other fields advance', () => {
    const legacyDraft: DraftItem = { selected: ['A'], excluded: [], note: '', updatedAt: 100 }
    const base = makeProgress({ [runId]: makeActiveRun(runId, { drafts: { 1: legacyDraft } }) })
    // Text edit advances updatedAt while preserving the legacy selection timestamp.
    const edited = applyChangeTextAnswer(base, runId, 1, '补充作答', 500)
    expect(edited.activeRuns[runId].drafts[1]).toMatchObject({
      selected: ['A'],
      textAnswer: '补充作答',
      selectionUpdatedAt: 100,
      flaggedUpdatedAt: 100,
    })
    // Peer selects option B at t=300; the t=500 text edit must not overwrite it.
    const peerSelect = applyToggleOption(base, runId, 1, 'single_choice', 'B', 300).next
    const merged = mergeProgress(edited, peerSelect)
    expect(merged.activeRuns[runId].drafts[1].selected).toEqual(['B'])
    expect(merged.activeRuns[runId].drafts[1].textAnswer).toBe('补充作答')
  })

  it('records legacy currentIndexUpdatedAt when switching run mode', () => {
    const legacyRun = makeActiveRun('legacy-index', { mode: 'study', updatedAt: 120 })
    const switched = applyChangeRunMode(makeProgress({ 'legacy-index': legacyRun }), 'legacy-index', 'exam', 200)
    expect(switched.activeRuns['legacy-index']).toMatchObject({
      mode: 'exam',
      modeChangedAt: 200,
      currentIndexUpdatedAt: 120,
    })

    const trackedRun = makeActiveRun('tracked-index', {
      mode: 'study',
      updatedAt: 120,
      currentIndexUpdatedAt: 150,
    })
    const tracked = applyChangeRunMode(makeProgress({ 'tracked-index': trackedRun }), 'tracked-index', 'exam', 200)
    expect(tracked.activeRuns['tracked-index'].currentIndexUpdatedAt).toBe(150)
  })
})

describe('late settled note flush canonical id (P2-4)', () => {
  it('uses the settled item canonicalId instead of falling back to questionId or stale pack data', () => {
    const settledTarget: SettledRun = {
      ...makeSettledRun('late-note', 200),
      questionIds: [10],
      items: [
        {
          questionId: 10,
          canonicalId: 910010,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '作答',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 0,
      maxScore: 4,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 1,
      pendingCount: 1,
    }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { 'late-note': settledTarget },
    }

    const withoutPack = applyDraftPatch(progress, {}, 'late-note', 10, { note: '迟到笔记' }, 500)
    expect(withoutPack.questionNotes['910010']).toMatchObject({ canonicalId: 910010 })
    expect(withoutPack.questionNotes['10']).toBeUndefined()
    expect(withoutPack.settledRuns['late-note'].items[0]).toMatchObject({
      reviewNote: '迟到笔记',
      reviewNoteUpdatedAt: 500,
    })

    const stalePack = makeSampleSubjectPack()
    stalePack.questions = stalePack.questions.map((q) => (q.id === 10 ? { ...q, id: 10, canonicalId: 777 } : q))
    const withStalePack = applyDraftPatch(
      progress,
      { [stalePack.subject.code]: stalePack },
      'late-note',
      10,
      { note: '迟到笔记' },
      500,
    )
    expect(withStalePack.questionNotes['910010']).toMatchObject({ canonicalId: 910010 })
    expect(withStalePack.questionNotes['777']).toBeUndefined()
  })
})

describe('tableMask compound units and adjacent parameters (P2-1/P2-2)', () => {
  const maskedTexts = (text: string) =>
    splitMaskableTableCell(text)
      .filter((segment) => segment.masked)
      .map((segment) => segment.text)

  it('masks complete compound units and adjacent parameters without partial corruption', () => {
    expect(maskedTexts('500m³/(m²·h)')).toEqual(['500m³/(m²·h)'])
    expect(maskedTexts('700m³/(m².·h)')).toEqual(['700m³/(m².·h)'])
    expect(maskedTexts('3.5m²/人')).toEqual(['3.5m²/人'])
    expect(maskedTexts('10MV·A')).toEqual(['10MV·A'])
    expect(maskedTexts('0.5MPa/s')).toEqual(['0.5MPa/s'])
    expect(maskedTexts('12次/h')).toEqual(['12次/h'])
    expect(maskedTexts('9.5m/min')).toEqual(['9.5m/min'])
    expect(maskedTexts('0.75t/m³')).toEqual(['0.75t/m³'])
    expect(maskedTexts('2~7.5m/min')).toEqual(['2~7.5m/min'])
    expect(maskedTexts('35~500kV')).toEqual(['35~500kV'])
    expect(maskedTexts('0.2m²/人')).toEqual(['0.2m²/人'])
    expect(maskedTexts('4L/(min·m²)')).toEqual(['4L/(min·m²)'])
    expect(maskedTexts('55s2s1min2min')).toEqual(['55s', '2s', '1min', '2min'])
    // Existing year/list/standard guard behavior is preserved.
    expect(maskedTexts('1A、21B')).toEqual([])
    expect(maskedTexts('2020~2025年')).toEqual([])
  })
})

describe('tableDrill fallback and Unicode search highlights (P3 core)', () => {
  it('falls back to block.text for table search when table.rows is empty', () => {
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-05',
      baseline: 'test',
      subject: { code: 'fire_technical', name: '技术实务', shortName: '技术实务', exam: '一消' },
      years: ['2026'],
      knowledgePoints: [
        {
          id: 1,
          code: 'L01',
          title: '第01讲 测试',
          kind: 'section',
          group: 'G',
          sourceTitle: 'S',
          pageStart: 1,
          pageEnd: 1,
        },
      ],
      questions: [],
    }
    const lecturePack: SubjectLecturePack = {
      schemaVersion: 1,
      subjectCode: 'fire_technical',
      sourceTitle: 'S',
      lectures: [
        {
          kpId: 1,
          code: 'L01',
          lessonNo: 1,
          title: '第01讲 测试',
          chapter: '章节',
          pageStart: 1,
          pageEnd: 1,
          outline: [],
          sections: [
            {
              id: 's1',
              title: '表格',
              pageStart: 1,
              pageEnd: 1,
              blocks: [
                {
                  kind: 'table',
                  page: 1,
                  text: '| 项目 | 数值 |\n| --- | --- |\n| 速度 | 12m |',
                  table: { rows: [] },
                },
              ],
            },
          ],
        },
      ],
    }
    const entries = extractMaskableTables(pack, lecturePack)
    expect(entries).toHaveLength(1)
    expect(entries[0].searchText).toContain('12m')
    expect(
      filterMaskableTables(entries, { category: '全部', starredOnly: false, starredSet: new Set(), query: '12m' }),
    ).toHaveLength(1)
  })

  it('keeps highlight and snippet windows aligned when Unicode lowercasing changes length (İ)', () => {
    expect(splitHighlightSegments('火源İ点', ['İ'])).toEqual([
      { text: '火源', hit: false },
      { text: 'İ', hit: true },
      { text: '点', hit: false },
    ])
    expect(splitHighlightSegments('AİB', ['i'])).toEqual([
      { text: 'A', hit: false },
      { text: 'İ', hit: true },
      { text: 'B', hit: false },
    ])
    const clean = `İ${'a'.repeat(60)}目标${'b'.repeat(60)}`
    expect(buildSnippetAround(clean, ['目标'], 20)).toBe(`…${clean.slice(54, 74)}…`)
  })
})

describe('exportNotes dangerous link sanitization (P1-5)', () => {
  it('neutralizes list/blockquote reference definitions and newline/nested targets', () => {
    const markdown = exportNote(
      [
        '- [evil]: javascript:alert(1)',
        '> [quoted]: javascript:alert(2)',
        '1. [ordered]: data:text/html,hi',
        '> - [nested]: javascript:alert(3)',
        '[x](https://ok',
        '[evil](javascript:alert(4)))',
        '[y](https://ok [inner](javascript:alert(5)))',
      ].join('\n'),
    )
    expect(markdown).not.toContain('javascript:alert')
    expect(markdown).toContain('\\[evil]:')
    expect(markdown).toContain('\\[quoted]:')
    expect(markdown).toContain('\\[ordered]:')
    expect(markdown).toContain('\\[nested]:')
    expect(markdown).toContain('[x](#blocked-link)')
    expect(markdown).toContain('[y](#blocked-link)')
    expect(markdown).not.toMatch(/(?<!\\)\[evil\]:/)
  })

  it('skips fenced and inline code, preserves safe links, and normalizes lone CR', () => {
    const markdown = exportNote(
      [
        '```',
        '[x](javascript:alert(1))',
        '<script>alert(1)</script>',
        '[r]: javascript:alert(2)',
        '```',
        '`[inline](javascript:alert(3))` 与 `<b>raw</b>`',
        '[ok](https://example.com/a_(b))',
        '原笔记\r[cr]: javascript:alert(4)',
      ].join('\n'),
    )
    expect(markdown).toContain('[x](javascript:alert(1))')
    expect(markdown).toContain('<script>alert(1)</script>')
    expect(markdown).toContain('[r]: javascript:alert(2)')
    expect(markdown).toContain('`[inline](javascript:alert(3))`')
    expect(markdown).toContain('`<b>raw</b>`')
    expect(markdown).toContain('[ok](https://example.com/a_(b))')
    expect(markdown).toContain('\\[cr]:')
    expect(markdown).not.toMatch(/(?<!\\)\[cr\]:/)
    // Code contents are preserved; only the non-code newline link was blocked.
    expect(markdown).not.toContain('[inline](#blocked-link)')
  })

  it('handles thousands of unclosed opening brackets without quadratic scanning', () => {
    const started = Date.now()
    const markdown = exportNote(`${'['.repeat(12_000)}尾部`)
    expect(markdown).toContain('尾部')
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('exportNotes structured note segments and review dedupe (P2-6)', () => {
  it('splits all run/review sections, preserves history, and clears internal tags', () => {
    const markdown = exportNote(
      '历史笔记\n[本轮笔记] 第一轮思路\n[复盘补记] 历史复盘\n[本轮笔记] 第二轮思路\n[复盘补记] 最新复盘',
    )
    for (const fragment of ['历史笔记', '第一轮思路', '第二轮思路', '历史复盘', '最新复盘']) {
      expect(markdown.match(new RegExp(fragment, 'g')) ?? []).toHaveLength(1)
    }
    expect(markdown).not.toContain('[本轮笔记]')
    expect(markdown).not.toContain('[复盘补记]')
    expect(markdown.indexOf('历史复盘')).toBeLessThan(markdown.indexOf('最新复盘'))
  })

  it('does not treat a bare substring as an already-merged review segment', () => {
    const existing = '这段复盘文字并不是带标签的复盘段'
    const merged = mergeReviewNoteIntoCanonicalNote({
      existingCanonicalText: existing,
      originalNote: '',
      prevReviewNote: '',
      nextReviewNote: '复盘',
    })
    expect(merged).toBe(`${existing}\n[复盘补记] 复盘`)

    const alreadyTagged = `${existing}\n[复盘补记] 复盘`
    expect(
      mergeReviewNoteIntoCanonicalNote({
        existingCanonicalText: alreadyTagged,
        originalNote: '',
        prevReviewNote: '',
        nextReviewNote: '复盘',
      }),
    ).toBe(alreadyTagged)

    // A longer tagged segment is not the same boundary-delimited segment.
    const longer = `${existing}\n[复盘补记] 复盘更详细`
    expect(
      mergeReviewNoteIntoCanonicalNote({
        existingCanonicalText: longer,
        originalNote: '',
        prevReviewNote: '',
        nextReviewNote: '复盘',
      }),
    ).toBe(`${longer}\n[复盘补记] 复盘`)
  })
})

describe('rubricScores whitelist and settled validation (P2-3)', () => {
  it('filters unknown rubric keys before settlement so strict sanitization keeps the run', () => {
    const pack = makeSampleSubjectPack()
    const questionId = 3
    const run: ActiveRun = makeActiveRun('rubric-whitelist-run', {
      subjectCode: pack.subject.code,
      mode: 'study',
      questionIds: [questionId],
      drafts: {
        [questionId]: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '仅答第一要点',
          textAnswerUpdatedAt: 100,
          gradingStatus: 'self',
          rubricScores: { r1: 1, r2: 0, ghost: 1 },
          selfGradedAt: 120,
          updatedAt: 120,
        },
      },
    })
    const { settled } = buildSettledRunFromActive(run, pack, {}, { now: 300 })
    expect(settled).not.toBeNull()
    expect(settled!.items[0].rubricScores).toEqual({ r1: 1, r2: 0 })
    expect(settled!.items[0].earnedScore).toBe(2)
    expect(validateSettledRun(settled!.id, settled)).not.toBeNull()

    const report = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { [settled!.id]: settled },
    })
    expect(report.droppedSettledRuns).toBe(0)
    expect(report.progress.settledRuns[settled!.id]?.items[0].rubricScores).toEqual({ r1: 1, r2: 0 })
  })
})

describe('progress sanitization orphan markers and bounds (P2-5/P3 core)', () => {
  it('keeps a valid active draft when an orphan restoration marker has no settled run', () => {
    const draftRun = makeActiveRun('draft-run', {
      drafts: { 1: { selected: ['A'], excluded: [], note: '', updatedAt: 100 } },
    })
    const report = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { 'draft-run': draftRun },
      restoredRunIds: { 'draft-run': 500 },
    })
    expect(report.progress.activeRuns['draft-run']).toBeDefined()
    expect(report.progress.restoredRunIds).toBeUndefined()

    const reportWithSettled = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { 'draft-run': draftRun },
      settledRuns: { 'draft-run': makeSettledRun('draft-run', 500) },
      restoredRunIds: { 'draft-run': 500 },
    })
    expect(reportWithSettled.progress.activeRuns['draft-run']).toBeUndefined()
    expect(reportWithSettled.progress.settledRuns['draft-run']).toBeDefined()
    expect(reportWithSettled.progress.restoredRunIds).toEqual({ 'draft-run': 500 })
  })

  it('drops oversized notes and prompt template while preserving valid nearby data', () => {
    const report = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: {
        '1': { canonicalId: 1, text: 'x'.repeat(MAX_NOTE_TEXT_LEN + 1), updatedAt: 100 },
        '2': { canonicalId: 2, text: '正常笔记', updatedAt: 100 },
      },
      promptTemplate: { text: 'p'.repeat(MAX_NOTE_TEXT_LEN + 1), updatedAt: 100 },
    })
    expect(report.progress.questionNotes['1']).toBeUndefined()
    expect(report.progress.questionNotes['2']?.text).toBe('正常笔记')
    expect(report.droppedNotes).toBe(1)
    expect(report.progress.promptTemplate).toBeUndefined()
    expect(report.droppedMeta).toBe(1)

    const oversizedDraftRun = makeActiveRun('draft-too-long', {
      drafts: { 1: { selected: [], excluded: [], note: 'n'.repeat(MAX_NOTE_TEXT_LEN + 1), updatedAt: 100 } },
    })
    const draftReport = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: { 'draft-too-long': oversizedDraftRun },
    })
    expect(draftReport.droppedActiveRuns).toBe(1)
    expect(draftReport.droppedRunSnapshots?.[0]).toMatchObject({ kind: 'active', runId: 'draft-too-long' })

    const oversizedReviewRun = makeSettledRun('review-too-long')
    oversizedReviewRun.items[0] = {
      ...oversizedReviewRun.items[0],
      reviewNote: 'r'.repeat(MAX_NOTE_TEXT_LEN + 1),
      reviewNoteUpdatedAt: 100,
    }
    const settledReport = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { 'review-too-long': oversizedReviewRun },
    })
    expect(settledReport.droppedSettledRuns).toBe(1)
    expect(settledReport.droppedRunSnapshots?.[0]).toMatchObject({ kind: 'settled', runId: 'review-too-long' })
  })

  it('caps entry counts deterministically and reports dropped entries', () => {
    const manyActive: Record<string, ActiveRun> = {}
    for (let i = 0; i < MAX_ACTIVE_RUNS + 2; i += 1) {
      const id = `run-${String(i).padStart(5, '0')}`
      manyActive[id] = makeActiveRun(id, { updatedAt: i + 1 })
    }
    const activeReport = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      activeRuns: manyActive,
    })
    expect(Object.keys(activeReport.progress.activeRuns)).toHaveLength(MAX_ACTIVE_RUNS)
    expect(activeReport.droppedActiveRuns).toBe(2)
    expect(activeReport.droppedRunSnapshots).toHaveLength(2)
    expect(activeReport.progress.activeRuns['run-00000']).toBeUndefined()
    expect(activeReport.progress.activeRuns[`run-${String(MAX_ACTIVE_RUNS + 1).padStart(5, '0')}`]).toBeDefined()

    const manyNotes: SyncableProgress['questionNotes'] = {}
    for (let i = 0; i < MAX_QUESTION_NOTES + 2; i += 1) {
      manyNotes[String(i + 1)] = { canonicalId: i + 1, text: `笔记${i}`, updatedAt: i + 1 }
    }
    const notesReport = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: manyNotes,
    })
    expect(Object.keys(notesReport.progress.questionNotes)).toHaveLength(MAX_QUESTION_NOTES)
    expect(notesReport.droppedNotes).toBe(2)
    expect(notesReport.progress.questionNotes['1']).toBeUndefined()
    expect(notesReport.progress.questionNotes[String(MAX_QUESTION_NOTES + 2)]).toBeDefined()

    const manyDeleted: Record<string, number> = {}
    for (let i = 0; i < MAX_RUN_TOMBSTONES + 2; i += 1) {
      manyDeleted[`deleted-${String(i).padStart(5, '0')}`] = i + 1
    }
    const deletedReport = sanitizeProgressWithReport({
      ...createEmptyProgress(),
      schemaVersion: 2,
      deletedRunIds: manyDeleted,
    })
    expect(Object.keys(deletedReport.progress.deletedRunIds)).toHaveLength(MAX_RUN_TOMBSTONES)
    expect(deletedReport.droppedDeletedIds).toBe(2)
    expect(deletedReport.progress.deletedRunIds['deleted-00000']).toBeUndefined()
  })
})
