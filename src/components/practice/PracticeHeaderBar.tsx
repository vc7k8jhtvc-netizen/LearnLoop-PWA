import type { MutableRef } from 'preact/hooks'
import type { SyncVisualMeta } from '../../lib/autoSync'
import type { ActiveRun, SettledRun, SyncVisualState, ThemeMode } from '../../types'
import {
  ChevronLeftIcon,
  CloudIcon,
  CloudOffIcon,
  GridIcon,
  MoonIcon,
  RefreshIcon,
  SparklesIcon,
  SunIcon,
} from '../Icons'
import { PracticeTimerButton, type PracticeTimerHandle } from './PracticeTimerButton'
import { formatScoreValue } from './SettledOverviewCard'

interface Props {
  run: ActiveRun | SettledRun
  activeRun?: ActiveRun
  settledRun?: SettledRun
  isSettled: boolean
  questionsLength: number
  answeredCount: number
  unansweredCount: number
  flaggedCount: number
  noteCount: number
  wrongOrSkipCount: number
  progressAnswered: number
  progressPct: number
  theme: ThemeMode
  syncConnected: boolean
  syncing: boolean
  resolvedSyncState: SyncVisualState
  syncMeta: SyncVisualMeta
  isOnline: boolean
  timerRef: MutableRef<PracticeTimerHandle | null>
  onExit: () => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onSyncNow?: () => void
  onFlushNote: () => void
  onToggleTheme: () => void
  onSubmitClick: (e?: Event) => void
  showSidePaneToggle?: boolean
  sidePaneOpen?: boolean
  onToggleSidePane?: () => void
  onCopyWrongReview: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Sticky practice focus top bar showing run status, timer, sync state,
 * theme toggle, submit/review action, and answer progress bar.
 */
export function PracticeHeaderBar({
  run,
  activeRun,
  settledRun,
  isSettled,
  questionsLength,
  answeredCount,
  unansweredCount,
  flaggedCount,
  noteCount,
  wrongOrSkipCount,
  progressAnswered,
  progressPct,
  theme,
  syncConnected,
  syncing,
  resolvedSyncState,
  syncMeta,
  isOnline,
  timerRef,
  onExit,
  onUpdateRunTimer,
  onSyncNow,
  onFlushNote,
  onToggleTheme,
  onSubmitClick,
  showSidePaneToggle = false,
  sidePaneOpen = false,
  onToggleSidePane,
  onCopyWrongReview,
  onNotify,
}: Props) {
  return (
    <header className="practiceBar" role="presentation">
      <div className="practiceBarInner">
        <button type="button" className="practiceBackBtn" aria-label="返回" onClick={onExit}>
          <ChevronLeftIcon size={18} />
          <span>返回</span>
        </button>

        <div className="practiceBarTitle">
          <strong>{run.title}</strong>
          <span>
            {isSettled
              ? `已完成 · ${formatScoreValue(settledRun!.totalScore)} / ${formatScoreValue(settledRun!.maxScore)} 分`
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
            />
          )}

          {syncConnected && onSyncNow && (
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
              type="button"
              className={`iconToolBtn sm${sidePaneOpen ? ' active' : ''}`}
              aria-pressed={sidePaneOpen}
              onClick={onToggleSidePane}
              title={sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'}
              aria-label={sidePaneOpen ? '收起答题卡与笔记' : '展开答题卡与笔记'}
            >
              <GridIcon size={16} />
            </button>
          )}

          <button
            type="button"
            className="iconToolBtn sm"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换清爽日间' : '切换护眼暗夜'}
            aria-label={theme === 'dark' ? '切换清爽日间' : '切换护眼暗夜'}
          >
            {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>

          {!isSettled && (
            <button type="button" className="btn sm primary" onClick={onSubmitClick}>
              交卷
            </button>
          )}
          {isSettled && wrongOrSkipCount > 0 && (
            <button type="button" className="btn sm ai" title="错题复盘" onClick={onCopyWrongReview}>
              <SparklesIcon size={14} />
              <span className="hideOnTiny">错题复盘</span>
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
}
