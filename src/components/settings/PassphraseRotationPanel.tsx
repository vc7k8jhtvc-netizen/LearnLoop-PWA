import { useEffect, useRef, useState } from 'preact/hooks'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  assessSyncPassphraseStrength,
  getSyncPassphraseIssue,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from '../../lib/syncCredentials'
import { EyeIcon, EyeOffIcon } from '../Icons'

interface PassphraseRotationPanelProps {
  open: boolean
  syncing: boolean
  onBusyChange?: (busy: boolean) => void
  onCancel: () => void
  onConfirm: (nextPassphrase: string, confirmPassphrase: string) => Promise<boolean> | boolean
}

/**
 * Explicit passphrase rotation form with live strength assessment and atomic update guidance.
 * Input and in-flight state stay local so the parent only coordinates visibility and submission.
 */
export function PassphraseRotationPanel({
  open,
  syncing,
  onBusyChange,
  onCancel,
  onConfirm,
}: PassphraseRotationPanelProps) {
  const [rotationNext, setRotationNext] = useState('')
  const [rotationConfirm, setRotationConfirm] = useState('')
  const [showNext, setShowNext] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [rotating, setRotating] = useState(false)
  const mountedRef = useRef(true)
  const rotationStrength = assessSyncPassphraseStrength(rotationNext)
  const rotationIssue = getSyncPassphraseIssue(rotationNext)
  const canConfirm =
    !rotating &&
    !syncing &&
    isValidSyncPassphrase(rotationNext) &&
    normalizeSyncPassphrase(rotationNext) === normalizeSyncPassphrase(rotationConfirm)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (open) return
    setShowNext(false)
    setShowConfirm(false)
  }, [open])

  function handleCancel() {
    setRotationNext('')
    setRotationConfirm('')
    setShowNext(false)
    setShowConfirm(false)
    onCancel()
  }

  async function handleConfirm() {
    if (!canConfirm) return
    setRotating(true)
    onBusyChange?.(true)
    try {
      const succeeded = await onConfirm(rotationNext, rotationConfirm)
      if (succeeded && mountedRef.current) {
        setRotationNext('')
        setRotationConfirm('')
      }
    } finally {
      if (mountedRef.current) setRotating(false)
      onBusyChange?.(false)
    }
  }

  if (!open) return null

  return (
    <div className="securityCallout passphraseRotationPanel" role="region" aria-label="轮换同步加密口令">
      <strong>轮换同步口令：</strong>
      先用当前口令解密远端并重新加密上传；失败则保持不变。
      <div className="fieldGrid2 rotationFieldGrid">
        <div className="fieldGroup">
          <label htmlFor="rotation-passphrase">新加密口令（至少 {MIN_SYNC_PASSPHRASE_LENGTH} 位）</label>
          <div className="secretInputWrap">
            {showNext ? (
              <input
                id="rotation-passphrase"
                type="text"
                className="textInput"
                autoComplete="new-password"
                value={rotationNext}
                onInput={(e) => setRotationNext((e.target as HTMLInputElement).value)}
              />
            ) : (
              <input
                id="rotation-passphrase"
                type="password"
                className="textInput"
                autoComplete="new-password"
                value={rotationNext}
                onInput={(e) => setRotationNext((e.target as HTMLInputElement).value)}
              />
            )}
            <button
              type="button"
              className="secretToggleBtn"
              aria-pressed={showNext}
              aria-label={showNext ? '隐藏新加密口令' : '显示新加密口令'}
              onClick={() => setShowNext((v) => !v)}
            >
              {showNext ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
        </div>
        <div className="fieldGroup">
          <label htmlFor="rotation-confirm">再次输入新口令</label>
          <div className="secretInputWrap">
            {showConfirm ? (
              <input
                id="rotation-confirm"
                type="text"
                className="textInput"
                autoComplete="new-password"
                value={rotationConfirm}
                onInput={(e) => setRotationConfirm((e.target as HTMLInputElement).value)}
              />
            ) : (
              <input
                id="rotation-confirm"
                type="password"
                className="textInput"
                autoComplete="new-password"
                value={rotationConfirm}
                onInput={(e) => setRotationConfirm((e.target as HTMLInputElement).value)}
              />
            )}
            <button
              type="button"
              className="secretToggleBtn"
              aria-pressed={showConfirm}
              aria-label={showConfirm ? '隐藏确认新口令' : '显示确认新口令'}
              onClick={() => setShowConfirm((v) => !v)}
            >
              {showConfirm ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
        </div>
      </div>
      {rotationNext.length > 0 && (
        <div className={`passphraseStrength strength-${rotationStrength.score}`} role="status">
          <div className="passphraseStrengthHead">
            <span>新口令强度</span>
            <strong>{rotationStrength.label}</strong>
          </div>
          <div className="passphraseStrengthTrack" aria-hidden="true">
            <span style={{ width: `${Math.max(8, rotationStrength.score * 25)}%` }} />
          </div>
          <p>{rotationIssue ? rotationIssue.message : rotationStrength.hints.join('；')}</p>
        </div>
      )}
      <div className="settingsActions">
        <button type="button" className="btn ghost" disabled={rotating} onClick={handleCancel}>
          取消
        </button>
        <button type="button" className="btn primary" disabled={!canConfirm} onClick={() => void handleConfirm()}>
          {rotating ? '正在轮换并上传…' : '确认轮换口令'}
        </button>
      </div>
    </div>
  )
}
