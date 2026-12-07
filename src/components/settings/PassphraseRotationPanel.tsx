import { assessSyncPassphraseStrength, isValidSyncPassphrase, normalizeSyncPassphrase } from '../../lib/crypto'

interface PassphraseRotationPanelProps {
  rotationNext: string
  rotationConfirm: string
  rotating: boolean
  syncing: boolean
  onChangeNext: (value: string) => void
  onChangeConfirm: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Explicit passphrase rotation form with live strength assessment and atomic update guidance.
 */
export function PassphraseRotationPanel({
  rotationNext,
  rotationConfirm,
  rotating,
  syncing,
  onChangeNext,
  onChangeConfirm,
  onCancel,
  onConfirm,
}: PassphraseRotationPanelProps) {
  const rotationStrength = assessSyncPassphraseStrength(rotationNext)
  const canConfirm =
    !rotating &&
    !syncing &&
    isValidSyncPassphrase(rotationNext) &&
    normalizeSyncPassphrase(rotationNext) === normalizeSyncPassphrase(rotationConfirm)

  return (
    <div className="securityCallout passphraseRotationPanel" role="region" aria-label="轮换同步加密口令">
      <strong>显式轮换同步口令：</strong>
      系统会先用本机当前口令解密远端密文，再用新口令重新加密并通过当前文件 SHA
      原子更新。上传失败时远端旧密文与本机旧口令均保持不变。
      <div className="fieldGrid2 rotationFieldGrid">
        <div className="fieldGroup">
          <label htmlFor="rotation-passphrase">新加密口令</label>
          <input
            id="rotation-passphrase"
            type="password"
            className="textInput"
            autoComplete="new-password"
            value={rotationNext}
            onInput={(e) => onChangeNext((e.target as HTMLInputElement).value)}
          />
        </div>
        <div className="fieldGroup">
          <label htmlFor="rotation-confirm">再次输入新口令</label>
          <input
            id="rotation-confirm"
            type="password"
            className="textInput"
            autoComplete="new-password"
            value={rotationConfirm}
            onInput={(e) => onChangeConfirm((e.target as HTMLInputElement).value)}
          />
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
          <p>{rotationStrength.hints.join('；')}</p>
        </div>
      )}
      <div className="settingsActions">
        <button type="button" className="btn ghost" disabled={rotating} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn primary" disabled={!canConfirm} onClick={onConfirm}>
          {rotating ? '正在轮换并上传…' : '确认轮换口令'}
        </button>
      </div>
    </div>
  )
}
