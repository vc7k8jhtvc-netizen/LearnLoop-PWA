import { useMemo, useRef, useState } from 'preact/hooks'
import type { CanonicalQuestionStat, ManifestSubject, SettledRun, SubjectPack, SyncableProgress } from '../types'
import { buildReviewPrompt, buildSettledReviewEntry, copyTextToClipboard } from '../lib/prompt'
import { isSettledItemAnswered, isSettledItemPending } from '../lib/scoring'
import { buildDisplayedOptions } from '../lib/shuffle'
import { buildHistoryDiagnostics, type PartBreakdownEntry, type WeakKpEntry } from '../lib/historyDiagnostics'
import { formatDurationHuman } from '../lib/stats'
import type { StartRunOptions } from '../hooks/useProgressActions'
import type { LectureOpenRequest } from './LectureDrawer'
import { ActionDialog } from './ActionDialog'
import { HistoryDiagnosticsPanel } from './history/HistoryDiagnosticsPanel'
import {
  AwardIcon,
  BookOpenIcon,
  ClockIcon,
  FileTextIcon,
  FlagIcon,
  RotateCcwIcon,
  SparklesIcon,
  TargetIcon,
  TrashIcon,
  TrendingUpIcon,
} from './Icons'

interface Props {
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  progress: SyncableProgress
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  onOpenSettledRun: (runId: string) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  onStartRun?: (opts: StartRunOptions) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onGoStudy: () => void
  onDeleteRun: (runId: string) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function formatBeijingDateTime(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

export function HistoryView({
  subjects,
  packs,
  progress,
  statsBySubject,
  onOpenSettledRun,
  onRetestWrongFromRun,
  onStartRun,
  onOpenLecture,
  onGoStudy,
  onDeleteRun,
  onNotify,
}: Props) {
  const [filterSubject, setFilterSubject] = useState<string>('all')
  const [pendingDelete, setPendingDelete] = useState<{ run: SettledRun; trigger: HTMLButtonElement } | null>(null)
  const pageHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const runs = useMemo(() => {
    return Object.values(progress.settledRuns)
      .filter((r) => filterSubject === 'all' || r.subjectCode === filterSubject)
      .sort((a, b) => b.settledAt - a.settledAt)
  }, [progress.settledRuns, filterSubject])

  const summary = useMemo(() => {
    let totalAnswered = 0
    let passedCount = 0
    let earnedSum = 0
    let maxSum = 0
    for (const r of runs) {
      let runPending = 0
      for (const it of r.items) {
        if (isSettledItemPending(it)) {
          runPending += 1
          if ((it.textAnswer ?? '').trim().length > 0) totalAnswered += 1
        } else {
          if (isSettledItemAnswered(it)) totalAnswered += 1
          earnedSum += it.earnedScore
          maxSum += it.maxScore
        }
      }
      if (runPending === 0 && r.maxScore > 0 && r.totalScore / r.maxScore >= 0.6) passedCount += 1
    }
    const hasGradedScore = maxSum > 0
    const avgPct = hasGradedScore ? Math.round((earnedSum / maxSum) * 100) : 0
    return { count: runs.length, totalAnswered, passedCount, avgPct, hasGradedScore }
  }, [runs])

  const diagnostics = useMemo(() => buildHistoryDiagnostics(runs, packs, filterSubject), [runs, packs, filterSubject])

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

  async function handleCopyWrong(run: SettledRun) {
    const pack = packs[run.subjectCode]
    if (!pack) {
      onNotify('请先返回学习页加载该科目后再复制', 'error')
      return
    }
    const qById = new Map(pack.questions.map((q) => [q.id, q]))
    const kpById = new Map(pack.knowledgePoints.map((k) => [k.id, k]))
    const targetItems = run.items.map((item, idx) => ({ item, idx })).filter(({ item }) => item.outcome !== 'correct')

    if (targetItems.length === 0) {
      onNotify('本轮全部答对，没有错题需要复盘', 'info')
      return
    }

    const subjectStats = statsBySubject?.[run.subjectCode]
    const entries = targetItems
      .map(({ item, idx }) => {
        const question = qById.get(item.questionId)
        if (!question) return null
        return buildSettledReviewEntry({
          index: idx,
          question,
          item,
          historyStat: subjectStats?.get(question.canonicalId),
          ...(run.shuffleOptions
            ? { displayedOptions: buildDisplayedOptions(question.options, `${run.id}:${question.id}`) }
            : {}),
        })
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))

    if (entries.length === 0) {
      onNotify('当前题库中未找到对应题目，无法生成复盘', 'error')
      return
    }

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      entries,
      kpById,
      caseMaterials: pack.caseMaterials,
      template: progress.promptTemplate?.text,
      scopeLabel: '错题与未全对题',
    })
    const ok = await copyTextToClipboard(text)
    onNotify(ok ? `已复制本轮 ${entries.length} 道错题复盘内容` : '复制失败', ok ? 'success' : 'error')
  }

  return (
    <main className="pageWrap historyPage">
      <header className="pageHeader">
        <h1 ref={pageHeadingRef} className="pageTitle" tabIndex={-1}>
          学习记录
        </h1>
      </header>

      {/* Growth Overview Card */}
      <section className="historySummaryGrid" aria-label="学习档案汇总">
        <div className="summaryTile">
          <span className="summaryTileLabel">
            <FileTextIcon size={17} /> 完成练习
          </span>
          <strong className="summaryTileValue">
            {summary.count}
            <small> 轮</small>
          </strong>
        </div>
        <div className="summaryTile">
          <span className="summaryTileLabel">
            <BookOpenIcon size={17} /> 累计作答
          </span>
          <strong className="summaryTileValue">
            {summary.totalAnswered}
            <small> 题</small>
          </strong>
        </div>
        <div className="summaryTile accent">
          <span className="summaryTileLabel">
            <TrendingUpIcon size={17} /> 综合得分率
          </span>
          <strong className="summaryTileValue">{summary.hasGradedScore ? `${summary.avgPct}%` : '—'}</strong>
        </div>
        <div className="summaryTile pass">
          <span className="summaryTileLabel">
            <TargetIcon size={17} /> 得分率达到 60%
          </span>
          <strong className="summaryTileValue">
            {summary.passedCount}
            <small> 次</small>
          </strong>
        </div>
      </section>

      <div className="homeScopeBar">
        <div className="pillTabs" role="group" aria-label="按科目筛选记录">
          <button
            type="button"
            aria-pressed={filterSubject === 'all'}
            className={`pillTab${filterSubject === 'all' ? ' active' : ''}`}
            onClick={() => setFilterSubject('all')}
          >
            全部科目 ({Object.keys(progress.settledRuns).length})
          </button>
          {subjects.map((sub) => (
            <button
              key={sub.code}
              type="button"
              aria-pressed={filterSubject === sub.code}
              className={`pillTab${filterSubject === sub.code ? ' active' : ''}`}
              onClick={() => setFilterSubject(sub.code)}
            >
              {sub.shortName}
            </button>
          ))}
        </div>
      </div>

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

      {runs.length === 0 ? (
        <div className="emptyState historyEmpty">
          <span className="historyEmptyIcon">
            <FileTextIcon size={24} />
          </span>
          <h2>暂无已交卷的练习</h2>
          <p>交卷后可在这里查看成绩、答题详情和复盘记录。</p>
          {filterSubject === 'all' ? (
            <button type="button" className="btn primary" onClick={onGoStudy}>
              前往学习
            </button>
          ) : (
            <button type="button" className="btn soft" onClick={() => setFilterSubject('all')}>
              查看全部记录
            </button>
          )}
        </div>
      ) : (
        <section className="historyList" aria-labelledby="history-list-title">
          <h2 className="sectionTitle" id="history-list-title">
            已交卷练习
          </h2>
          {runs.map((run) => {
            const wrongOrSkip = run.wrongCount + run.omissionCount + run.skippedCount
            const flaggedCount = run.items.filter((it) => it.flagged).length
            const ratio = run.maxScore > 0 ? run.totalScore / run.maxScore : 0
            const pct = Math.round(ratio * 100)
            const passed = ratio >= 0.6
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
                      <span>{passed ? `达标 ${pct}%` : `得分率 ${pct}%`}</span>
                    </div>
                  </div>
                </div>

                <div className="metricChips">
                  <span className="chip correct">正确 {run.correctCount}</span>
                  {run.omissionCount > 0 && <span className="chip omission">少选 {run.omissionCount}</span>}
                  {run.wrongCount > 0 && <span className="chip wrong">错选 {run.wrongCount}</span>}
                  {(run.pendingCount ?? 0) > 0 && <span className="chip warn">待自评 {run.pendingCount}</span>}
                  {Math.max(0, run.skippedCount - (run.pendingCount ?? 0)) > 0 && (
                    <span className="chip">跳过 {Math.max(0, run.skippedCount - (run.pendingCount ?? 0))}</span>
                  )}
                  {flaggedCount > 0 && (
                    <span className="chip">
                      <FlagIcon size={11} filled /> 存疑 {flaggedCount}
                    </span>
                  )}
                </div>

                <div className="historyFooterRow">
                  <div className="paperActions">
                    <button type="button" className="btn sm primary" onClick={() => onOpenSettledRun(run.id)}>
                      <BookOpenIcon size={14} />
                      <span>{(run.pendingCount ?? 0) > 0 ? '去自评 / 解析' : '查看解析'}</span>
                    </button>
                    {wrongOrSkip > 0 && (
                      <button type="button" className="btn sm ai" onClick={() => handleCopyWrong(run)}>
                        <SparklesIcon size={14} />
                        <span>AI 复盘 ({wrongOrSkip})</span>
                      </button>
                    )}
                    {wrongOrSkip > 0 && (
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
