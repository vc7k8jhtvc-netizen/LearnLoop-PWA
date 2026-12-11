import { forwardRef } from 'preact/compat'
import { useImperativeHandle } from 'preact/hooks'
import { usePracticeTimer } from '../../hooks/usePracticeTimer'
import { ClockIcon } from '../Icons'

export interface PracticeTimerHandle {
  flush: () => number
}

interface Props {
  runId: string
  initialElapsedMs: number
  timerLimitSec?: number
  isSettled: boolean
  onPersistElapsed: (runId: string, elapsedMs: number) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  metaText?: string
}

export const PracticeTimerButton = forwardRef<PracticeTimerHandle, Props>(function PracticeTimerButton(
  { runId, initialElapsedMs, timerLimitSec, isSettled, onPersistElapsed, onNotify, metaText },
  ref,
) {
  const timer = usePracticeTimer({
    runId,
    initialElapsedMs,
    timerLimitSec,
    isSettled,
    onPersistElapsed,
    onNotify,
  })

  const { getLatestElapsedMs } = timer
  useImperativeHandle(
    ref,
    () => ({
      flush: () => getLatestElapsedMs(),
    }),
    [getLatestElapsedMs],
  )

  if (isSettled) return null

  return (
    <button
      type="button"
      className={`practiceTimerBtn${timer.isWarning ? ' warning' : ''}`}
      onClick={timer.toggleDisplayMode}
      title="点击切换倒计时/正计时/隐藏（切后台自动暂停）"
      aria-label={`计时器：${timer.displayText}${metaText ? `，${metaText}` : ''}，点击切换显示模式`}
    >
      <ClockIcon size={13} />
      <span className="practiceTimerTime">{timer.displayText}</span>
      {metaText && <span className="practiceTimerMeta">{metaText}</span>}
    </button>
  )
})
