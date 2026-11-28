import { useMemo, useState } from 'preact/hooks'
import type { ManifestSubject, SettledRun, SubjectPack, SyncableProgress } from '../types'
import { buildReviewPrompt, copyTextToClipboard } from '../lib/prompt'

interface Props {
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  progress: SyncableProgress
  onOpenSettledRun: (runId: string) => void
  onRetestWrongFromRun: (run: SettledRun) => void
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
  onOpenSettledRun,
  onRetestWrongFromRun,
  onDeleteRun,
  onNotify,
}: Props) {
  const [filterSubject, setFilterSubject] = useState<string>('all')

  const runs = useMemo(() => {
    return Object.values(progress.settledRuns)
      .filter((r) => filterSubject === 'all' || r.subjectCode === filterSubject)
      .sort((a, b) => b.settledAt - a.settledAt)
  }, [progress.settledRuns, filterSubject])

  async function handleCopyWrong(run: SettledRun) {
    const pack = packs[run.subjectCode]
    if (!pack) {
      onNotify('请先返回题库加载该科目后再复制', 'error')
      return
    }
    const qById = new Map(pack.questions.map((q) => [q.id, q]))
    const kpById = new Map(pack.knowledgePoints.map((k) => [k.id, k]))
    const targetItems = run.items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.outcome !== 'correct')

    if (targetItems.length === 0) {
      onNotify('本轮全部答对，没有错题需要复盘', 'info')
      return
    }

    const entries = targetItems
      .map(({ item, idx }) => {
        const question = qById.get(item.questionId)
        if (!question) return null
        return {
          index: idx,
          question,
          selected: item.selected,
          outcome: item.outcome,
          earnedScore: item.earnedScore,
          maxScore: item.maxScore,
          note: item.note,
        }
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      entries,
      kpById,
      template: progress.promptTemplate?.text,
      scopeLabel: '错题与未全对题',
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok ? `已复制本轮 ${entries.length} 道错题复盘内容` : '复制失败',
      ok ? 'success' : 'error',
    )
  }

  return (
    <main className="pageWrap">
      <h1 className="srOnly">历史练习记录</h1>

      <div className="homeScopeBar">
        <div className="pillTabs">
          <button
            type="button"
            className={`pillTab${filterSubject === 'all' ? ' active' : ''}`}
            onClick={() => setFilterSubject('all')}
          >
            全部科目 ({Object.keys(progress.settledRuns).length})
          </button>
          {subjects.map((sub) => (
            <button
              key={sub.code}
              type="button"
              className={`pillTab${filterSubject === sub.code ? ' active' : ''}`}
              onClick={() => setFilterSubject(sub.code)}
            >
              {sub.shortName}
            </button>
          ))}
        </div>
      </div>

      {runs.length === 0 ? (
        <div className="emptyState">还没有已结算的练习记录。完成一轮刷题后会显示在这里。</div>
      ) : (
        <div className="historyList">
          {runs.map((run) => {
            const wrongOrSkip = run.wrongCount + run.omissionCount + run.skippedCount
            return (
              <article key={run.id} className="historyCard">
                <div className="historyTop">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, overflowWrap: 'anywhere' }}>
                      {run.title}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                      {run.subtitle} · {formatBeijingDateTime(run.settledAt)}
                    </div>
                  </div>
                  <div className="historyScore">
                    {run.totalScore}
                    <span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 500 }}>
                      /{run.maxScore}分
                    </span>
                  </div>
                </div>

                <div className="metricChips">
                  <span className="chip correct">正确 {run.correctCount}</span>
                  {run.omissionCount > 0 && (
                    <span className="chip omission">少选 {run.omissionCount}</span>
                  )}
                  {run.wrongCount > 0 && <span className="chip wrong">错选 {run.wrongCount}</span>}
                  {run.skippedCount > 0 && <span className="chip">跳过 {run.skippedCount}</span>}
                </div>

                <div className="paperActions">
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => onOpenSettledRun(run.id)}
                  >
                    查看解析与笔记
                  </button>
                  {wrongOrSkip > 0 && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => handleCopyWrong(run)}
                    >
                      复制错题复盘 ({wrongOrSkip})
                    </button>
                  )}
                  {wrongOrSkip > 0 && (
                    <button
                      type="button"
                      className="btn sm subtle"
                      onClick={() => onRetestWrongFromRun(run)}
                    >
                      重练错题
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm subtle"
                    onClick={() => {
                      if (window.confirm(`确定删除「${run.title}」的练习记录吗？`)) {
                        onDeleteRun(run.id)
                      }
                    }}
                  >
                    删除
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
