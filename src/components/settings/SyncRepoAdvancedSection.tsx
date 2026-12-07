import { useState } from 'preact/hooks'
import { MIN_SYNC_PASSPHRASE_LENGTH } from '../../lib/syncCredentials'
import { getSyncVisualMeta } from '../../lib/syncVisual'
import type { SyncVisualState } from '../../types'
import { ChevronDownIcon } from '../Icons'

export interface SyncConfigForm {
  githubOwner: string
  githubRepo: string
  githubBranch: string
  githubPath: string
  autoSyncOnSubmit: boolean
}

function formatBeijingTime(ms?: number): string {
  if (!ms) return '尚未同步'
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

interface SyncRepoAdvancedSectionProps {
  lastSyncedAt?: number
  syncUnlocked: boolean
  syncVisualState?: SyncVisualState
  syncForm: SyncConfigForm
  onChangeField: (patch: Partial<SyncConfigForm>) => void
}

/**
 * Sync status footer plus collapsible PAT configuration guide and custom repository settings.
 */
export function SyncRepoAdvancedSection({
  lastSyncedAt,
  syncUnlocked,
  syncVisualState,
  syncForm,
  onChangeField,
}: SyncRepoAdvancedSectionProps) {
  const [showAdvancedRepo, setShowAdvancedRepo] = useState(false)
  const [showTokenGuide, setShowTokenGuide] = useState(false)

  return (
    <>
      <div className="syncMetaFooter">
        <span>
          最近同步：<b>{formatBeijingTime(lastSyncedAt)}</b>
          {syncUnlocked && syncVisualState ? getSyncVisualMeta(syncVisualState).footerHint : ''}
        </span>
        <div className="disclosureRow">
          <button
            type="button"
            className="linkToggleBtn"
            aria-expanded={showTokenGuide}
            onClick={() => setShowTokenGuide((v) => !v)}
          >
            <span>如何配置安全同步</span>
            <ChevronDownIcon size={14} className={showTokenGuide ? 'rotated' : undefined} />
          </button>
          <button
            type="button"
            className="linkToggleBtn"
            aria-expanded={showAdvancedRepo}
            onClick={() => setShowAdvancedRepo((v) => !v)}
          >
            <span>自定义同步仓库</span>
            <ChevronDownIcon size={14} className={showAdvancedRepo ? 'rotated' : undefined} />
          </button>
        </div>
      </div>

      {showTokenGuide && (
        <div className="helpBox">
          <strong>4 步配置端到端加密同步：</strong>
          <br />
          1. 建议在 GitHub 新建私有仓库专门存放同步数据；如继续使用公开分支，数据会经本地 AES-256-GCM 加密后上传。
          <br />
          2. GitHub → Settings → Developer settings → Personal access tokens → <code>Fine-grained tokens</code> →
          Repository access 选择 <code>Only select repositories</code> → 仅勾选{' '}
          <code>{syncForm.githubRepo || 'LearnLoop-PWA'}</code>。
          <br />
          3. Permissions → Repository permissions → <code>Contents</code> 设为 <code>Read and write</code>
          （建议设置较短有效期）。
          <br />
          4. 粘贴 PAT 并设置至少 {MIN_SYNC_PASSPHRASE_LENGTH}{' '}
          位的加密口令（双端保持一致，自动忽略首尾空白），点击「保存配置」即可长期使用。
        </div>
      )}

      {showAdvancedRepo && (
        <div className="advancedRepoBox">
          <div className="fieldGrid2">
            <div className="fieldGroup">
              <label htmlFor="gh-owner">GitHub 用户名</label>
              <input
                id="gh-owner"
                type="text"
                className="textInput"
                value={syncForm.githubOwner}
                onInput={(e) => onChangeField({ githubOwner: (e.target as HTMLInputElement).value })}
              />
            </div>
            <div className="fieldGroup">
              <label htmlFor="gh-repo">仓库名</label>
              <input
                id="gh-repo"
                type="text"
                className="textInput"
                value={syncForm.githubRepo}
                onInput={(e) => onChangeField({ githubRepo: (e.target as HTMLInputElement).value })}
              />
            </div>
          </div>
          <div className="fieldGrid2">
            <div className="fieldGroup">
              <label htmlFor="gh-branch">同步分支名</label>
              <input
                id="gh-branch"
                type="text"
                className="textInput"
                value={syncForm.githubBranch}
                onInput={(e) => onChangeField({ githubBranch: (e.target as HTMLInputElement).value })}
              />
            </div>
            <div className="fieldGroup">
              <label htmlFor="gh-path">同步文件路径</label>
              <input
                id="gh-path"
                type="text"
                className="textInput"
                value={syncForm.githubPath}
                onInput={(e) => onChangeField({ githubPath: (e.target as HTMLInputElement).value })}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
