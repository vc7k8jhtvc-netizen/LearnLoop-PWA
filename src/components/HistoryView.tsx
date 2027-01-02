import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { CanonicalQuestionStat, ManifestSubject, SettledRun, SubjectPack, SyncableProgress } from '../types'
import { formatBeijingDateTime } from '../lib/dateTime'
import { isSubjectEntryVisible } from '../lib/examFocus'
import { collectRunsForHiddenSubjects } from '../lib/examFocus'
import { pruneSettledRun, retestWrongFromRun } from '../lib/historyMaintenance'
import {
  buildHistoryDiagnostics,
  buildHistorySummary,
  type PartBreakdownEntry,
  type WeakKpEntry,
} from '../lib/historyDiagnostics'
import { formatDurationHuman } from '../lib/stats'
import { displayScorePercent, pendingScore, isSubjectiveSettledItem } from '../lib/scoring'
import { getSettledRunAvailability, type SettledRunAvailability } from '../lib/settledRunAvailability'
import { runUsesEstimatedScore } from '../lib/estimatedScore'
import { getOwn } from '../lib/sanitize/primitives'
import type { StartRunOptions } from '../hooks/progress/shared'
import type { LectureOpenRequest } from './LectureDrawer'
import { ActionDialog } from './ActionDialog'
import { HistoryDiagnosticsPanel } from './history/HistoryDiagnosticsPanel'
import { HistorySummaryDashboard } from './history/HistorySummaryDashboard'
import { AwardIcon, BookOpenIcon, ClockIcon, FileTextIcon, FlagIcon, RotateCcwIcon, TrashIcon } from './Icons'
import '../styles/shared-content.css'
import '../styles/history.css'

interface Props {
  subjects: ManifestSubject[]
  hiddenSubjectCodes?: readonly string[]
  packs: Record<string, SubjectPack>
  progress: SyncableProgress
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  commitProgress: (updater: (prev: SyncableProgress) => SyncableProgress) => void
  onOpenSettledRun: (runId: string, jumpToPending?: boolean) => void
  onStartRun?: (opts: StartRunOptions) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onGoStudy: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

type HistoryFilterKind = 'all' | 'pending' | 'exam_paper' | 'kp' | 'wrong'
const HISTORY_PAGE_SIZE = 20

export function HistoryView({
  subjects,
  hiddenSubjectCodes,
  packs,
  progress,
  statsBySubject,
  commitProgress,
  onOpenSettledRun,
  onStartRun,
  onOpenLecture,
  onGoStudy,
  onNotify,
}: Props) {
  const onDeleteRun = useCallback(
    (runId: string) => {
      pruneSettledRun(commitProgress, runId)
      onNotify('已删除该条练习记录', 'info')
    },
    [commitProgress, onNotify],
  )

  const onRetestWrongFromRun = useCallback(
    (run: SettledRun) => {
      retestWrongFromRun(run, packs, { notify: onNotify, startRun: onStartRun })
    },
    [onNotify, onStartRun, packs],
  )
  const [filterSubject, setFilterSubject] = useState<string>('all')
  const [historyFilter, setHistoryFilter] = useState<HistoryFilterKind>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE)
  const [pendingDelete, setPendingDelete] = useState<{ run: SettledRun; trigger: HTMLButtonElement } | null>(null)
  const pageHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const visibleSubjects = useMemo(
    () => subjects.filter((sub) => isSubjectEntryVisible(sub.code, hiddenSubjectCodes)),
    [subjects, hiddenSubjectCodes],
  )

  // Subjects hidden in settings only join the history scope when the user actually has historical runs for them.
  const historicalHiddenSubjects = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ code: string; shortName: string }> = []
    for (const run of Object.values(progress.settledRuns)) {
      const code = run.subjectCode
      if (!code || isSubjectEntryVisible(code, hiddenSubjectCodes) || seen.has(code)) continue
      seen.add(code)
      list.push({ code, shortName: getOwn(packs, code)?.subject.shortName ?? code })
    }
    return list.sort((a, b) => a.code.localeCompare(b.code))
  }, [progress.settledRuns, packs, hiddenSubjectCodes])

  const hiddenActiveRuns = useMemo(
    () =>
      collectRunsForHiddenSubjects(progress.activeRuns, hiddenSubjectCodes).sort(
        (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      ),
    [progress.activeRuns, hiddenSubjectCodes],
  )

  const shownSubjects = useMemo(() => {
    const list: Array<{ code: string; shortName: string }> = visibleSubjects.map((sub) => ({
      code: sub.code,
      shortName: sub.shortName,
    }))
    if (list.length === 0) {
      // Before manifest metadata arrives, infer visible subject codes from loaded packs and runs.
      const inferred = new Set<string>()
      for (const code of Object.keys(packs)) {
        if (isSubjectEntryVisible(code, hiddenSubjectCodes)) inferred.add(code)
      }
      for (const run of Object.values(progress.settledRuns)) {
        if (isSubjectEntryVisible(run.subjectCode, hiddenSubjectCodes)) inferred.add(run.subjectCode)
      }
      for (const code of inferred) {
        list.push({ code, shortName: getOwn(packs, code)?.subject.shortName ?? code })
      }
    }
    for (const hidden of historicalHiddenSubjects) {
      if (!list.some((sub) => sub.code === hidden.code)) list.push(hidden)
    }
    return list
  }, [visibleSubjects, packs, progress.settledRuns, historicalHiddenSubjects, hiddenSubjectCodes])

  const shownSubjectCodes = useMemo(() => new Set(shownSubjects.map((sub) => sub.code)), [shownSubjects])
  const shownPacks = useMemo(() => {
    const filtered: Record<string, SubjectPack> = {}
    for (const [code, pack] of Object.entries(packs)) {
      if (shownSubjectCodes.has(code)) filtered[code] = pack
    }
    return filtered
  }, [packs, shownSubjectCodes])

  useEffect(() => {
    if (filterSubject !== 'all' && !shownSubjectCodes.has(filterSubject)) {
      setFilterSubject('all')
      setVisibleCount(HISTORY_PAGE_SIZE)
    }
  }, [filterSubject, shownSubjectCodes])

  const visibleSubjectRuns = useMemo(
    () =>
      Object.values(progress.settledRuns)
        .filter((run) => shownSubjectCodes.has(run.subjectCode))
        .sort((a, b) => b.settledAt - a.settledAt),
    [progress.settledRuns, shownSubjectCodes],
  )

  const runs = useMemo(() => {
    return visibleSubjectRuns.filter((r) => filterSubject === 'all' || r.subjectCode === filterSubject)
  }, [visibleSubjectRuns, filterSubject])

  const runAvailabilityById = useMemo(() => {
    const map = new Map<string, SettledRunAvailability>()
    for (const run of runs) {
      map.set(run.id, getSettledRunAvailability(run, getOwn(packs, run.subjectCode)))
    }
    return map
  }, [runs, packs])

  const pendingRunsCount = useMemo(
    () => runs.filter((r) => (runAvailabilityById.get(r.id)?.pendingCount ?? 0) > 0).length,
    [runs, runAvailabilityById],
  )

  useEffect(() => {
    if (historyFilter === 'pending' && pendingRunsCount === 0) {
      setHistoryFilter('all')
      setVisibleCount(HISTORY_PAGE_SIZE)
    }
  }, [historyFilter, pendingRunsCount])

  const filteredRuns = useMemo(() => {
    const kw = historyQuery.trim().toLowerCase()
    return runs.filter((r) => {
      if (historyFilter === 'pending' && (runAvailabilityById.get(r.id)?.pendingCount ?? 0) === 0) return false
      if (historyFilter === 'exam_paper' && r.scopeKind !== 'annual' && r.scopeKind !== 'mock') return false
      if (historyFilter === 'kp' && r.scopeKind !== 'kp') return false
      if (
        historyFilter === 'wrong' &&
        r.scopeKind !== 'wrong' &&
        r.scopeKind !== 'retest' &&
        r.scopeKind !== 'adaptive'
      ) {
        return false
      }
      if (kw) {
        const hay = `${r.title} ${r.subtitle}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
  }, [runs, runAvailabilityById, historyFilter, historyQuery])

  const visibleRuns = filteredRuns.slice(0, visibleCount)

  const summary = useMemo(() => buildHistorySummary(runs, packs), [runs, packs])

  const diagnostics = useMemo(
    () => buildHistoryDiagnostics(runs, shownPacks, filterSubject, statsBySubject),
    [runs, shownPacks, filterSubject, statsBySubject],
  )

  function handleStartPartDrill(entry: PartBreakdownEntry) {
    onStartRun?.({
      subjectCode: entry.subjectCode,
      title: `分篇错题 · ${entry.partLabel}`,
      subtitle: `${entry.subjectShortName} · 共 ${entry.wrongQuestionIds.length} 题`,
      scopeKind: 'wrong',
      questionIds: entry.wrongQuestionIds,
    })
  }

  function handleStartWeakKpDrill(entry: WeakKpEntry) {
    onStartRun?.({
      subjectCode: entry.subjectCode,
      title: `薄弱考点 · ${entry.kp.title}`,
      subtitle: `${entry.subjectShortName} · 诊断定位 ${entry.wrongQuestionIds.length} 题`,
      scopeKind: 'kp',
      questionIds: entry.wrongQuestionIds,
    })
  }

  // 一条可见科目的交卷记录都没有时，只保留下方单一空状态，不再叠加零值统计卡与科目筛选
  const hasSettledRuns = visibleSubjectRuns.length > 0

  return (
    <main className="pageWrap historyPage">
      <header className="pageHeader">
        <h1 ref={pageHeadingRef} className="pageTitle" tabIndex={-1}>
          学习记录
        </h1>
      </header>

      {hiddenActiveRuns.length > 0 && (
        <div className="securityCallout hiddenActiveDraftNotice" role="status">
          <strong>已隐藏科目还有 {hiddenActiveRuns.length} 份进行中练习：</strong>
          <span>
            {hiddenActiveRuns
              .slice(0, 3)
              .map(
                (run) =>
                  `${getOwn(packs, run.subjectCode ?? '')?.subject.shortName ?? run.subjectCode ?? '已隐藏科目'}「${run.title}」`,
              )
              .join('、')}
            {hiddenActiveRuns.length > 3 ? ' 等' : ''}。请前往学习主页继续练习。
          </span>
          <div className="settingsActions" style={{ marginTop: 10 }}>
            <button type="button" className="btn sm primary" onClick={onGoStudy}>
              去学习主页继续
            </button>
          </div>
        </div>
      )}

      {/* Growth Overview Dashboard */}
      {hasSettledRuns && <HistorySummaryDashboard summary={summary} />}

      {hasSettledRuns && (
        <div className="homeScopeBar">
          <div className="pillTabs" role="group" aria-label="按科目筛选记录">
            <button
              type="button"
              aria-pressed={filterSubject === 'all'}
              className={`pillTab${filterSubject === 'all' ? ' active' : ''}`}
              onClick={() => {
                setFilterSubject('all')
                setVisibleCount(HISTORY_PAGE_SIZE)
              }}
            >
              全部科目 ({visibleSubjectRuns.length})
            </button>
            {shownSubjects.map((sub) => (
              <button
                key={sub.code}
                type="button"
                aria-pressed={filterSubject === sub.code}
                className={`pillTab${filterSubject === sub.code ? ' active' : ''}`}
                onClick={() => {
                  setFilterSubject(sub.code)
                  setVisibleCount(HISTORY_PAGE_SIZE)
                }}
              >
                {sub.shortName}
              </button>
            ))}
          </div>
        </div>
      )}

      <HistoryDiagnosticsPanel
        diagnostics={diagnostics}
        showSubjectPrefix={filterSubject === 'all'}
        onStartPartDrill={onStartRun ? handleStartPartDrill : undefined}
        onStartWeakKpDrill={onStartRun ? handleStartWeakKpDrill : undefined}
        onOpenWeakKpLecture={
          onOpenLecture
            ? (entry, triggerEl) =>
                onOpenLecture({
                  subjectCode: entry.subjectCode,
                  kpId: entry.kp.id,
                  targetPage: entry.kp.pageStart ?? undefined,
                  triggerEl,
                })
            : undefined
        }
        onStartMistakeReasonDrill={
          onStartRun
            ? ({ subjectCode, subjectShortName, reasonLabel, questionIds }) =>
                onStartRun({
                  subjectCode,
                  title: `错因专项 · ${reasonLabel}`,
                  subtitle: `${subjectShortName} · 共 ${questionIds.length} 题`,
                  scopeKind: 'wrong',
                  questionIds,
                })
            : undefined
        }
      />

      {hasSettledRuns && (
        <div className="historyFilterRow">
          <input
            type="search"
            className="textInput historySearchInput"
            aria-label="搜索学习记录标题"
            placeholder="搜索练习标题或副标题…"
            value={historyQuery}
            onInput={(e) => {
              setHistoryQuery((e.target as HTMLInputElement).value)
              setVisibleCount(HISTORY_PAGE_SIZE)
            }}
          />
          <div className="pillTabs" role="group" aria-label="按类型筛选记录">
            {(
              [
                ['all', '全部'],
                ...(pendingRunsCount > 0 ? [['pending', `待自评 (${pendingRunsCount})`]] : []),
                ['exam_paper', '真题/模考'],
                ['kp', '讲义专项'],
                ['wrong', '错题/温故'],
              ] as Array<[HistoryFilterKind, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={historyFilter === key}
                className={`pillTab${historyFilter === key ? ' active' : ''}`}
                onClick={() => {
                  setHistoryFilter(key)
                  setVisibleCount(HISTORY_PAGE_SIZE)
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {filteredRuns.length === 0 ? (
        <div className="emptyState historyEmpty">
          <span className="historyEmptyIcon">
            <FileTextIcon size={24} />
          </span>
          <h2>{runs.length === 0 ? '暂无已交卷的练习' : '没有符合条件的练习记录'}</h2>
          <p>
            {runs.length === 0 ? '交卷后可在这里查看成绩、答题详情和复盘记录。' : '换个关键词或重置筛选条件试试吧。'}
          </p>
          {runs.length === 0 && filterSubject === 'all' ? (
            <button type="button" className="btn primary" onClick={onGoStudy}>
              前往学习
            </button>
          ) : (
            <button
              type="button"
              className="btn soft"
              onClick={() => {
                setFilterSubject('all')
                setHistoryFilter('all')
                setHistoryQuery('')
                setVisibleCount(HISTORY_PAGE_SIZE)
              }}
            >
              查看全部记录
            </button>
          )}
        </div>
      ) : (
        <section className="historyList" aria-labelledby="history-list-title">
          <h2 className="sectionTitle" id="history-list-title">
            已交卷练习（{filteredRuns.length}）
          </h2>
          {visibleRuns.map((run) => {
            const availability = runAvailabilityById.get(run.id)
            const effectivePendingCount = availability?.pendingCount ?? run.pendingCount ?? 0
            const storedPendingCount = run.pendingCount ?? 0
            const wrongOrSkip = run.wrongCount + run.omissionCount + run.skippedCount
            const flaggedCount = run.items.filter((it) => it.flagged).length
            const ratio = run.maxScore > 0 ? run.totalScore / run.maxScore : 0
            const pct = displayScorePercent(ratio * 100)
            const pending = availability?.pendingScore ?? pendingScore(run.items)
            const passed = !pending && ratio >= 0.6
            const hasSubjective = run.items.some(isSubjectiveSettledItem)
            const hasPending = effectivePendingCount > 0
            return (
              <article key={run.id} className="historyCard">
                <div className="historyTop">
                  <div className="historyTitleCol">
                    <div className="historyTitle">{run.title}</div>
                    <div className="historyMeta">
                      {run.subtitle} · {formatBeijingDateTime(run.settledAt)}
                      {typeof run.elapsedMs === 'number' && run.elapsedMs > 0 && (
                        <>
                          {' · '}
                          <ClockIcon size={11} /> 用时 {formatDurationHuman(run.elapsedMs)}
                        </>
                      )}
                    </div>
                  </div>
                  <div className={`historyScoreBadge ${passed ? 'pass' : 'warn'}`}>
                    <div className="historyScoreNum">
                      {run.totalScore}
                      <span>/{run.maxScore}分</span>
                    </div>
                    <div className="historyScoreRate">
                      {passed && <AwardIcon size={12} />}
                      <span>{pending ? `暂计 · 待评 ${pending} 分` : passed ? `达标 ${pct}%` : `得分率 ${pct}%`}</span>
                    </div>
                  </div>
                </div>

                <div className="metricChips">
                  <span className="chip correct">正确 {run.correctCount}</span>
                  {run.omissionCount > 0 && (
                    <span className="chip omission">
                      {hasSubjective ? '部分得分' : '少选'} {run.omissionCount}
                    </span>
                  )}
                  {run.wrongCount > 0 && (
                    <span className="chip wrong">
                      {hasSubjective ? '零分' : '错选'} {run.wrongCount}
                    </span>
                  )}
                  {hasPending && <span className="chip warn">待自评 {effectivePendingCount}</span>}
                  {runUsesEstimatedScore(run, getOwn(packs, run.subjectCode)) && <span className="chip">估算配分</span>}
                  {Math.max(0, run.skippedCount - storedPendingCount) > 0 && (
                    <span className="chip">跳过 {Math.max(0, run.skippedCount - storedPendingCount)}</span>
                  )}
                  {flaggedCount > 0 && (
                    <span className="chip">
                      <FlagIcon size={11} filled /> 存疑 {flaggedCount}
                    </span>
                  )}
                </div>

                <div className="historyFooterRow">
                  <div className="paperActions">
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => onOpenSettledRun(run.id, hasPending)}
                    >
                      <BookOpenIcon size={14} />
                      <span>{hasPending ? '去自评 / 解析' : '查看解析'}</span>
                    </button>
                    {wrongOrSkip > storedPendingCount && (
                      <button type="button" className="btn sm soft" onClick={() => onRetestWrongFromRun(run)}>
                        <RotateCcwIcon size={13} />
                        <span>重练错题</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn sm ghost dangerGhost"
                    aria-label={`删除 ${run.title}`}
                    title="删除该条记录"
                    aria-haspopup="dialog"
                    onClick={(event) => setPendingDelete({ run, trigger: event.currentTarget })}
                  >
                    <TrashIcon size={15} />
                  </button>
                </div>
              </article>
            )
          })}
          {visibleRuns.length < filteredRuns.length && (
            <div className="historyLoadMoreRow">
              <button
                type="button"
                className="btn sm soft"
                onClick={() => setVisibleCount((c) => c + HISTORY_PAGE_SIZE)}
              >
                加载更多（剩余 {filteredRuns.length - visibleRuns.length} 条）
              </button>
              <button type="button" className="btn sm ghost" onClick={() => setVisibleCount(filteredRuns.length)}>
                显示全部
              </button>
            </div>
          )}
        </section>
      )}

      {pendingDelete && (
        <ActionDialog
          title="删除练习记录"
          description={`确定删除「${pendingDelete.run.title}」的练习记录吗？删除后将无法恢复。`}
          triggerEl={pendingDelete.trigger}
          fallbackRestoreRef={pageHeadingRef}
          onClose={() => setPendingDelete(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setPendingDelete(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                const targetId = pendingDelete.run.id
                setPendingDelete(null)
                onDeleteRun(targetId)
              }}
            >
              确认删除
            </button>
          </div>
        </ActionDialog>
      )}
    </main>
  )
}
