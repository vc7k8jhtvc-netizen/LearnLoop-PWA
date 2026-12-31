import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearHomeTabStateCacheForTests,
  getAnnualTabState,
  getBankTabState,
  getKpTabState,
  getSearchTabState,
  setAnnualTabState,
  setBankTabState,
  setKpTabState,
  setSearchTabState,
} from '../components/home/homeTabStateCache'
import { WrongBankTab, type BankFilterMode } from '../components/home/WrongBankTab'
import { AnnualPapersTab } from '../components/home/AnnualPapersTab'
import { QuestionOptionList } from '../components/practice/QuestionOptionList'
import { HistoryView } from '../components/HistoryView'
import { AiAssistantModal } from '../components/practice/AiAssistantModal'
import { AiGradeImportModal } from '../components/practice/AiGradeImportModal'
import {
  computeExtendedGridCounts,
  computeFilteredQuestionIndices,
  computeQuestionGridCounts,
  resolveSteppedQuestionIndex,
} from '../components/practice/QuestionGridPanel'
import { SettingsView } from '../components/SettingsView'
import { AppearancePreferencesCard } from '../components/settings/AppearancePreferencesCard'
import { CloudSyncSettingsCard } from '../components/settings/CloudSyncSettingsCard'
import { AiAssistantSettingsCard } from '../components/settings/AiAssistantSettingsCard'
import { applyChangeRunMode, isPristineActiveRun } from '../hooks/progress/activeRunMutations'
import { useHomeRunActions } from '../hooks/progress/useHomeRunActions'
import { parseHashToRoute, routeToHash } from '../hooks/useHashRoute'
import { saveAiConfig } from '../lib/aiConfig'
import { mergeDraftItem } from '../lib/merge/crdtRuns'
import { cloneDraftItem } from '../lib/merge/fingerprint'
import { createEmptyProgress } from '../lib/progressSanitize'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import { validateActiveRun } from '../lib/sanitize/validateRuns'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  LocalSettings,
  ManifestSubject,
  SettledItem,
  SettledRun,
  SyncableProgress,
} from '../types'
import {
  type MiniDomHandle,
  MiniEvent,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const { fakeIdb } = vi.hoisted(() => ({ fakeIdb: new Map<string, unknown>() }))

vi.mock('../lib/idbClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/idbClient')>('../lib/idbClient')
  return {
    ...actual,
    hasIndexedDb: () => true,
    idbGetRaw: async (key: string) => fakeIdb.get(key),
    idbPutRaw: async (key: string, value: unknown) => {
      fakeIdb.set(key, value)
    },
    idbUpdateRaw: async (key: string, update: (current: unknown) => unknown) => {
      const current = fakeIdb.get(key)
      const next = update(current)
      if (next === current) return
      if (next === undefined) fakeIdb.delete(key)
      else fakeIdb.set(key, next)
    },
    idbDeleteRaw: async (key: string) => {
      fakeIdb.delete(key)
    },
  }
})

const VALID_AI_CONFIG = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-test-secret-1234',
  reasoningEffort: 'none' as const,
  temperature: 0.2,
  showCitations: false,
}

function makeActiveRun(overrides?: Partial<ActiveRun>): ActiveRun {
  return {
    id: 'run-ux-1',
    subjectCode: 'fire_technical',
    title: '专项练习',
    subtitle: '共 2 题',
    scopeKind: 'kp',
    mode: 'study',
    questionIds: [101, 102],
    currentIndex: 0,
    currentIndexUpdatedAt: 100,
    drafts: {},
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  }
}

describe('UX improvements — data model, CRDT merge, and run mutations', () => {
  it('validates, clones, merges (commutative/associative LWW), and settles draft mistakeAnnotation', () => {
    const rawRun = {
      ...makeActiveRun({
        drafts: {
          101: {
            selected: ['B'],
            excluded: [],
            note: '当时误选',
            revealed: true,
            updatedAt: 1000,
            mistakeAnnotation: { reasons: ['careless_reading'], note: '漏看否字', updatedAt: 1200 },
          },
        },
      }),
    }
    const validatedRun = validateActiveRun('run-ux-1', rawRun)
    const validated = validatedRun?.drafts[101]
    expect(validated?.mistakeAnnotation).toEqual({
      reasons: ['careless_reading'],
      note: '漏看否字',
      updatedAt: 1200,
    })

    const cloned = cloneDraftItem(validated!)
    expect(cloned.mistakeAnnotation).toEqual(validated?.mistakeAnnotation)
    expect(cloned.mistakeAnnotation).not.toBe(validated?.mistakeAnnotation)

    const a: DraftItem = {
      selected: ['B'],
      excluded: [],
      note: '',
      updatedAt: 1000,
      mistakeAnnotation: { reasons: ['careless_reading'], note: '旧', updatedAt: 100 },
    }
    const b: DraftItem = {
      selected: ['B'],
      excluded: [],
      note: '',
      updatedAt: 1000,
      mistakeAnnotation: { reasons: ['memory_error'], note: '新', updatedAt: 200 },
    }
    const c: DraftItem = {
      selected: ['B'],
      excluded: [],
      note: '',
      updatedAt: 1000,
      mistakeAnnotation: { reasons: ['concept_confused'], note: '同戳A', updatedAt: 200 },
    }
    expect(mergeDraftItem(a, b).mistakeAnnotation).toEqual(b.mistakeAnnotation)
    expect(mergeDraftItem(b, a).mistakeAnnotation).toEqual(b.mistakeAnnotation)
    expect(mergeDraftItem(b, c).mistakeAnnotation).toEqual(mergeDraftItem(c, b).mistakeAnnotation)
    expect(mergeDraftItem(mergeDraftItem(a, b), c).mistakeAnnotation).toEqual(
      mergeDraftItem(a, mergeDraftItem(b, c)).mistakeAnnotation,
    )

    const pack = makeSampleSubjectPack()
    const q = pack.questions[0]
    const active = makeActiveRun({
      subjectCode: pack.subject.code,
      questionIds: [q.id],
      drafts: {
        [q.id]: {
          ...b,
          revealed: true,
        },
      },
    })
    const { settled } = buildSettledRunFromActive(active, pack, {}, { now: 2000 })
    expect(settled?.items[0]?.mistakeAnnotation).toEqual(b.mistakeAnnotation)
  })

  it('switches mode on non-mock runs only and detects pristine active runs accurately', () => {
    const base = createEmptyProgress()
    const kpRun = makeActiveRun({ id: 'kp-1', scopeKind: 'kp', mode: 'exam' })
    const mockRun = makeActiveRun({ id: 'mock-1', scopeKind: 'mock', mode: 'exam' })
    const withRuns: SyncableProgress = {
      ...base,
      activeRuns: { 'kp-1': kpRun, 'mock-1': mockRun },
    }

    const switched = applyChangeRunMode(withRuns, 'kp-1', 'study', 500)
    expect(switched.activeRuns['kp-1'].mode).toBe('study')
    const mockUnchanged = applyChangeRunMode(withRuns, 'mock-1', 'study', 500)
    expect(mockUnchanged).toBe(withRuns)

    expect(isPristineActiveRun(kpRun)).toBe(true)
    expect(
      isPristineActiveRun({ ...kpRun, drafts: { 101: { selected: ['A'], excluded: [], note: '', updatedAt: 2 } } }),
    ).toBe(false)
    expect(
      isPristineActiveRun({ ...kpRun, drafts: { 101: { selected: [], excluded: [], note: '有笔记', updatedAt: 2 } } }),
    ).toBe(false)
    expect(
      isPristineActiveRun({
        ...kpRun,
        drafts: {
          101: {
            selected: [],
            excluded: [],
            note: '',
            updatedAt: 2,
            mistakeAnnotation: { reasons: ['memory_error'], note: '', updatedAt: 3 },
          },
        },
      }),
    ).toBe(false)
  })

  it('auto-resumes matching unshuffled non-mock drafts and batch-abandons drafts via useHomeRunActions', () => {
    const dom = installMiniDom()
    try {
      const pack = makeSampleSubjectPack()
      const qIds = [pack.questions[0].id, pack.questions[1].id]
      const existing = makeActiveRun({
        id: 'existing-run',
        subjectCode: pack.subject.code,
        title: '讲义专项',
        scopeKind: 'kp',
        mode: 'exam',
        questionIds: qIds,
      })
      const progressRef: { current: SyncableProgress } = {
        current: {
          ...createEmptyProgress(),
          activeRuns: {
            [existing.id]: existing,
            'other-1': makeActiveRun({ id: 'other-1', title: '其他1' }),
          },
        },
      }
      const settingsRef = {
        current: { ...DEFAULT_LOCAL_SETTINGS, defaultMode: 'exam' as const, shuffleQuestions: false },
      }
      const packsRef = { current: { [pack.subject.code]: pack } }
      const commitProgress = vi.fn((updater: (p: SyncableProgress) => SyncableProgress) => {
        progressRef.current = updater(progressRef.current)
      })
      const onNavigateToPractice = vi.fn()
      const notify = vi.fn()
      const hook = renderHook(
        () =>
          useHomeRunActions({
            currentSubjectCode: pack.subject.code,
            packsRef,
            progressRef,
            settingsRef,
            commitProgress,
            setCurrentSubjectCode: vi.fn(),
            onNavigateToPractice,
            notify,
          }),
        {},
        dom,
      )

      hook.result.current.handleStartRun({
        title: '讲义专项',
        subtitle: '2 题',
        scopeKind: 'kp',
        questionIds: qIds,
      })
      expect(onNavigateToPractice).toHaveBeenCalledWith('existing-run', false)
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已为你续接'), 'info')

      // Shuffle disables auto-resume
      settingsRef.current = { ...settingsRef.current, shuffleQuestions: true }
      hook.result.current.handleStartRun({
        title: '讲义专项',
        subtitle: '2 题',
        scopeKind: 'kp',
        questionIds: qIds,
      })
      expect(onNavigateToPractice).toHaveBeenCalledTimes(2)
      expect(onNavigateToPractice.mock.calls[1][0]).not.toBe('existing-run')

      // Batch abandon
      hook.result.current.handleAbandonRuns(['existing-run', 'other-1'], { silent: true })
      expect(progressRef.current.activeRuns['existing-run']).toBeUndefined()
      expect(progressRef.current.activeRuns['other-1']).toBeUndefined()
    } finally {
      dom.teardown()
    }
  })
})

describe('UX improvements — grid filtering, tab cache, and routes', () => {
  it('computes extended grid counts and steps cleanly through filtered indices', () => {
    const pack = makeSampleSubjectPack()
    const [q1, q2, q3] = pack.questions
    const activeRun = makeActiveRun({
      subjectCode: pack.subject.code,
      mode: 'study',
      questionIds: [q1.id, q2.id, q3.id],
      drafts: {
        [q1.id]: { selected: ['B'], excluded: [], note: '笔记1', flagged: true, revealed: true, updatedAt: 1 },
        [q2.id]: { selected: [], excluded: [], note: '', revealed: false, updatedAt: 1 },
        [q3.id]: {
          selected: [],
          excluded: [],
          note: '',
          textAnswer: '要点',
          revealed: true,
          gradingStatus: 'pending',
          updatedAt: 1,
        },
      },
    })
    const base = computeQuestionGridCounts({
      questions: [q1, q2, q3],
      noteDraft: '',
      activeRun,
      settledByQid: new Map<number, SettledItem>(),
    })
    expect(Object.keys(base).sort()).toEqual(['all', 'flagged', 'notes', 'wrong'])

    expect(base.all).toBe(3)
    expect(base.wrong).toBe(1)

    const ext = computeExtendedGridCounts({
      questions: [q1, q2, q3],
      noteDraft: '',
      activeRun,
      settledByQid: new Map<number, SettledItem>(),
    })
    expect(ext.unanswered).toBe(1)
    expect(ext.pending).toBe(1)
    expect(ext.flagged).toBe(1)
    expect(ext.notes).toBe(1)
    expect(ext.wrong).toBe(1)

    const wrongIndices = computeFilteredQuestionIndices({
      questions: [q1, q2, q3],
      noteDraft: '',
      gridFilter: 'wrong',
      activeRun,
      settledByQid: new Map<number, SettledItem>(),
    })
    // q3 is a pending subjective answer, not a wrong item.
    expect(wrongIndices).toEqual([0])
    expect(resolveSteppedQuestionIndex(wrongIndices, 0, 'next')).toBeNull()
    expect(resolveSteppedQuestionIndex(wrongIndices, 2, 'prev')).toBe(0)
    expect(resolveSteppedQuestionIndex(wrongIndices, 1, 'next')).toBeNull()
    expect(resolveSteppedQuestionIndex(wrongIndices, 1, 'prev')).toBe(0)
    expect(resolveSteppedQuestionIndex(wrongIndices, 0, 'prev')).toBeNull()
  })

  it('excludes skipped and pending settled items from grid wrong counts and filtering', () => {
    const pack = makeSampleSubjectPack()
    const [q1, q2, q3, q4] = pack.questions
    const settledByQid = new Map<number, SettledItem>([
      [
        q1.id,
        {
          questionId: q1.id,
          canonicalId: q1.canonicalId,
          questionType: q1.type,
          selected: ['B'],
          correctOptionIds: q1.correctOptionIds,
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      [
        q2.id,
        {
          questionId: q2.id,
          canonicalId: q2.canonicalId,
          questionType: q2.type,
          selected: ['A'],
          correctOptionIds: q2.correctOptionIds,
          outcome: 'omission',
          earnedScore: 1,
          maxScore: 2,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      [
        q3.id,
        {
          questionId: q3.id,
          canonicalId: q3.canonicalId,
          questionType: q3.type,
          selected: [],
          correctOptionIds: [],
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          gradingStatus: 'pending',
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      [
        q4.id,
        {
          questionId: q4.id,
          canonicalId: q4.canonicalId,
          questionType: q4.type,
          selected: [],
          correctOptionIds: q4.correctOptionIds,
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
    ])
    const ext = computeExtendedGridCounts({
      questions: [q1, q2, q3, q4],
      noteDraft: '',
      settledByQid,
    })
    expect(ext.wrong).toBe(2)
    expect(ext.pending).toBe(1)
    expect(ext.unanswered).toBe(1)
    expect(ext.all).toBe(4)

    const wrongIndices = computeFilteredQuestionIndices({
      questions: [q1, q2, q3, q4],
      noteDraft: '',
      gridFilter: 'wrong',
      settledByQid,
    })
    expect(wrongIndices).toEqual([0, 1])
  })

  it('round-trips homeTabStateCache and settings section hash routes', () => {
    clearHomeTabStateCacheForTests()
    setKpTabState('fire_technical', {
      search: '防火',
      group: '全部',
      filter: 'wrong',
      sort: 'order',
      openChapterKeys: ['c1', 'c2'],
      filteredVisibleCount: 40,
      selectedKpIds: [10, 11],
    })
    setSearchTabState('fire_technical', {
      query: '疏散',
      target: 'questions',
      scope: 'all',
      lectureScope: 'all',
      type: 'all',
      year: 'all',
      crossSubject: false,
      visibleLimit: 60,
      expandedIds: { '1': true },
    })
    setBankTabState('fire_technical', {
      filter: 'due_review',
      reasonFilter: 'all',
      advancedFiltersOpen: false,
      visibleLimit: 40,
      expandedIds: { '101': true },
    })
    setAnnualTabState('fire_technical', { expandedYear: '2026' })

    expect(getKpTabState('fire_technical')?.openChapterKeys).toEqual(['c1', 'c2'])
    expect(getKpTabState('fire_technical')?.selectedKpIds).toEqual([10, 11])
    expect(getSearchTabState('fire_technical')?.query).toBe('疏散')
    expect(getBankTabState('fire_technical')?.filter).toBe('due_review')
    expect(getAnnualTabState('fire_technical')?.expandedYear).toBe('2026')
    clearHomeTabStateCacheForTests()
    expect(getKpTabState('fire_technical')).toBeUndefined()

    expect(routeToHash({ view: 'settings', section: 'ai' })).toBe('#/settings?section=ai')
    expect(parseHashToRoute('#/settings?section=ai')).toEqual({ view: 'settings', section: 'ai' })
    expect(parseHashToRoute('#/settings?section=unknown')).toEqual({ view: 'settings' })
  })
})

describe('UX improvements — component behaviors', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    fakeIdb.clear()
    clearHomeTabStateCacheForTests()
    dom.teardown()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('skips auto-request on manual AI modal tab switch and exposes append-to-note', async () => {
    await saveAiConfig(VALID_AI_CONFIG)
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
        calls.push(body.messages.at(-1)?.content ?? '')
        return new Response(
          JSON.stringify({
            model: 'deepseek-chat',
            choices: [{ message: { content: 'AI分析内容' }, finish_reason: 'stop' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }),
    )
    const onAppendToNote = vi.fn()
    renderComponent(
      h(AiAssistantModal, {
        open: true,
        initialMode: 'explain',
        questionLabel: '第 1 题',
        triggerEl: null,
        onAppendToNote,
        buildPrompt: async (m) => `prompt:${m}`,
        onClose: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()
    expect(calls).toEqual(['prompt:explain'])

    const appendBtn = Array.from(dom.document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('加入本题笔记'),
    )
    expect(appendBtn).toBeTruthy()
    appendBtn!.click()
    expect(onAppendToNote).toHaveBeenCalledWith('AI分析内容')

    const mistakeTab = Array.from(dom.document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('错因归纳'),
    )
    mistakeTab!.click()
    await flushMicrotasks()
    await flushMicrotasks()
    expect(calls).toEqual(['prompt:explain'])
    expect(dom.document.body.textContent).toContain('开始生成错因归纳')
  })

  it('expands WrongBankTab inline answer detail and aligns top badge count', () => {
    clearHomeTabStateCacheForTests()
    const pack = makeSampleSubjectPack()
    const q = pack.questions[0]
    const stats = new Map<number, CanonicalQuestionStat>([
      [
        q.canonicalId,
        {
          canonicalId: q.canonicalId,
          attemptCount: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 1,
          consecutiveCorrect: 0,
          reviewStage: 'wrong',
          isDueForReview: true,
          latestOutcome: 'wrong',
          latestSettledAt: 100,
          hasWrong: true,
          hasOmission: false,
        },
      ],
    ])
    renderComponent(
      h(WrongBankTab, {
        pack,
        eligibleQuestions: [q],
        stats,
        questionNotes: {},
        starredQuestions: {},
        bankFilter: 'current_wrong',
        bankCounts: {
          currentWrong: 1,
          dueReview: 1,
          allWrong: 3,
          wrongOnly: 1,
          omissionOnly: 0,
          withNotes: 0,
          starred: 0,
        },
        onChangeBankFilter: vi.fn(),
        onStartRun: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('错题本 (1)')
    const expandBtn = Array.from(dom.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看答案与解析'),
    )
    expect(expandBtn).toBeTruthy()
    expandBtn!.click()
    expect(dom.container.textContent).toContain('收起解析')
    expect(dom.container.querySelector('.searchExpandPanel')).toBeTruthy()
  })

  it('shows question notice labels in WrongBankTab before expanding and full detail inside the answer panel', () => {
    clearHomeTabStateCacheForTests()
    const basePack = makeSampleSubjectPack()
    const q = {
      ...basePack.questions[0],
      notice: { level: 'verification_pending' as const, label: '现行标准提示', detail: '详细说明待核对' },
    }
    const pack = { ...basePack, questions: [q, ...basePack.questions.slice(1)] }
    const stats = new Map<number, CanonicalQuestionStat>([
      [
        q.canonicalId,
        {
          canonicalId: q.canonicalId,
          attemptCount: 1,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 1,
          consecutiveCorrect: 0,
          reviewStage: 'wrong',
          isDueForReview: true,
          latestOutcome: 'wrong',
          latestSettledAt: 100,
          hasWrong: true,
          hasOmission: false,
        },
      ],
    ])
    renderComponent(
      h(WrongBankTab, {
        pack,
        eligibleQuestions: [q],
        stats,
        questionNotes: {},
        starredQuestions: {},
        bankFilter: 'current_wrong',
        bankCounts: {
          currentWrong: 1,
          dueReview: 1,
          allWrong: 1,
          wrongOnly: 1,
          omissionOnly: 0,
          withNotes: 0,
          starred: 0,
        },
        onChangeBankFilter: vi.fn(),
        onStartRun: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('现行标准提示')
    expect(dom.container.textContent).not.toContain('详细说明待核对')
    const expandBtn = Array.from(dom.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看答案与解析'),
    )
    expect(expandBtn).toBeTruthy()
    expandBtn!.click()
    expect(dom.container.textContent).toContain('详细说明待核对')
  })

  it('restores a subject-specific wrong-bank filter without overwriting its cached controls', async () => {
    const pack = makeSampleSubjectPack()
    const otherPack = { ...pack, subject: { ...pack.subject, code: 'fire_comprehensive' } }
    setBankTabState('fire_technical', {
      filter: 'current_wrong',
      reasonFilter: 'all',
      advancedFiltersOpen: false,
      visibleLimit: 20,
      expandedIds: {},
    })
    const expected = {
      filter: 'starred' as const,
      reasonFilter: 'memory_error' as const,
      advancedFiltersOpen: true,
      visibleLimit: 40,
      expandedIds: { '1': true },
    }
    setBankTabState(otherPack.subject.code, expected)

    let activeFilter: BankFilterMode = 'current_wrong'
    const onChangeBankFilter = (filter: BankFilterMode) => {
      activeFilter = filter
    }
    const renderBank = (subjectPack: typeof pack) =>
      renderComponent(
        h(WrongBankTab, {
          pack: subjectPack,
          eligibleQuestions: subjectPack.questions,
          stats: new Map(),
          questionNotes: {},
          mistakeAnnotations: new Map(),
          starredQuestions: {},
          bankFilter: activeFilter,
          bankCounts: {
            currentWrong: 0,
            dueReview: 0,
            allWrong: 0,
            wrongOnly: 0,
            omissionOnly: 0,
            withNotes: 0,
            starred: 0,
          },
          onChangeBankFilter,
          onToggleStar: vi.fn(),
          onStartRun: vi.fn(),
        }),
        dom.container,
      )

    renderBank(pack)
    await flushMicrotasks()
    renderBank(otherPack)
    await flushMicrotasks()
    expect(activeFilter).toBe('starred')
    renderBank(otherPack)
    await flushMicrotasks()

    expect(getBankTabState(otherPack.subject.code)).toEqual(expected)
  })

  it('reloads the annual-paper expansion cache when the subject changes', async () => {
    const pack = makeSampleSubjectPack()
    setAnnualTabState('fire_technical', { expandedYear: '2025' })
    setAnnualTabState('fire_comprehensive', { expandedYear: null })
    const yearSummaries = [
      {
        year: '2025',
        totalCount: 3,
        eligibleCount: 3,
        isolatedCount: 0,
        answeredCount: 0,
        correctLatestCount: 0,
        wrongLatestCount: 0,
      },
    ]
    const renderAnnual = (subjectCode: string) =>
      renderComponent(
        h(AnnualPapersTab, {
          subjectCode,
          yearSummaries,
          eligibleQuestions: pack.questions,
          onStartAnnualPaper: vi.fn(),
        }),
        dom.container,
      )

    renderAnnual('fire_technical')
    await flushMicrotasks()
    expect(dom.container.querySelector('.paperSubActionsRow')).toBeTruthy()

    renderAnnual('fire_comprehensive')
    await flushMicrotasks()
    expect(dom.container.querySelector('.paperSubActionsRow')).toBeNull()

    renderAnnual('fire_technical')
    await flushMicrotasks()
    expect(dom.container.querySelector('.paperSubActionsRow')).toBeTruthy()
  })

  it('keeps double-click exclusion and removes the separate exclusion control', () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1100)
    const tap = {
      previousSelected: [],
      wasExcluded: false,
      resultingDraft: { selected: ['A'], excluded: [], updatedAt: 1 },
    }
    const onToggleOption = vi.fn(() => tap)
    const onToggleExclude = vi.fn()
    renderComponent(
      h(QuestionOptionList, {
        questionId: 101,
        questionType: 'multiple_choice',
        displayedOptions: [{ originalId: 'A', displayLetter: 'A', option: { id: 'A', text: '选项 A' } }],
        selected: [],
        excluded: [],
        isRevealed: false,
        shuffleOptions: false,
        effectiveCorrectOptionIds: ['A'],
        resetTapToken: 0,
        onToggleOption,
        onToggleExclude,
        onCancelAutoAdvance: vi.fn(),
        onLightboxOpenChange: vi.fn(),
      }),
      dom.container,
    )

    const option = dom.container.querySelector('button.optBtn')!
    option.click()
    option.click()

    expect(onToggleOption).toHaveBeenCalledTimes(1)
    expect(onToggleExclude).toHaveBeenCalledWith('A', tap)
    expect(dom.container.querySelector('.optExcludeBtn')).toBeNull()
  })

  it('supports right-click exclusion for objective untimed options and respects blocked states', () => {
    const onToggleOption = vi.fn()
    const onToggleExclude = vi.fn()
    const baseProps = {
      questionId: 102,
      questionType: 'multiple_choice' as const,
      displayedOptions: [{ originalId: 'A', displayLetter: 'A', option: { id: 'A', text: '选项 A' } }],
      selected: [],
      excluded: [],
      isRevealed: false,
      shuffleOptions: false,
      effectiveCorrectOptionIds: ['A'],
      resetTapToken: 0,
      onToggleOption,
      onToggleExclude,
      onCancelAutoAdvance: vi.fn(),
      onLightboxOpenChange: vi.fn(),
    }
    renderComponent(h(QuestionOptionList, baseProps), dom.container)
    const option = dom.container.querySelector('button.optBtn')!
    const contextEvent = new MiniEvent('contextmenu', { bubbles: true, cancelable: true })
    option.dispatchEvent(contextEvent)
    expect(contextEvent.defaultPrevented).toBe(true)
    expect(onToggleExclude).toHaveBeenCalledTimes(1)
    expect(onToggleExclude).toHaveBeenCalledWith('A')
    expect(onToggleOption).not.toHaveBeenCalled()

    renderComponent(h(QuestionOptionList, { ...baseProps, isTimedRun: true }), dom.container)
    const timedOption = dom.container.querySelector('button.optBtn')!
    const timedEvent = new MiniEvent('contextmenu', { bubbles: true, cancelable: true })
    timedOption.dispatchEvent(timedEvent)
    expect(timedEvent.defaultPrevented).toBe(true)
    expect(onToggleExclude).toHaveBeenCalledTimes(1)

    renderComponent(h(QuestionOptionList, { ...baseProps, isRevealed: true }), dom.container)
    const revealedOption = dom.container.querySelector('button.optBtn')!
    const revealedEvent = new MiniEvent('contextmenu', { bubbles: true, cancelable: true })
    revealedOption.dispatchEvent(revealedEvent)
    expect(revealedOption.disabled).toBe(true)
    expect(onToggleExclude).toHaveBeenCalledTimes(1)
  })

  it('filters and paginates HistoryView records and excludes hidden fire packs without fire history', () => {
    const basePack = makeSampleSubjectPack()
    const pack = {
      ...basePack,
      subject: {
        ...basePack.subject,
        code: 'other_safety',
        name: '安全生产专业实务（其他安全）',
        shortName: '其他安全',
        exam: '中级注册安全工程师',
      },
      knowledgePoints: basePack.knowledgePoints.map((kp) => ({ ...kp, group: '其他安全实务篇' })),
    }
    const hiddenFirePack = {
      ...basePack,
      knowledgePoints: basePack.knowledgePoints.map((kp) => ({ ...kp, group: '消防给水与灭火设施篇' })),
    }
    const settledRuns: Record<string, SettledRun> = {}
    for (let i = 0; i < 24; i += 1) {
      const id = `r-${i}`
      settledRuns[id] = {
        id,
        subjectCode: pack.subject.code,
        title: i === 23 ? '特殊查找卷' : `常规练习 ${i + 1}`,
        subtitle: '共 1 题',
        scopeKind: i === 23 ? 'annual' : 'kp',
        mode: 'exam',
        questionIds: [pack.questions[0].id],
        items: [
          {
            questionId: pack.questions[0].id,
            canonicalId: pack.questions[0].canonicalId,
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
        startedAt: i,
        settledAt: 1000 + i,
        updatedAt: 1000 + i,
      }
    }
    const progress: SyncableProgress = { ...createEmptyProgress(), settledRuns }
    renderComponent(
      h(HistoryView, {
        subjects: [
          {
            code: pack.subject.code,
            exam: '中级注册安全工程师',
            name: pack.subject.name,
            shortName: pack.subject.shortName,
            file: 'f.json',
            sha: '000000000000',
            questionCount: 3,
            eligibleCount: 3,
            kpCount: 2,
            years: ['2026'],
          },
        ],
        packs: { [pack.subject.code]: pack, fire_technical: hiddenFirePack },
        hiddenSubjectCodes: ['fire_technical', 'fire_comprehensive', 'fire_case'],
        progress,
        commitProgress: vi.fn(),
        onOpenSettledRun: vi.fn(),
        onGoStudy: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.querySelectorAll('.historyCard').length).toBe(20)
    expect(dom.container.textContent).toContain('加载更多（剩余 4 条）')
    expect(dom.container.textContent).toContain('全部科目 (24)')
    expect(dom.container.textContent).not.toContain('消防给水与灭火设施篇')
    expect(dom.container.textContent).toContain('其他安全实务篇')

    const searchInput = dom.container.querySelector('.historySearchInput')!
    searchInput.value = '特殊查找'
    searchInput.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    expect(dom.container.querySelectorAll('.historyCard').length).toBe(1)
  })

  it('keeps historical fire runs, chips, and part mastery aligned only for fire subjects with records', () => {
    const basePack = makeSampleSubjectPack()
    const visiblePack = {
      ...basePack,
      subject: {
        ...basePack.subject,
        code: 'other_safety',
        name: '安全生产专业实务（其他安全）',
        shortName: '其他安全',
        exam: '中级注册安全工程师',
      },
      knowledgePoints: basePack.knowledgePoints.map((kp) => ({ ...kp, group: '其他安全实务篇' })),
    }
    const fireTechnicalPack = {
      ...basePack,
      knowledgePoints: basePack.knowledgePoints.map((kp) => ({ ...kp, group: '消防给水与灭火设施篇' })),
    }
    const fireComprehensivePack = {
      ...basePack,
      subject: { ...basePack.subject, code: 'fire_comprehensive', name: '消防安全技术综合能力', shortName: '综合能力' },
      knowledgePoints: basePack.knowledgePoints.map((kp) => ({ ...kp, group: '消防综合能力篇' })),
    }
    const makeRun = (id: string, subjectCode: string, title: string) => ({
      id,
      subjectCode,
      title,
      subtitle: '共 1 题',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [basePack.questions[0].id],
      items: [
        {
          questionId: basePack.questions[0].id,
          canonicalId: basePack.questions[0].canonicalId,
          questionType: 'single_choice' as const,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct' as const,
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
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    })
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      settledRuns: {
        'current-run': makeRun('current-run', 'other_safety', '其他安全练习'),
        'fire-run': makeRun('fire-run', 'fire_technical', '历史消防练习'),
      },
    }
    renderComponent(
      h(HistoryView, {
        subjects: [
          {
            code: 'other_safety',
            exam: '中级注册安全工程师',
            name: visiblePack.subject.name,
            shortName: visiblePack.subject.shortName,
            file: 'f.json',
            sha: '000000000000',
            questionCount: 3,
            eligibleCount: 3,
            kpCount: 2,
            years: ['2026'],
          },
        ],
        packs: {
          other_safety: visiblePack,
          fire_technical: fireTechnicalPack,
          fire_comprehensive: fireComprehensivePack,
        },
        hiddenSubjectCodes: ['fire_technical', 'fire_comprehensive', 'fire_case'],
        progress,
        commitProgress: vi.fn(),
        onOpenSettledRun: vi.fn(),
        onGoStudy: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('历史消防练习')
    expect(dom.container.textContent).toContain('全部科目 (2)')
    expect(dom.container.textContent).toContain('技术实务')
    expect(dom.container.textContent).toContain('消防给水与灭火设施篇')
    expect(dom.container.textContent).toContain('其他安全实务篇')
    expect(dom.container.textContent).not.toContain('消防综合能力篇')
  })

  it('toggles subject visibility in settings and keeps the last visible subject locked', async () => {
    const subjects: ManifestSubject[] = [
      {
        code: 'fire_technical',
        name: '消防安全技术实务',
        shortName: '技术实务',
        exam: '一级注册消防工程师',
        file: 'data/fire_technical.json',
        sha: '000000000000',
        lectureFile: 'data/fire_technical_lectures.json',
        lectureSha: '111111111111',
        questionCount: 600,
        eligibleCount: 600,
        kpCount: 135,
        years: ['2026'],
      },
      {
        code: 'other_safety',
        name: '安全生产专业实务（其他安全）',
        shortName: '其他安全',
        exam: '中级注册安全工程师',
        file: 'data/other_safety.json',
        sha: '000000000000',
        questionCount: 304,
        eligibleCount: 304,
        kpCount: 100,
        years: ['2026'],
      },
    ]
    let settings: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS }
    const onUpdateSettings = vi.fn(async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => {
      settings = typeof updater === 'function' ? updater(settings) : updater
      return true
    })
    const onNotify = vi.fn()
    const render = () =>
      renderComponent(h(AppearancePreferencesCard, { settings, subjects, onUpdateSettings, onNotify }), dom.container)

    render()
    expect(dom.container.textContent).toContain('显示科目')
    expect(dom.container.textContent).toContain('消防安全技术实务')
    const fireToggle = dom.container.querySelector(
      'input[data-subject-toggle="fire_technical"]',
    ) as unknown as HTMLInputElement
    expect(fireToggle.checked).toBe(true)
    expect(fireToggle.disabled).toBe(false)

    // Hide one subject: it is stored in hiddenSubjectCodes and the remaining subject locks checked.
    fireToggle.checked = false
    fireToggle.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
    await flushMicrotasks()
    expect(settings.hiddenSubjectCodes).toEqual(['fire_technical'])
    expect(onNotify).toHaveBeenCalledWith('已隐藏科目「技术实务」', 'info')

    render()
    const lastToggle = dom.container.querySelector(
      'input[data-subject-toggle="other_safety"]',
    ) as unknown as HTMLInputElement
    expect(lastToggle.disabled).toBe(true)
    lastToggle.checked = false
    lastToggle.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
    await flushMicrotasks()
    expect(settings.hiddenSubjectCodes).toEqual(['fire_technical'])

    // Re-enable the hidden subject: the setting disappears again instead of persisting an empty list.
    const hiddenFire = dom.container.querySelector(
      'input[data-subject-toggle="fire_technical"]',
    ) as unknown as HTMLInputElement
    hiddenFire.checked = true
    hiddenFire.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
    await flushMicrotasks()
    expect('hiddenSubjectCodes' in settings).toBe(false)
    expect(onNotify).toHaveBeenCalledWith('已显示科目「技术实务」', 'info')
  })

  it('toggles secret input visibility in sync & AI cards and renders SettingsView return banner', async () => {
    const onReturn = vi.fn()
    renderComponent(
      h(SettingsView, {
        initialSection: 'ai',
        returnToPracticeLabel: '返回刚才的练习',
        onReturnToPractice: onReturn,
        settings: DEFAULT_LOCAL_SETTINGS,
        syncCredentials: { githubToken: 'ghp_123', syncPassphrase: 'password123' },
        progress: createEmptyProgress(),
        subjects: [],
        packs: {},
        syncing: false,
        commitProgress: vi.fn(),
        onUpdateSettings: vi.fn(async () => true),
        onUpdateCredentials: vi.fn(async () => true),
        onUpdateSyncConfig: vi.fn(async () => true),
        onSyncNow: vi.fn(),
        onClearProgress: vi.fn(async () => {}),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    const backBtn = Array.from(dom.container.querySelectorAll('.settingsReturnBanner button')).find((b) =>
      b.textContent?.includes('返回刚才的练习'),
    )
    expect(backBtn).toBeTruthy()
    backBtn!.click()
    expect(onReturn).toHaveBeenCalledTimes(1)

    renderComponent(
      h(CloudSyncSettingsCard, {
        settings: DEFAULT_LOCAL_SETTINGS,
        syncCredentials: { githubToken: 'ghp_abc', syncPassphrase: 'secretpassword' },
        syncing: false,
        onUpdateCredentials: vi.fn(async () => true),
        onUpdateSyncConfig: vi.fn(async () => true),
        onSyncNow: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    const tokenInputBefore = dom.container.querySelector('#gh-token')!
    expect(tokenInputBefore.getAttribute('type')).toBe('password')
    const showTokenBtn = dom.container.querySelector('button[aria-label="显示 GitHub Token"]')!
    showTokenBtn.click()
    expect(dom.container.querySelector('#gh-token')!.getAttribute('type')).toBe('text')

    renderComponent(h(AiAssistantSettingsCard, { onNotify: vi.fn() }), dom.container)
    await flushMicrotasks()
    const apiKeyBefore = dom.container.querySelector('#ai-api-key')!
    expect(apiKeyBefore.getAttribute('type')).toBe('password')
    const showKeyBtn = dom.container.querySelector('button[aria-label="显示 API Key"]')!
    showKeyBtn.click()
    expect(dom.container.querySelector('#ai-api-key')!.getAttribute('type')).toBe('text')
  })

  it('keeps the simplified DeepSeek-only AI settings form without removed channel controls', async () => {
    renderComponent(h(AiAssistantSettingsCard, { onNotify: vi.fn() }), dom.container)
    await flushMicrotasks()
    expect(dom.container.querySelector('#ai-model')).toBeTruthy()
    expect(dom.container.querySelector('#ai-api-key')).toBeTruthy()
    expect(dom.container.querySelector('#ai-reasoning-effort')).toBeTruthy()
    expect(dom.container.querySelector('#ai-temperature')).toBeTruthy()
    expect(dom.container.querySelector('#ai-show-citations')).toBeTruthy()
    expect(dom.container.querySelector('#ai-provider')).toBeNull()
    expect(dom.container.querySelector('#ai-base-url')).toBeNull()
    expect(dom.container.querySelector('#ai-web-search-enabled')).toBeNull()
    expect(dom.container.querySelector('#ai-search-api-key')).toBeNull()
    expect(dom.container.querySelector('.openCodeImportSummary')).toBeNull()
    expect(dom.container.querySelector('#opencode-config-text')).toBeNull()
    expect(dom.container.textContent).toContain('DeepSeek')
  })

  it('guards .gridFilterCount against opacity dimming that breaks WCAG AA contrast', () => {
    const cssPath = path.resolve(process.cwd(), 'src/styles/practice-responsive.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const blockMatch = css.match(/\.gridFilterCount\s*\{([^}]*)\}/)
    expect(blockMatch).toBeTruthy()
    expect(blockMatch![1]).not.toMatch(/\bopacity\s*:/)
  })

  it('keeps accessible dialog titles distinct between manual JSON backfill and AI auto-grading', () => {
    const baseProps = {
      open: true,
      runId: 'run-title-guard',
      questions: [],
      answerTextByQid: new Map<number, string>(),
      currentScoreByQid: new Map<number, { earnedScore?: number; gradingStatus?: string }>(),
      triggerEl: null,
      onClose: vi.fn(),
      onApply: vi.fn(),
      onNotify: vi.fn(),
    }

    renderComponent(h(AiGradeImportModal, baseProps), dom.container)
    expect(dom.document.body.querySelector('#ai-grade-import-title')?.textContent).toBe('导入 AI 主观题评分 JSON')

    renderComponent(h(AiGradeImportModal, { ...baseProps, autoStart: true }), dom.container)
    expect(dom.document.body.querySelector('#ai-grade-import-title')?.textContent).toBe('AI 主观题自动批改')
  })
})
