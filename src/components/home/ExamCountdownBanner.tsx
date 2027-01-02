import { useEffect, useState } from 'preact/hooks'
import { getExamCountdown, getNextBeijingMidnightDelayMs } from '../../lib/examCountdown'
import { ClockIcon } from '../Icons'

export interface ExamCountdownBannerProps {
  /** Exam name from the active subject metadata; omit to show the default countdown. */
  examName?: string
}

const COUNTDOWN_EXAM_NAME = '中级注册安全工程师'

export function ExamCountdownBanner({ examName }: ExamCountdownBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const refresh = () => setNowMs(Date.now())
    const timeoutId = window.setTimeout(refresh, getNextBeijingMidnightDelayMs(nowMs))
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
    }

    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.clearTimeout(timeoutId)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [nowMs])

  if (examName && examName !== COUNTDOWN_EXAM_NAME) return null

  const countdown = getExamCountdown(nowMs)
  const summary =
    countdown.phase === 'upcoming'
      ? `距离 ${countdown.targetDateLabel} 考试还有 ${countdown.daysRemaining} 天`
      : countdown.phase === 'today'
        ? `${countdown.targetDateLabel} 考试今天开始`
        : `${countdown.targetDateLabel} 考试已开始，已过 ${countdown.daysElapsed} 天`

  return (
    <aside className="examCountdown" data-phase={countdown.phase} aria-label={`考试倒计时：${summary}`}>
      <span className="examCountdownIcon" aria-hidden="true">
        <ClockIcon size={18} />
      </span>
      <span className="examCountdownCopy">
        <span className="examCountdownTitle">{COUNTDOWN_EXAM_NAME}考试</span>
        <span className="examCountdownDate">{countdown.targetDateLabel} · 北京时间</span>
      </span>
      <span className="examCountdownReadout">
        {countdown.phase === 'upcoming' ? (
          <>
            <span className="examCountdownValueLabel">距离考试还有</span>
            <strong className="examCountdownValue">
              {countdown.daysRemaining}
              <small>天</small>
            </strong>
          </>
        ) : countdown.phase === 'today' ? (
          <strong className="examCountdownValue">
            今天
            <small>开始考试</small>
          </strong>
        ) : (
          <>
            <span className="examCountdownValueLabel">距开考已过</span>
            <strong className="examCountdownValue">
              {countdown.daysElapsed}
              <small>天</small>
            </strong>
          </>
        )}
      </span>
    </aside>
  )
}
