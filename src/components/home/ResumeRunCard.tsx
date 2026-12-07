import type { RefObject } from 'preact'
import { useState } from 'preact/hooks'
import type { ActiveRun } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { PlayIcon, XIcon } from '../Icons'

interface ResumeRunCardProps {
  run: ActiveRun
  primary?: boolean
  fallbackRestoreRef?: RefObject<HTMLElement>
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function ResumeRunCard({
  run,
  primary = false,
  fallbackRestoreRef,
  onResumeRun,
  onAbandonRun,
}: ResumeRunCardProps) {
  const [abandonTrigger, setAbandonTrigger] = useState<HTMLButtonElement | null>(null)
  const answeredCount = Object.values(run.drafts).filter(
    (d) =>
      d.selected.length > 0 ||
      Boolean(d.textAnswer?.trim()) ||
      d.gradingStatus === 'self' ||
      d.gradingStatus === 'ai_assisted',
  ).length
  const pct = run.questionIds.length > 0 ? Math.round((answeredCount / run.questionIds.length) * 100) : 0

  return (
    <div className={`resumeCard${primary ? ' primary' : ''}`}>
      <div className="resumeInfo">
        <div className="resumeHeaderRow">
          <span className="resumePill">进行中</span>
          <span className="resumeModeTag">{run.mode === 'study' ? '逐题即看' : '模考交卷'}</span>
          {run.shuffleQuestions && <span className="resumeModeTag">乱序题</span>}
          {run.shuffleOptions && <span className="resumeModeTag">选项洗牌</span>}
        </div>
        <div className="resumeTitle">{run.title}</div>
        <div className="resumeProgressWrap">
          <div className="miniTrack">
            <div className="miniFill" style={{ width: `${pct}%` }} />
          </div>
          <span className="resumeMeta">
            已答 {answeredCount} / {run.questionIds.length} 题
          </span>
        </div>
      </div>
      <div className="resumeActions">
        <button type="button" className="btn sm primary" onClick={() => onResumeRun(run.id)}>
          <PlayIcon size={13} />
          <span>继续</span>
        </button>
        <button
          type="button"
          className="btn sm ghost"
          aria-label="放弃未完成练习"
          title="放弃本次草稿"
          aria-haspopup="dialog"
          onClick={(event) => setAbandonTrigger(event.currentTarget)}
        >
          <XIcon size={15} />
        </button>
      </div>
      {abandonTrigger && (
        <ActionDialog
          title="放弃未完成练习"
          description={`确定放弃未完成的「${run.title}」吗？当前作答草稿将被清除且无法恢复。`}
          triggerEl={abandonTrigger}
          fallbackRestoreRef={fallbackRestoreRef}
          onClose={() => setAbandonTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setAbandonTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setAbandonTrigger(null)
                onAbandonRun(run.id)
              }}
            >
              确认放弃
            </button>
          </div>
        </ActionDialog>
      )}
    </div>
  )
}
