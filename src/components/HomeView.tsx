import { useMemo, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  ManifestSubject,
  PracticeMode,
  Question,
  RunScopeKind,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { buildKpSummaries, buildYearSummaries } from '../lib/stats'
import { buildReviewPrompt, copyTextToClipboard } from '../lib/prompt'
import { scoreQuestion } from '../lib/scoring'

type HomeTab = 'annual' | 'kp' | 'bank'
type KpFilterMode = 'all' | 'unseen' | 'wrong'
type BankFilterMode = 'all_wrong' | 'wrong_only' | 'omission_only' | 'with_notes'

interface Props {
  subjects: ManifestSubject[]
  currentSubjectCode: string
  onSelectSubject: (code: string) => void
  pack: SubjectPack | null
  loadingPack: boolean
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  practiceMode: PracticeMode
  onChangePracticeMode: (mode: PracticeMode) => void
  onStartRun: (opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const PAPER_SLICES = [
  { label: '1–20', start: 1, end: 20 },
  { label: '21–40', start: 21, end: 40 },
  { label: '41–60', start: 41, end: 60 },
  { label: '61–80', start: 61, end: 80 },
  { label: '81–100 多选', start: 81, end: 100 },
]

export function HomeView({
  subjects,
  currentSubjectCode,
  onSelectSubject,
  pack,
  loadingPack,
  progress,
  stats,
  practiceMode,
  onChangePracticeMode,
  onStartRun,
  onResumeRun,
  onAbandonRun,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<HomeTab>('annual')
  const [kpSearch, setKpSearch] = useState('')
  const [kpGroup, setKpGroup] = useState<string>('全部')
  const [kpFilter, setKpFilter] = useState<KpFilterMode>('all')
  const [selectedKpIds, setSelectedKpIds] = useState<number[]>([])
  const [bankFilter, setBankFilter] = useState<BankFilterMode>('all_wrong')

  const activeRuns = useMemo(() => {
    return Object.values(progress.activeRuns)
      .filter((r) => r.subjectCode === currentSubjectCode)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [progress.activeRuns, currentSubjectCode])

  const eligibleQuestions = useMemo(
    () => (pack ? pack.questions.filter((q) => !q.isolated) : []),
    [pack],
  )

  const subjectOverview = useMemo(() => {
    let answered = 0
    let correctLatest = 0
    let wrongLatest = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      if (st && st.attemptCount > 0) {
        answered += 1
        if (st.latestOutcome === 'correct') correctLatest += 1
        else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') wrongLatest += 1
      }
    }
    return {
      total: eligibleQuestions.length,
      answered,
      correctLatest,
      wrongLatest,
      pct: eligibleQuestions.length > 0 ? Math.round((answered / eligibleQuestions.length) * 100) : 0,
    }
  }, [eligibleQuestions, stats])

  const yearSummaries = useMemo(
    () => (pack ? buildYearSummaries(pack, progress, stats) : []),
    [pack, progress, stats],
  )

  const kpSummaries = useMemo(
    () => (pack ? buildKpSummaries(pack, stats) : new Map()),
    [pack, stats],
  )

  const kpGroups = useMemo(() => {
    if (!pack) return ['全部']
    const groups = new Set<string>(['全部'])
    for (const kp of pack.knowledgePoints) groups.add(kp.group)
    return Array.from(groups)
  }, [pack])

  const filteredKps = useMemo(() => {
    if (!pack) return []
    const kw = kpSearch.trim().toLowerCase()
    return pack.knowledgePoints.filter((kp) => {
      const summary = kpSummaries.get(kp.id)
      if (!summary || summary.totalCount === 0) return false
      if (kpGroup !== '全部' && kp.group !== kpGroup) return false
      if (kpFilter === 'unseen' && summary.unseenCount === 0) return false
      if (kpFilter === 'wrong' && summary.wrongCount === 0) return false
      if (kw && !kp.title.toLowerCase().includes(kw) && !kp.code.toLowerCase().includes(kw)) {
        return false
      }
      return true
    })
  }, [pack, kpSummaries, kpGroup, kpFilter, kpSearch])

  const selectedKpQuestions = useMemo(() => {
    if (!pack || selectedKpIds.length === 0) return []
    const set = new Set(selectedKpIds)
    return eligibleQuestions.filter((q) => {
      if (!q.kpIds.some((id) => set.has(id))) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
  }, [pack, eligibleQuestions, selectedKpIds, kpFilter, stats])

  const bankQuestions = useMemo(() => {
    if (!pack) return []
    return eligibleQuestions.filter((q) => {
      const st = stats.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
      switch (bankFilter) {
        case 'all_wrong':
          return Boolean(st && (st.hasWrong || st.hasOmission))
        case 'wrong_only':
          return Boolean(st && st.hasWrong)
        case 'omission_only':
          return Boolean(st && st.hasOmission)
        case 'with_notes':
          return Boolean(note)
      }
    })
  }, [pack, eligibleQuestions, stats, progress.questionNotes, bankFilter])

  function handleSubjectSwitch(code: string) {
    setSelectedKpIds([])
    setKpSearch('')
    setKpGroup('全部')
    onSelectSubject(code)
  }

  function startAnnualPaper(year: string, range?: { label: string; start: number; end: number }) {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if (q.year !== year) return false
      if (range) return q.questionNo >= range.start && q.questionNo <= range.end
      return true
    })
    if (qs.length === 0) {
      onNotify('该范围暂无可练习题目', 'error')
      return
    }
    onStartRun({
      title: range ? `${year}年真题 · ${range.label}` : `${year}年真题整卷`,
      subtitle: `${pack.subject.shortName} · 共 ${qs.length} 题`,
      scopeKind: 'annual',
      questionIds: qs.map((q) => q.id),
    })
  }

  function startSingleKp(kpId: number, kpTitle: string) {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if (!q.kpIds.includes(kpId)) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
    if (qs.length === 0) {
      onNotify('当前筛选条件下该知识点没有题目', 'error')
      return
    }
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `${kpTitle}${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 讲义专项 · ${qs.length} 题`,
      scopeKind: 'kp',
      questionIds: qs.map((q) => q.id),
    })
  }

  function startSelectedKps() {
    if (!pack || selectedKpQuestions.length === 0) return
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `讲义多讲专项（已选 ${selectedKpIds.length} 项）${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 共 ${selectedKpQuestions.length} 题`,
      scopeKind: 'kp',
      questionIds: selectedKpQuestions.map((q) => q.id),
    })
    setSelectedKpIds([])
  }

  function toggleKpSelection(kpId: number) {
    setSelectedKpIds((prev) =>
      prev.includes(kpId) ? prev.filter((id) => id !== kpId) : [...prev, kpId],
    )
  }

  function startBankPractice(limit?: number) {
    if (!pack || bankQuestions.length === 0) return
    const chosen = limit ? bankQuestions.slice(0, limit) : bankQuestions
    const labelMap: Record<BankFilterMode, string> = {
      all_wrong: '错题与少选回顾',
      wrong_only: '错选题专项',
      omission_only: '少选题专项',
      with_notes: '笔记题回顾',
    }
    onStartRun({
      title: `${labelMap[bankFilter]}${limit && bankQuestions.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: bankFilter === 'with_notes' ? 'notes' : 'wrong',
      questionIds: chosen.map((q) => q.id),
    })
  }

  async function handleCopyBankReview() {
    if (!pack || bankQuestions.length === 0) return
    const kpById = new Map(pack.knowledgePoints.map((k) => [k.id, k]))
    const latestSelectionByCanonical = new Map<number, { selected: string[]; settledAt: number }>()
    for (const run of Object.values(progress.settledRuns)) {
      if (run.subjectCode !== pack.subject.code) continue
      for (const item of run.items) {
        if (item.selected.length === 0) continue
        const prev = latestSelectionByCanonical.get(item.canonicalId)
        if (!prev || run.settledAt >= prev.settledAt) {
          latestSelectionByCanonical.set(item.canonicalId, {
            selected: item.selected,
            settledAt: run.settledAt,
          })
        }
      }
    }

    const entries = bankQuestions.slice(0, 30).map((q: Question, idx: number) => {
      const latest = latestSelectionByCanonical.get(q.canonicalId)
      const selected = latest?.selected ?? []
      const res = scoreQuestion(q, selected)
      const note = progress.questionNotes[String(q.canonicalId)]?.text ?? ''
      return {
        index: idx,
        question: q,
        selected,
        outcome: res.outcome,
        earnedScore: res.earnedScore,
        maxScore: res.maxScore,
        note,
      }
    })

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: '错题与笔记集',
      entries,
      kpById,
      template: progress.promptTemplate?.text,
      scopeLabel: bankQuestions.length > 30 ? `前 30 / ${bankQuestions.length} 题` : '全部筛选题',
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? `已复制 ${entries.length} 题复盘内容，直接粘贴给任意 AI 即可`
        : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  function renderResumeCard(run: ActiveRun) {
    const answeredCount = Object.values(run.drafts).filter((d) => d.selected.length > 0).length
    return (
      <div key={run.id} className="resumeCard">
        <div className="resumeInfo">
          <div className="resumeTag">● 未完成练习</div>
          <div className="resumeTitle">{run.title}</div>
          <div className="resumeMeta">
            已答 {answeredCount} / {run.questionIds.length} 题 ·{' '}
            {run.mode === 'study' ? '逐题即看' : '交卷判分'}
          </div>
        </div>
        <div className="resumeActions">
          <button type="button" className="btn sm primary" onClick={() => onResumeRun(run.id)}>
            继续
          </button>
          <button
            type="button"
            className="btn sm subtle"
            onClick={() => {
              if (window.confirm(`确定放弃未完成的「${run.title}」吗？草稿将被清除。`)) {
                onAbandonRun(run.id)
              }
            }}
          >
            放弃
          </button>
        </div>
      </div>
    )
  }

  return (
    <main className={`pageWrap${selectedKpIds.length > 0 && tab === 'kp' ? ' withStickyBar' : ''}`}>
      <h1 className="srOnly">LearnLoop 一消离线题库</h1>

      {/* Subject Switcher & Progress Overview */}
      <section className="subjectHero" aria-label="科目与进度">
        <div className="subjectSwitchRow">
          {subjects.map((sub) => (
            <button
              key={sub.code}
              type="button"
              className={`subjectCardBtn${sub.code === currentSubjectCode ? ' active' : ''}`}
              onClick={() => handleSubjectSwitch(sub.code)}
            >
              <strong>{sub.name}</strong>
              <span>
                {sub.eligibleCount} 道真题 · {sub.kpCount} 个讲义考点
              </span>
            </button>
          ))}
        </div>

        <div className="subjectMetricsRow">
          <div className="metricChips">
            <span className="metricChip">
              覆盖 <b>{subjectOverview.answered}</b>/{subjectOverview.total}（{subjectOverview.pct}%）
            </span>
            <span className="metricChip correct">
              最近做对 <b>{subjectOverview.correctLatest}</b>
            </span>
            <span className="metricChip wrong">
              待修错题 <b>{subjectOverview.wrongLatest}</b>
            </span>
          </div>

          <div className="modeToggle" role="group" aria-label="刷题反馈模式">
            <button
              type="button"
              className={practiceMode === 'exam' ? 'active' : ''}
              onClick={() => onChangePracticeMode('exam')}
            >
              交卷判分
            </button>
            <button
              type="button"
              className={practiceMode === 'study' ? 'active' : ''}
              onClick={() => onChangePracticeMode('study')}
            >
              逐题即看
            </button>
          </div>
        </div>

        <div className="progressTrack" aria-hidden="true">
          <div className="progressFill" style={{ width: `${subjectOverview.pct}%` }} />
        </div>
      </section>

      {/* Active Unfinished Runs */}
      {activeRuns.length > 0 && (
        <section className="resumeList" aria-label="继续未完成练习">
          {activeRuns.map(renderResumeCard)}
        </section>
      )}

      {/* Main Scope Switch */}
      <div className="homeScopeBar">
        <div className="pillTabs" role="tablist" aria-label="选题方式">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'annual'}
            className={`pillTab${tab === 'annual' ? ' active' : ''}`}
            onClick={() => setTab('annual')}
          >
            年度真题
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'kp'}
            className={`pillTab${tab === 'kp' ? ' active' : ''}`}
            onClick={() => setTab('kp')}
          >
            讲义章节
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bank'}
            className={`pillTab${tab === 'bank' ? ' active' : ''}`}
            onClick={() => setTab('bank')}
          >
            错题与笔记
          </button>
        </div>
      </div>

      {loadingPack || !pack ? (
        <div className="emptyState">正在加载离线题库…</div>
      ) : tab === 'annual' ? (
        <section className="paperGrid" aria-label="年度真题列表">
          {yearSummaries.map((ys) => (
            <article key={ys.year} className="paperCard">
              <div className="paperHead">
                <div className="paperYear">{ys.year} 年真题</div>
                <div className="paperMeta">
                  已做 {ys.answeredCount}/{ys.eligibleCount}
                  {ys.isolatedCount > 0 ? ` · ${ys.isolatedCount} 题待补图/表隔离` : ''}
                  {ys.latestRun
                    ? ` · 上次 ${ys.latestRun.totalScore}/${ys.latestRun.maxScore}分`
                    : ''}
                </div>
              </div>
              <div className="paperActions">
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => startAnnualPaper(ys.year)}
                >
                  整卷 ({ys.eligibleCount}题)
                </button>
                {PAPER_SLICES.map((slice) => (
                  <button
                    key={slice.label}
                    type="button"
                    className="btn sm subtle"
                    onClick={() => startAnnualPaper(ys.year, slice)}
                  >
                    {slice.label}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </section>
      ) : tab === 'kp' ? (
        <section aria-label="讲义章节与知识点">
          <div className="kpToolbar">
            <input
              type="search"
              className="searchInput"
              value={kpSearch}
              onInput={(e) => setKpSearch((e.target as HTMLInputElement).value)}
              placeholder="搜索讲次或考点关键词，如：自喷、防烟、第12讲…"
            />
            <div className="homeScopeBar" style={{ marginBottom: 0 }}>
              <div className="pillTabs">
                {kpGroups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`pillTab${kpGroup === g ? ' active' : ''}`}
                    onClick={() => setKpGroup(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
              <div className="modeToggle">
                {(
                  [
                    ['all', '全部'],
                    ['unseen', '仅未做'],
                    ['wrong', '仅错题'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={kpFilter === key ? 'active' : ''}
                    onClick={() => setKpFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredKps.length === 0 ? (
            <div className="emptyState">当前筛选条件下暂无匹配的讲义考点。</div>
          ) : (
            <div className="kpList">
              {filteredKps.map((kp) => {
                const summary = kpSummaries.get(kp.id)!
                const isSelected = selectedKpIds.includes(kp.id)
                const pages =
                  kp.pageStart !== null
                    ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                      ? `P${kp.pageStart}–P${kp.pageEnd}`
                      : `P${kp.pageStart}`
                    : ''
                return (
                  <div
                    key={kp.id}
                    className={`kpRow${isSelected ? ' selected' : ''}`}
                    onClick={() => toggleKpSelection(kp.id)}
                  >
                    <div className="kpCheck" aria-hidden="true">
                      ✓
                    </div>
                    <div className="kpMain">
                      <div className="kpTitle">{kp.title}</div>
                      <div className="kpSub">
                        <span>{summary.totalCount} 题</span>
                        <span>未做 {summary.unseenCount}</span>
                        {summary.wrongCount > 0 && (
                          <span className="kpWrongTag">错题 {summary.wrongCount}</span>
                        )}
                        {pages && <span>讲义 {pages}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn sm subtle kpStartBtn"
                      onClick={(e) => {
                        e.stopPropagation()
                        startSingleKp(kp.id, kp.title)
                      }}
                    >
                      刷本讲
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {selectedKpIds.length > 0 && (
            <div className="stickySelectionBar">
              <div style={{ fontSize: 13 }}>
                已选 <b>{selectedKpIds.length}</b> 个考点 · 共 <b>{selectedKpQuestions.length}</b> 题
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn sm subtle"
                  onClick={() => setSelectedKpIds([])}
                >
                  清空
                </button>
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={selectedKpQuestions.length === 0}
                  onClick={startSelectedKps}
                >
                  合并开练 →
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section aria-label="错题与笔记集">
          <div className="sectionCard">
            <div className="pillTabs">
              {(
                [
                  ['all_wrong', '全部错题（含少选）'],
                  ['wrong_only', '仅错选'],
                  ['omission_only', '仅少选'],
                  ['with_notes', '有笔记题'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`pillTab${bankFilter === key ? ' active' : ''}`}
                  onClick={() => setBankFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="settingsActions">
              <button
                type="button"
                className="btn sm primary"
                disabled={bankQuestions.length === 0}
                onClick={() => startBankPractice()}
              >
                全部开练 ({bankQuestions.length}题)
              </button>
              {bankQuestions.length > 10 && (
                <button
                  type="button"
                  className="btn sm subtle"
                  onClick={() => startBankPractice(10)}
                >
                  先练 10 题
                </button>
              )}
              {bankQuestions.length > 20 && (
                <button
                  type="button"
                  className="btn sm subtle"
                  onClick={() => startBankPractice(20)}
                >
                  先练 20 题
                </button>
              )}
              <button
                type="button"
                className="btn sm"
                disabled={bankQuestions.length === 0}
                onClick={handleCopyBankReview}
              >
                一键复制 AI 复盘
              </button>
            </div>
          </div>

          {bankQuestions.length === 0 ? (
            <div className="emptyState" style={{ marginTop: 12 }}>
              目前还没有符合条件的题目。先去刷一组真题吧！
            </div>
          ) : (
            <div className="bankList">
              {bankQuestions.slice(0, 60).map((q) => {
                const st = stats.get(q.canonicalId)
                const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
                return (
                  <article key={q.id} className="bankItem">
                    <div className="bankItemHead">
                      <span>
                        {q.sourceLabel} · {q.type === 'multiple_choice' ? '多选' : '单选'}
                      </span>
                      {st && (
                        <span>
                          已做 {st.attemptCount} 次 · 错 {st.wrongCount} · 少选 {st.omissionCount}
                        </span>
                      )}
                    </div>
                    <div className="bankStem">{q.stem}</div>
                    {note && <div className="bankNotePreview">{note}</div>}
                  </article>
                )
              })}
              {bankQuestions.length > 60 && (
                <div className="emptyState">
                  仅预览前 60 题，点击上方「全部开练」可练习全部 {bankQuestions.length} 题。
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </main>
  )
}
