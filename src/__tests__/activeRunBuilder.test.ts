import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildActiveRun } from '../hooks/progress/activeRunBuilder'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import { useHomeRunActions } from '../hooks/progress/useHomeRunActions'
import { usePracticeRunActions } from '../hooks/progress/usePracticeRunActions'
import { createEmptyProgress } from '../lib/merge'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { LocalSettings, SubjectPack, SyncableProgress } from '../types'
import { type MiniDomHandle, installMiniDom, renderHook } from './helpers/miniDom'
import { makeActiveRun, makeSampleSubjectPack } from './helpers/testPackFixture'

describe('shared active-run builder', () => {
  it('filters isolated/missing ids, normalizes subtitle counts, and reports skipped questions', () => {
    const pack = makeSampleSubjectPack()
    const result = buildActiveRun({
      options: {
        title: '专项练习',
        subtitle: '技术实务 · 3 题',
        scopeKind: 'kp',
        questionIds: [1, 4, 999],
      },
      subjectCode: pack.subject.code,
      pack,
      settings: { defaultMode: 'study', shuffleQuestions: false, shuffleOptions: false },
      runId: 'run-filter',
      now: 1000,
    })

    expect(result.run).toMatchObject({
      id: 'run-filter',
      subjectCode: 'fire_technical',
      subtitle: '技术实务 · 3 题 · 实际 1 题',
      questionIds: [1],
      mode: 'study',
      createdAt: 1000,
    })
    expect(result.notice).toMatchObject({
      tone: 'info',
      durationMs: 4500,
    })
    expect(result.notice?.message).toContain('已过滤 1 道已隔离题')
    expect(result.notice?.message).toContain('已跳过 1 道当前题库缺失题')
  })

  it('uses deterministic shuffle and default mock-exam timing', () => {
    const pack = makeSampleSubjectPack()
    const options = {
      title: '跨年模考',
      subtitle: '技术实务 · 3 题',
      scopeKind: 'mock' as const,
      questionIds: [1, 2, 3],
    }
    const first = buildActiveRun({
      options,
      subjectCode: pack.subject.code,
      pack,
      settings: { defaultMode: 'study', shuffleQuestions: true, shuffleOptions: true },
      runId: 'same-seed',
      now: 2000,
    }).run
    const second = buildActiveRun({
      options,
      subjectCode: pack.subject.code,
      pack,
      settings: { defaultMode: 'study', shuffleQuestions: true, shuffleOptions: true },
      runId: 'same-seed',
      now: 3000,
    }).run

    expect(first?.questionIds).toEqual(second?.questionIds)
    expect([...(first?.questionIds ?? [])].sort()).toEqual([1, 2, 3])
    expect(first).toMatchObject({
      mode: 'exam',
      timerLimitSec: 9000,
      shuffleQuestions: true,
      shuffleOptions: true,
    })
  })

  it('returns actionable notices when no eligible questions can form a run', () => {
    const pack = makeSampleSubjectPack()
    const settings = { defaultMode: 'exam', shuffleQuestions: false, shuffleOptions: false } as const
    const isolated = buildActiveRun({
      options: { title: '隔离题', subtitle: '1 题', scopeKind: 'kp', questionIds: [4] },
      subjectCode: pack.subject.code,
      pack,
      settings,
      runId: 'isolated',
      now: 1,
    })
    const missing = buildActiveRun({
      options: { title: '缺失题', subtitle: '1 题', scopeKind: 'kp', questionIds: [999] },
      subjectCode: pack.subject.code,
      pack,
      settings,
      runId: 'missing',
      now: 1,
    })
    const empty = buildActiveRun({
      options: { title: '空题', subtitle: '0 题', scopeKind: 'kp', questionIds: [] },
      subjectCode: pack.subject.code,
      settings,
      runId: 'empty',
      now: 1,
    })

    expect(isolated).toEqual({
      notice: { message: '所选题目均已被隔离，当前无法创建练习', tone: 'info' },
    })
    expect(missing).toEqual({
      notice: { message: '所选题目在当前题库中已缺失，无法创建练习', tone: 'error' },
    })
    expect(empty).toEqual({ notice: { message: '暂无可练习题目', tone: 'info' } })
  })
})

describe('run creation hooks', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
  })

  function makeHarness() {
    const pack = makeSampleSubjectPack()
    const packsRef = { current: { [pack.subject.code]: pack } as Record<string, SubjectPack> }
    const settingsRef = {
      current: {
        ...DEFAULT_LOCAL_SETTINGS,
        defaultMode: 'study',
        shuffleQuestions: false,
        shuffleOptions: false,
      } as LocalSettings,
    }
    let progress: SyncableProgress = createEmptyProgress()
    const commitProgress = vi.fn((updater: (prev: SyncableProgress) => SyncableProgress) => {
      progress = updater(progress)
    })
    const setCurrentSubjectCode = vi.fn()
    const onNavigateToPractice = vi.fn()
    const notify = vi.fn<(msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void>()
    const base = {
      currentSubjectCode: pack.subject.code,
      packsRef,
      progressRef: { current: progress },
      settingsRef,
      commitProgress,
      setCurrentSubjectCode,
      onNavigateToPractice,
      notify,
    }
    return {
      pack,
      base,
      commitProgress,
      setCurrentSubjectCode,
      onNavigateToPractice,
      notify,
      getProgress: () => progress,
    }
  }

  it('creates runs identically through the Home entry and abandons drafts', () => {
    const harness = makeHarness()
    const hook = renderHook((props) => useHomeRunActions(props), harness.base, dom)

    hook.result.current.handleStartRun({
      title: '首页练习',
      subtitle: '技术实务 · 2 题',
      scopeKind: 'kp',
      questionIds: [1, 2],
    })

    const created = Object.values(harness.getProgress().activeRuns)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      title: '首页练习',
      subtitle: '技术实务 · 2 题',
      subjectCode: 'fire_technical',
      mode: 'study',
      questionIds: [1, 2],
    })
    expect(harness.setCurrentSubjectCode).toHaveBeenCalledWith('fire_technical')
    expect(harness.onNavigateToPractice).toHaveBeenCalledWith(created[0].id, false)

    hook.result.current.handleAbandonRun(created[0].id)
    expect(harness.getProgress().activeRuns[created[0].id]).toBeUndefined()
    expect(harness.notify).toHaveBeenLastCalledWith('已清除该未完成练习', 'info')

    hook.result.current.handleStartRun({
      title: '全部隔离',
      subtitle: '1 题',
      scopeKind: 'kp',
      questionIds: [4],
    })
    expect(harness.notify).toHaveBeenLastCalledWith('所选题目均已被隔离，当前无法创建练习', 'info')

    hook.result.current.handleStartRun({
      title: '过滤后继续',
      subtitle: '3 题',
      scopeKind: 'kp',
      questionIds: [1, 4, 999],
    })
    expect(harness.notify).toHaveBeenLastCalledWith(expect.stringContaining('本次实练 1 题'), 'info', 4500)

    const notifyCountBeforeEmpty = harness.notify.mock.calls.length
    hook.result.current.handleAbandonRuns([])
    expect(harness.notify).toHaveBeenCalledTimes(notifyCountBeforeEmpty)
    const remainingRunId = Object.keys(harness.getProgress().activeRuns)[0]
    hook.result.current.handleAbandonRuns([remainingRunId, remainingRunId])
    expect(harness.getProgress().activeRuns[remainingRunId]).toBeUndefined()
    expect(harness.notify).toHaveBeenLastCalledWith('已清除 1 份未完成练习', 'info')
  })

  it('uses the same validated builder through the Practice view entry', () => {
    const harness = makeHarness()
    const hook = renderHook((props) => usePracticeRunActions(props), harness.base, dom)

    hook.result.current.handleStartRun({
      title: '练习内重开',
      subtitle: '技术实务 · 3 题',
      scopeKind: 'wrong',
      questionIds: [1, 4, 999],
    })

    const created = Object.values(harness.getProgress().activeRuns)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      title: '练习内重开',
      subtitle: '技术实务 · 3 题 · 实际 1 题',
      questionIds: [1],
    })
    expect(harness.notify).toHaveBeenCalledWith(expect.stringContaining('本次实练 1 题'), 'info', 4500)
  })
})

describe('settled run question deduplication', () => {
  it('deduplicates repeated question IDs before settling an active run', () => {
    const pack = makeSampleSubjectPack()
    const active = makeActiveRun({
      id: 'run-dedupe',
      questionIds: [1, 1, 2, 2],
    })
    const result = buildSettledRunFromActive(active, pack, createEmptyProgress().questionNotes, { now: 2000 })
    expect(result.missingQuestionIds).toEqual([])
    expect(result.settled?.items.map((entry) => entry.questionId)).toEqual([1, 2])
  })
})
