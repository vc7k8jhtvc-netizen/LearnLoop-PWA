import { useState } from 'preact/hooks'
import type { ManifestSubject } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { PlayIcon } from '../Icons'

interface MockExamDialogProps {
  currentSubject?: ManifestSubject
  triggerEl: HTMLButtonElement
  onClose: () => void
  onStartMockExam: (strategy: 'balanced' | 'weak_first') => void | Promise<void>
}

function buildMockExamDescription(currentSubject?: ManifestSubject): string {
  if (!currentSubject?.examConfig) {
    return '120 分 · 80 道单选 + 20 道多选 · 150 分钟倒计时'
  }
  const cfg = currentSubject.examConfig
  const mins = Math.round(cfg.durationSec / 60)
  const summary = cfg.paperSummary
  const parts: string[] = []
  if (!new RegExp(`\\b${cfg.fullScore}\\s*分`).test(summary)) {
    parts.push(`${cfg.fullScore} 分`)
  }
  parts.push(summary)
  if (!new RegExp(`\\b${mins}\\s*分钟`).test(summary)) {
    parts.push(`${mins} 分钟倒计时`)
  }
  return parts.join(' · ')
}

export function MockExamDialog({ currentSubject, triggerEl, onClose, onStartMockExam }: MockExamDialogProps) {
  const [mockStrategy, setMockStrategy] = useState<'balanced' | 'weak_first'>('balanced')
  const [starting, setStarting] = useState(false)

  async function handleStartMockExam() {
    if (starting) return
    setStarting(true)
    try {
      // Keep the dialog (and its history sentinel) mounted until the lazy mock-exam
      // builder has produced the run, so closing cannot race with route navigation.
      await onStartMockExam(mockStrategy)
      onClose()
    } finally {
      setStarting(false)
    }
  }

  return (
    <ActionDialog
      title="跨年仿真模考"
      description={buildMockExamDescription(currentSubject)}
      triggerEl={triggerEl}
      canClose={!starting}
      onClose={onClose}
    >
      <div className="modeSegment mockStrategyOptions" role="group" aria-label="仿真模考组卷策略">
        <button
          type="button"
          aria-pressed={mockStrategy === 'balanced'}
          className={mockStrategy === 'balanced' ? 'active' : ''}
          disabled={starting}
          onClick={() => setMockStrategy('balanced')}
        >
          均衡随机
        </button>
        <button
          type="button"
          aria-pressed={mockStrategy === 'weak_first'}
          className={mockStrategy === 'weak_first' ? 'active' : ''}
          disabled={starting}
          onClick={() => setMockStrategy('weak_first')}
        >
          薄弱/未做优先
        </button>
      </div>
      <div className="actionDialogActions">
        <button type="button" className="btn ghost" disabled={starting} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn primary" disabled={starting} onClick={() => void handleStartMockExam()}>
          <PlayIcon size={13} />
          <span>{starting ? '正在组卷…' : '开始仿真模考'}</span>
        </button>
      </div>
    </ActionDialog>
  )
}
