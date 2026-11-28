import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { formatCorrectAnswer, normalizeOptionIds, scoreQuestion } from '../lib/scoring'
import { buildReviewPrompt, copyTextToClipboard, type ReviewEntry } from '../lib/prompt'
import { QuestionStem } from './QuestionStem'

interface Props {
  pack: SubjectPack
  activeRun?: ActiveRun
  settledRun?: SettledRun
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  onUpdateDraft: (runId: string, questionId: number, patch: Partial<DraftItem>) => void
  onToggleOption: (
    runId: string,
    questionId: number,
    questionType: 'single_choice' | 'multiple_choice',
    optionId: string,
  ) => void
  onToggleExclude: (runId: string, questionId: number, optionId: string) => void
  onChangeIndex: (runId: string, index: number) => void
  onSubmitRun: (runId: string) => void
  onUpdateSettledNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  onExit: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

type GridFilter = 'all' | 'wrong' | 'notes'

export function PracticeView({
  pack,
  activeRun,
  settledRun,
  progress,
  stats,
  onUpdateDraft,
  onToggleOption,
  onToggleExclude,
  onChangeIndex,
  onSubmitRun,
  onUpdateSettledNote,
  onRetestWrongFromRun,
  onExit,
  onNotify,
}: Props) {
  const isSettled = Boolean(settledRun)
  const run = (settledRun ?? activeRun)!
  const [settledIdx, setSettledIdx] = useState(0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [gridFilter, setGridFilter] = useState<GridFilter>('all')
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)

  const currentIndex = isSettled ? settledIdx : Math.min(activeRun!.currentIndex, run.questionIds.length - 1)

  const qById = useMemo(() => new Map(pack.questions.map((q) => [q.id, q])), [pack])
  const kpById = useMemo(() => new Map(pack.knowledgePoints.map((k) => [k.id, k])), [pack])

  const questions: Question[] = useMemo(
    () => run.questionIds.map((id) => qById.get(id)).filter((q): q is Question => Boolean(q)),
    [run.questionIds, qById],
  )

  const settledByQid = useMemo(() => {
    const map = new Map<number, SettledItem>()
    if (settledRun) {
      for (const item of settledRun.items) map.set(item.questionId, item)
    }
    return map
  }, [settledRun])

  const currentQuestion = questions[currentIndex]

  // Reset expandable notice & scroll left reading pane to top when changing question
  useEffect(() => {
    setNoticeOpen(false)
    if (readingPaneRef.current) {
      readingPaneRef.current.scrollTop = 0
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [currentQuestion?.id])

  // Detect iOS soft keyboard via visualViewport so mobile dock steps out of the way
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const check = () => {
      const diff = window.innerHeight - vv.height
      setKeyboardOpen(diff > 140)
    }
    vv.addEventListener('resize', check)
    return () => vv.removeEventListener('resize', check)
  }, [])

  function goToIndex(idx: number) {
    const clamped = Math.max(0, Math.min(questions.length - 1, idx))
    if (isSettled) {
      setSettledIdx(clamped)
    } else if (activeRun) {
      onChangeIndex(activeRun.id, clamped)
    }
  }

  const currentDraft: DraftItem | undefined =
    !isSettled && activeRun && currentQuestion ? activeRun.drafts[currentQuestion.id] : undefined
  const currentSettledItem: SettledItem | undefined =
    isSettled && currentQuestion ? settledByQid.get(currentQuestion.id) : undefined

  const currentSelected = isSettled
    ? currentSettledItem?.selected ?? []
    : currentDraft?.selected ?? []
  const currentExcluded = isSettled ? [] : currentDraft?.excluded ?? []
  const currentNote = isSettled ? currentSettledItem?.note ?? '' : currentDraft?.note ?? ''

  const isRevealed = isSettled || Boolean(activeRun?.mode === 'study' && currentDraft?.revealed)

  const currentScore = useMemo(() => {
    if (!currentQuestion || !isRevealed) return null
    if (isSettled && currentSettledItem) {
      return {
        outcome: currentSettledItem.outcome,
        earnedScore: currentSettledItem.earnedScore,
        maxScore: currentSettledItem.maxScore,
        label:
          currentSettledItem.outcome === 'correct'
            ? currentQuestion.type === 'multiple_choice'
              ? '全对'
              : '正确'
            : currentSettledItem.outcome === 'omission'
              ? `少选（+${currentSettledItem.earnedScore}分）`
              : currentSettledItem.outcome === 'wrong'
                ? '错选'
                : '未作答',
      }
    }
    return scoreQuestion(currentQuestion, currentSelected)
  }, [currentQuestion, isRevealed, isSettled, currentSettledItem, currentSelected])

  const answeredCount = useMemo(() => {
    if (settledRun) {
      return settledRun.items.filter((it) => it.selected.length > 0).length
    }
    if (!activeRun) return 0
    return activeRun.questionIds.filter((qid) => (activeRun.drafts[qid]?.selected.length ?? 0) > 0)
      .length
  }, [activeRun, settledRun])

  const prevSavedNote = useMemo(() => {
    if (!currentQuestion) return ''
    const saved = progress.questionNotes[String(currentQuestion.canonicalId)]?.text?.trim() ?? ''
    if (!saved || saved === currentNote.trim()) return ''
    return saved
  }, [currentQuestion, progress.questionNotes, currentNote])

  function handleOptionClick(optionId: string) {
    if (!activeRun || !currentQuestion || isRevealed) return
    onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optionId)
  }

  function handleToggleExclude(optionId: string) {
    if (!activeRun || !currentQuestion || isRevealed) return
    onToggleExclude(activeRun.id, currentQuestion.id, optionId)
  }

  function handleNoteChange(value: string) {
    if (!currentQuestion) return
    if (settledRun) {
      onUpdateSettledNote(settledRun.id, currentQuestion.id, currentQuestion.canonicalId, value)
    } else if (activeRun) {
      onUpdateDraft(activeRun.id, currentQuestion.id, { note: value })
    }
  }

  function handleCheckCurrentInStudyMode() {
    if (!activeRun || !currentQuestion) return
    if (currentSelected.length === 0) {
      onNotify('请先选择一个答案再核对', 'info')
      return
    }
    onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
  }

  function handleSubmitClick() {
    if (!activeRun) return
    const unanswered = activeRun.questionIds.length - answeredCount
    if (unanswered > 0) {
      const ok = window.confirm(
        `还有 ${unanswered} 题未作答，确定现在交卷结算吗？（未作答题将记为跳过）`,
      )
      if (!ok) return
    }
    onSubmitRun(activeRun.id)
    setSettledIdx(0)
  }

  // Desktop keyboard shortcuts (ignored inside inputs/textareas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goToIndex(currentIndex - 1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        goToIndex(currentIndex + 1)
        return
      }
      if (e.key === 'Enter' && !isSettled && activeRun) {
        e.preventDefault()
        if (activeRun.mode === 'study' && !isRevealed && currentSelected.length > 0) {
          handleCheckCurrentInStudyMode()
        } else if (currentIndex < questions.length - 1) {
          goToIndex(currentIndex + 1)
        }
        return
      }

      if (!isRevealed && currentQuestion) {
        const keyUpper = e.key.toUpperCase()
        const digitIdx = ['1', '2', '3', '4', '5'].indexOf(keyUpper)
        const opt =
          digitIdx >= 0
            ? currentQuestion.options[digitIdx]
            : currentQuestion.options.find((o) => o.id === keyUpper)
        if (opt) {
          e.preventDefault()
          handleOptionClick(opt.id)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentIndex, isSettled, activeRun, isRevealed, currentQuestion, currentSelected, currentExcluded])

  async function copyReviewScope(scope: 'single' | 'wrong' | 'all') {
    if (!currentQuestion) return

    let entries: ReviewEntry[] = []
    let scopeLabel = ''

    if (scope === 'single') {
      const score = currentScore ?? scoreQuestion(currentQuestion, currentSelected)
      entries = [
        {
          index: currentIndex,
          question: currentQuestion,
          selected: currentSelected,
          outcome: score.outcome,
          earnedScore: score.earnedScore,
          maxScore: score.maxScore,
          note: currentNote,
        },
      ]
      scopeLabel = `第 ${currentIndex + 1} 题单题复盘`
    } else if (settledRun) {
      const raw = settledRun.items
        .map((item, idx) => {
          const q = qById.get(item.questionId)
          if (!q) return null
          return {
            index: idx,
            question: q,
            selected: item.selected,
            outcome: item.outcome,
            earnedScore: item.earnedScore,
            maxScore: item.maxScore,
            note: item.note,
          }
        })
        .filter((x): x is ReviewEntry => Boolean(x))

      entries = scope === 'wrong' ? raw.filter((e) => e.outcome !== 'correct') : raw
      scopeLabel = scope === 'wrong' ? '错题与未全对题' : '本轮全部题目'
    }

    if (entries.length === 0) {
      onNotify('没有符合条件的题目可复制', 'info')
      return
    }

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      entries,
      kpById,
      template: progress.promptTemplate?.text,
      scopeLabel,
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? `已复制 ${entries.length} 题 AI 复盘内容，直接粘贴给任意 AI 即可`
        : '复制失败，请检查剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  function getOptionStateClass(optId: string): string {
    const isChosen = currentSelected.includes(optId)
    if (!isRevealed) {
      if (isChosen) return 'selected'
      if (currentExcluded.includes(optId)) return 'excluded'
      return ''
    }

    const acceptedSets =
      currentQuestion?.acceptedAnswerSets && currentQuestion.acceptedAnswerSets.length > 0
        ? currentQuestion.acceptedAnswerSets
        : [currentQuestion?.correctOptionIds ?? []]
    const inAnyCorrect = acceptedSets.some((set) => set.includes(optId))

    if (isChosen && inAnyCorrect) return 'correctChoice'
    if (isChosen && !inAnyCorrect) return 'wrongChoice'
    if (!isChosen && inAnyCorrect) return 'missedCorrect'
    return ''
  }

  function renderQuestionGrid(onPick?: () => void) {
    return (
      <div className="qGrid">
        {questions.map((q, idx) => {
          const settledItem = settledByQid.get(q.id)
          const draft = activeRun?.drafts[q.id]
          const hasNote = Boolean((settledItem?.note ?? draft?.note ?? '').trim())

          if (gridFilter === 'wrong') {
            const out =
              settledItem?.outcome ??
              (draft?.revealed ? scoreQuestion(q, draft.selected).outcome : undefined)
            if (!out || out === 'correct') return null
          }
          if (gridFilter === 'notes' && !hasNote) return null

          let stateClass = ''
          if (settledItem) {
            stateClass = settledItem.outcome === 'skipped' ? '' : settledItem.outcome
          } else if (draft?.revealed && activeRun?.mode === 'study') {
            const res = scoreQuestion(q, draft.selected)
            stateClass = res.outcome === 'skipped' ? '' : res.outcome
          } else if (draft && draft.selected.length > 0) {
            stateClass = 'answered'
          }

          return (
            <button
              key={q.id}
              type="button"
              className={`qGridBtn ${stateClass}${idx === currentIndex ? ' current' : ''}${hasNote ? ' hasNote' : ''}`}
              aria-label={`跳到第 ${idx + 1} 题`}
              onClick={() => {
                goToIndex(idx)
                onPick?.()
              }}
            >
              {idx + 1}
            </button>
          )
        })}
      </div>
    )
  }

  function renderNoteEditor(idSuffix: string) {
    return (
      <>
        <div className="noteHeader">
          <label htmlFor={`note-input-${idSuffix}`}>理由 / 笔记</label>
          <span className="noteStatus">
            {currentNote.trim().length > 0
              ? `${currentNote.length} 字 · 已本地保存`
              : '自动本地保存'}
          </span>
        </div>
        <textarea
          id={`note-input-${idSuffix}`}
          className="noteTextarea"
          value={currentNote}
          onInput={(e) => handleNoteChange((e.target as HTMLTextAreaElement).value)}
          placeholder="写下你的判断依据、排除理由或易混规范点（复制 AI 复盘时会自动带上）…"
        />
        {prevSavedNote && (
          <div className="prevNoteHint">
            上次历史笔记：{prevSavedNote.slice(0, 70)}
            {prevSavedNote.length > 70 ? '…' : ''}
            <button
              type="button"
              onClick={() =>
                handleNoteChange(currentNote.trim() ? `${currentNote}\n\n${prevSavedNote}` : prevSavedNote)
              }
            >
              填入
            </button>
          </div>
        )}
      </>
    )
  }

  if (!currentQuestion) {
    return (
      <div className="pageWrap">
        <div className="emptyState">
          未找到题目数据。
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn primary" onClick={onExit}>
              返回首页
            </button>
          </div>
        </div>
      </div>
    )
  }

  const progressPct = Math.round(((currentIndex + 1) / questions.length) * 100)
  const qStat = stats.get(currentQuestion.canonicalId)
  const linkedKps = currentQuestion.kpIds
    .map((id) => kpById.get(id))
    .filter((k): k is NonNullable<typeof k> => Boolean(k))
  const wrongOrSkipCount = settledRun
    ? settledRun.wrongCount + settledRun.omissionCount + settledRun.skippedCount
    : 0

  return (
    <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
      {/* Sticky Top Header */}
      <header className="practiceBar">
        <div className="practiceBarInner">
          <button type="button" className="btn sm subtle" onClick={onExit}>
            ← 返回
          </button>
          <div className="practiceBarTitle">
            <strong>{run.title}</strong>
            <span>
              {isSettled
                ? `已结算 · ${settledRun!.totalScore}/${settledRun!.maxScore} 分`
                : `已答 ${answeredCount}/${questions.length} · ${activeRun!.mode === 'study' ? '逐题即看' : '交卷判分'}`}
            </span>
          </div>
          {!isSettled && (
            <button type="button" className="btn sm primary" onClick={handleSubmitClick}>
              交卷
            </button>
          )}
          {isSettled && wrongOrSkipCount > 0 && (
            <button
              type="button"
              className="btn sm primary"
              onClick={() => copyReviewScope('wrong')}
            >
              复制错题复盘
            </button>
          )}
        </div>
        <div className="practiceProgressLine" aria-hidden="true">
          <i style={{ width: `${progressPct}%` }} />
        </div>
      </header>

      {/* Responsive Workspace: Single-Column on iPhone, Split-Screen on Windows */}
      <div className="practiceWorkspace">
        {/* LEFT PANE: Reading, Options, Result & Explanation */}
        <main ref={readingPaneRef} className="readingPane">
          {/* Settled Run Overview Banner */}
          {settledRun && (
            <section className="settledOverview" aria-label="本轮成绩汇总">
              <div className="settledScoreGrid">
                <div className="settledStat">
                  <strong>
                    {settledRun.totalScore}/{settledRun.maxScore}
                  </strong>
                  <span>本轮得分</span>
                </div>
                <div className="settledStat correct">
                  <strong>{settledRun.correctCount}</strong>
                  <span>正确</span>
                </div>
                <div className="settledStat omission">
                  <strong>{settledRun.omissionCount}</strong>
                  <span>少选</span>
                </div>
                <div className="settledStat wrong">
                  <strong>{settledRun.wrongCount + settledRun.skippedCount}</strong>
                  <span>错选 / 未答</span>
                </div>
              </div>
              <div className="settledActionRow">
                {wrongOrSkipCount > 0 && (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => copyReviewScope('wrong')}
                  >
                    一键复制错题 AI 复盘 ({wrongOrSkipCount})
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => copyReviewScope('all')}
                >
                  复制整轮复盘 ({settledRun.items.length})
                </button>
                {wrongOrSkipCount > 0 && (
                  <button
                    type="button"
                    className="btn sm subtle"
                    onClick={() => onRetestWrongFromRun(settledRun)}
                  >
                    重练错题
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Question Metadata Row */}
          <div className="qMetaRow">
            <span className="qOrdinalBadge">
              第 {currentIndex + 1} / {questions.length} 题
            </span>
            <span className="chip">
              {currentQuestion.type === 'multiple_choice' ? '多选题（2分）' : '单选题（1分）'}
            </span>
            <span className="chip">{currentQuestion.sourceLabel}</span>
            {qStat && qStat.attemptCount > 0 && (
              <span
                className={`chip${qStat.latestOutcome === 'wrong' ? ' wrong' : qStat.latestOutcome === 'omission' ? ' omission' : ''}`}
              >
                历史 {qStat.attemptCount} 次 · 错 {qStat.wrongCount}
                {qStat.omissionCount > 0 ? ` · 少选 ${qStat.omissionCount}` : ''}
              </span>
            )}
            {currentQuestion.notice && (
              <button
                type="button"
                className="chip warn"
                aria-expanded={noticeOpen}
                onClick={() => setNoticeOpen((v) => !v)}
              >
                ⚠ {currentQuestion.notice.label} {noticeOpen ? '▴' : '▾'}
              </button>
            )}
          </div>

          {currentQuestion.notice && noticeOpen && (
            <div className="noticePanel">
              <strong>{currentQuestion.notice.label}：</strong>
              {currentQuestion.notice.detail}
            </div>
          )}

          {/* Question Stem */}
          <QuestionStem stem={currentQuestion.stem} imagePaths={currentQuestion.imagePaths} />

          {/* Options */}
          <div className="optionsList" role="group" aria-label="题目选项">
            {currentQuestion.options.map((opt) => {
              const stateCls = getOptionStateClass(opt.id)
              const isExcluded = !isRevealed && currentExcluded.includes(opt.id)
              return (
                <div key={opt.id} className="optRow">
                  <button
                    type="button"
                    className={`optBtn ${stateCls}`}
                    disabled={isRevealed}
                    onClick={() => handleOptionClick(opt.id)}
                    onContextMenu={(e) => {
                      if (!isRevealed) {
                        e.preventDefault()
                        handleToggleExclude(opt.id)
                      }
                    }}
                  >
                    <span className="optLetter">{opt.id}</span>
                    <span className="optText">{opt.text}</span>
                  </button>
                  {!isRevealed && (
                    <button
                      type="button"
                      className={`excludeBtn${isExcluded ? ' active' : ''}`}
                      title="排除此项（桌面也可右键）"
                      aria-label={`排除选项 ${opt.id}`}
                      onClick={() => handleToggleExclude(opt.id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          {/* Study Mode Check Button (inline for mobile convenience) */}
          {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
            <div style={{ marginTop: 16 }}>
              <button
                type="button"
                className="btn lg primary full"
                disabled={currentSelected.length === 0}
                onClick={handleCheckCurrentInStudyMode}
              >
                核对本题答案
              </button>
            </div>
          )}

          {/* Revealed Result, Explanation & Linked Lecture KPs */}
          {isRevealed && currentScore && (
            <section className="resultPanel" aria-label="解析与讲义">
              <div className={`resultBanner ${currentScore.outcome}`}>
                <div className="resultVerdict">
                  <strong>{currentScore.label}</strong>
                  <span>
                    参考答案：
                    <b>
                      {formatCorrectAnswer(
                        currentQuestion.correctOptionIds,
                        currentQuestion.acceptedAnswerSets,
                      )}
                    </b>
                    {' · '}你的作答：
                    <b>{normalizeOptionIds(currentSelected).join('') || '未作答'}</b>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => copyReviewScope('single')}
                >
                  复制本题 AI 复盘
                </button>
              </div>

              <div className="explanationBody">
                <div className="explanationHeading">参考解析</div>
                <p className="explanationText">
                  {currentQuestion.explanation.trim() || '题源未提供解析。'}
                </p>

                {linkedKps.length > 0 && (
                  <div className="kpChipsBlock" aria-label="关联讲义考点">
                    {linkedKps.map((kp) => {
                      const pages =
                        kp.pageStart !== null
                          ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                            ? ` · P${kp.pageStart}–P${kp.pageEnd}`
                            : ` · P${kp.pageStart}`
                          : ''
                      return (
                        <span key={kp.id} className="chip">
                          {kp.title}
                          {pages}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Mobile Inline Reasoning / Note Editor */}
          <section className="mobileNoteSection" aria-label="理由与笔记">
            {renderNoteEditor('mobile')}
          </section>
        </main>

        {/* RIGHT PANE (Windows Split-Screen Sticky Workspace >= 960px) */}
        <aside className="sidePane" aria-label="题号与笔记工作栏">
          <div className="sidePaneGridBox">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 680, color: 'var(--ink-secondary)' }}>
                题卡总览（{answeredCount}/{questions.length}）
              </span>
              <div className="modeToggle">
                {(
                  [
                    ['all', '全'],
                    ['wrong', '错'],
                    ['notes', '记'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={gridFilter === k ? 'active' : ''}
                    onClick={() => setGridFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="sidePaneGridScroll">{renderQuestionGrid()}</div>
          </div>

          <div className="sidePaneNoteBox">{renderNoteEditor('desktop')}</div>

          <div className="sidePaneFooter">
            <div className="sideNavRow">
              <button
                type="button"
                className="btn"
                disabled={currentIndex === 0}
                onClick={() => goToIndex(currentIndex - 1)}
              >
                ← 上一题
              </button>
              <button
                type="button"
                className="btn"
                disabled={currentIndex === questions.length - 1}
                onClick={() => goToIndex(currentIndex + 1)}
              >
                下一题 →
              </button>
            </div>

            {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
              <button
                type="button"
                className="btn primary full"
                disabled={currentSelected.length === 0}
                onClick={handleCheckCurrentInStudyMode}
              >
                核对本题答案
              </button>
            )}

            {!isSettled && (
              <button type="button" className="btn primary full" onClick={handleSubmitClick}>
                交卷结算（已答 {answeredCount}/{questions.length}）
              </button>
            )}

            {isRevealed && (
              <button
                type="button"
                className="btn full"
                onClick={() => copyReviewScope('single')}
              >
                复制本题 AI 复盘
              </button>
            )}

            <div className="shortcutHint">A–E / 1–5 选答案 · 右键排除 · ←/→ 切题</div>
          </div>
        </aside>
      </div>

      {/* Mobile Bottom Glass Dock (< 960px) */}
      <footer className="mobileDock">
        <div className="mobileDockMain">
          <button
            type="button"
            className="btn subtle"
            disabled={currentIndex === 0}
            onClick={() => goToIndex(currentIndex - 1)}
          >
            上一题
          </button>
          <button
            type="button"
            className="btn"
            style={{ minWidth: 96 }}
            onClick={() => setDrawerOpen(true)}
          >
            {currentIndex + 1} / {questions.length}
          </button>
          {currentIndex < questions.length - 1 ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => goToIndex(currentIndex + 1)}
            >
              下一题
            </button>
          ) : !isSettled ? (
            <button type="button" className="btn primary" onClick={handleSubmitClick}>
              交卷
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => copyReviewScope(wrongOrSkipCount > 0 ? 'wrong' : 'single')}
            >
              复制复盘
            </button>
          )}
        </div>
        <div className="mobileDockSub">
          {!isSettled && (
            <button type="button" onClick={handleSubmitClick}>
              提前交卷（已答 {answeredCount}/{questions.length}）
            </button>
          )}
          {isRevealed && (
            <button type="button" onClick={() => copyReviewScope('single')}>
              复制本题复盘
            </button>
          )}
        </div>
      </footer>

      {/* Mobile Question Grid Drawer */}
      {drawerOpen && (
        <div className="drawerBackdrop" onClick={() => setDrawerOpen(false)}>
          <div className="drawerSheet" onClick={(e) => e.stopPropagation()}>
            <div className="drawerHead">
              <strong>
                题卡导航（已答 {answeredCount}/{questions.length}）
              </strong>
              <button type="button" className="btn sm subtle" onClick={() => setDrawerOpen(false)}>
                关闭
              </button>
            </div>
            <div className="pillTabs" style={{ marginBottom: 12 }}>
              {(
                [
                  ['all', '全部'],
                  ['wrong', '错题/少选'],
                  ['notes', '有笔记'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`pillTab${gridFilter === k ? ' active' : ''}`}
                  onClick={() => setGridFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="drawerBody">{renderQuestionGrid(() => setDrawerOpen(false))}</div>
          </div>
        </div>
      )}
    </div>
  )
}
