import { useEffect, useRef } from 'preact/hooks'
import { memo } from 'preact/compat'
import { handleGlassPointerLeave, handleGlassPointerMove } from '../AppShellChrome'
import { ChevronLeftIcon, CloudIcon, CloudOffIcon, GridIcon, MoonIcon, RefreshIcon, SunIcon } from '../Icons'
import {
  usePracticeActionsContext,
  usePracticeChromeContext,
  usePracticeNoteContext,
  usePracticeSessionContext,
} from './PracticeContext'
import { PracticeTimerButton } from './PracticeTimerButton'
import { formatScoreValue } from './SettledOverviewCard'

/**
 * Sticky practice focus top bar showing run status, timer, sync state,
 * theme toggle, submit/review action, and answer progress bar.
 */
export const PracticeHeaderBar = memo(function PracticeHeaderBar() {
  const {
    run,
    activeRun,
    settledRun,
    isSettled,
    questions,
    answeredCount,
    unansweredCount,
    flaggedCount,
    progressAnswered,
    progressPct,
  } = usePracticeSessionContext()
  const {
    theme,
    syncConnected,
    syncing,
    resolvedSyncState,
    syncMeta,
    isOnline,
    timerRef,
    showSidePaneToggle,
    sidePaneOpen,
    canSyncNow,
  } = usePracticeChromeContext()
  const {
    onExit,
    onUpdateRunTimer,
    onSyncNow,
    onFlushPracticeEdits: onFlushNote,
    onToggleTheme,
    onSubmitClick,
    onToggleSidePane,
    onNotify,
  } = usePracticeActionsContext()
  const { noteCount, hasSidePaneIndicator } = usePracticeNoteContext()
  const questionsLength = questions.length
  const titleRef = useRef<HTMLHeadingElement | null>(null)

  // Entering an active practice moves focus to the session heading (settled reports focus their own title).
  useEffect(() => {
    if (isSettled) return
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (active && active !== document.body && active !== document.documentElement) return
    titleRef.current?.focus({ preventScroll: true })
  }, [run.id, isSettled])

  return (
    <header className="practiceBar" onPointerMove={handleGlassPointerMove} onPointerLeave={handleGlassPointerLeave}>
      <div className="practiceBarInner">
        <button type="button" className="practiceBackBtn" aria-label="返回" onClick={onExit}>
          <ChevronLeftIcon size={18} />
          <span>返回</span>
        </button>

        <div className="practiceBarTitle">
          <h1 ref={titleRef} tabIndex={-1}>
            <strong>{run.title}</strong>
          </h1>
          <span>
            {isSettled
              ? `已完成 · ${formatScoreValue(settledRun!.totalScore)} / ${formatScoreValue(settledRun!.maxScore)} 分${noteCount > 0 ? ` · 笔记 ${noteCount}` : ''}`
              : `已答 ${answeredCount} / ${questionsLength}${flaggedCount > 0 ? ` · 存疑 ${flaggedCount}` : ''}${noteCount > 0 ? ` · 笔记 ${noteCount}` : ''}${unansweredCount === 0 ? ' · 已全答' : ''} · ${activeRun!.mode === 'study' ? '逐题看' : '模考'}`}
            {resolvedSyncState === 'offline_dirty' ? ' · 离线暂存' : !isOnline ? ' · 离线' : ''}
          </span>
        </div>

        <div className="practiceBarRight">
          {!isSettled && (
            <PracticeTimerButton
              ref={timerRef}
              runId={run.id}
              initialElapsedMs={activeRun?.elapsedMs ?? 0}
              timerLimitSec={run.timerLimitSec}
              isSettled={isSettled}
              onPersistElapsed={(rId, ms) => onUpdateRunTimer?.(rId, { elapsedMs: ms })}
              onNotify={onNotify}
              metaText={!isSettled ? `已答 ${answeredCount}/${questionsLength}` : undefined}
            />
          )}

          {syncConnected && canSyncNow && (
            <button
              type="button"
              className={`iconToolBtn sm syncIconBtn connected${syncMeta.modifierClass}`}
              disabled={syncing}
              onClick={() => {
                onFlushNote()
                onSyncNow()
              }}
              title={syncMeta.title}
              aria-label={syncMeta.ariaLabel}
            >
              {resolvedSyncState === 'syncing' ? (
                <RefreshIcon size={16} className="spin" />
              ) : syncMeta.isOffline ? (
                <CloudOffIcon size={16} />
              ) : (
                <CloudIcon size={16} />
              )}
              <span className="syncBadgeDot" aria-hidden="true" />
            </button>
          )}

          {showSidePaneToggle && onToggleSidePane && (
            <button
              id="practice-side-pane-toggle"
              type="button"
              className={`btn sm soft sidePaneToggleBtn${sidePaneOpen ? ' active' : ''}`}
              aria-pressed={sidePaneOpen}
              onClick={onToggleSidePane}
              title={sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'}
              aria-label={sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'}
            >
              <GridIcon size={15} />
              <span className="sidePaneToggleLabel">答题卡与笔记</span>
              {!sidePaneOpen && hasSidePaneIndicator && <span className="sidePaneToggleDot" aria-hidden="true" />}
            </button>
          )}

          <button
            type="button"
            className="iconToolBtn sm practiceThemeBtn"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换为日间模式' : '切换为夜间模式'}
            aria-label={theme === 'dark' ? '切换为日间模式' : '切换为夜间模式'}
          >
            {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>

          {!isSettled && (
            <button type="button" className="btn sm primary" onClick={onSubmitClick}>
              交卷
            </button>
          )}
        </div>
      </div>
      <div
        className="practiceProgressLine"
        role="progressbar"
        aria-label="本轮作答进度"
        aria-valuemin={0}
        aria-valuemax={questionsLength}
        aria-valuenow={progressAnswered}
        aria-valuetext={
          isSettled ? `本轮已结算，共 ${questionsLength} 题` : `已答 ${answeredCount} / ${questionsLength} 题`
        }
      >
        <i style={{ width: `${progressPct}%` }} />
      </div>
    </header>
  )
})
