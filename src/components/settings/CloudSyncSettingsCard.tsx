import { useEffect, useRef, useState } from 'preact/hooks'
import { getSyncVisualMeta } from '../../lib/syncVisual'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  assessSyncPassphraseStrength,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from '../../lib/crypto'
import { rotateSyncPassphrase, testGitHubConnection } from '../../lib/githubSync'
import type { LocalSettings, SyncCredentials, SyncVisualState } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { ChevronDownIcon, CloudIcon, RefreshIcon } from '../Icons'

interface SyncConfigForm {
  githubOwner: string
  githubRepo: string
  githubBranch: string
  githubPath: string
  autoSyncOnSubmit: boolean
}

function pickSyncForm(settings: LocalSettings): SyncConfigForm {
  return {
    githubOwner: settings.githubOwner,
    githubRepo: settings.githubRepo,
    githubBranch: settings.githubBranch,
    githubPath: settings.githubPath,
    autoSyncOnSubmit: settings.autoSyncOnSubmit,
  }
}

function formatBeijingTime(ms?: number): string {
  if (!ms) return '尚未同步'
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

interface Props {
  settings: LocalSettings
  syncCredentials: SyncCredentials
  syncing: boolean
  syncVisualState?: SyncVisualState

  onUpdateCredentials: (next: SyncCredentials) => Promise<boolean>
  onUpdateSyncConfig: (settings: LocalSettings, credentials: SyncCredentials) => Promise<boolean>
  onSyncNow: () => void
  onRotatePassphrase?: (nextPassphrase: string) => Promise<{ rotatedAt: number; sha?: string }>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for client-side encrypted GitHub sync credentials (IDB-only),
 * repository configuration, connection testing, and manual sync triggers.
 */
export function CloudSyncSettingsCard({
  settings,
  syncCredentials,
  syncing,
  syncVisualState,
  onUpdateCredentials,
  onUpdateSyncConfig,
  onSyncNow,
  onRotatePassphrase,
  onNotify,
}: Props) {
  const [syncForm, setSyncForm] = useState<SyncConfigForm>(() => pickSyncForm(settings))
  const [syncDirty, setSyncDirty] = useState(false)
  const syncDirtyRef = useRef(false)
  const saveConfigBtnRef = useRef<HTMLButtonElement | null>(null)
  const [credForm, setCredForm] = useState<SyncCredentials>(syncCredentials)
  const [credDirty, setCredDirty] = useState(false)
  const credDirtyRef = useRef(false)

  const [showAdvancedRepo, setShowAdvancedRepo] = useState(false)
  const [showTokenGuide, setShowTokenGuide] = useState(false)
  const [testing, setTesting] = useState(false)
  const testMountedRef = useRef(true)
  useEffect(() => {
    testMountedRef.current = true
    return () => {
      testMountedRef.current = false
    }
  }, [])

  const [showRotation, setShowRotation] = useState(false)
  const [rotationNext, setRotationNext] = useState('')
  const [rotationConfirm, setRotationConfirm] = useState('')
  const [rotating, setRotating] = useState(false)

  function markSyncDirty(dirty: boolean) {
    syncDirtyRef.current = dirty
    setSyncDirty(dirty)
  }

  function markCredDirty(dirty: boolean) {
    credDirtyRef.current = dirty
    setCredDirty(dirty)
  }

  useEffect(() => {
    if (!syncDirtyRef.current) {
      setSyncForm(pickSyncForm(settings))
    }
  }, [settings])

  useEffect(() => {
    if (!credDirtyRef.current) {
      setCredForm(syncCredentials)
    }
  }, [syncCredentials])

  const syncUnlocked =
    syncCredentials.githubToken.trim().length > 0 && isValidSyncPassphrase(syncCredentials.syncPassphrase)
  const draftPassphraseValid = isValidSyncPassphrase(credForm.syncPassphrase)
  const draftPassphraseStrength = assessSyncPassphraseStrength(credForm.syncPassphrase)
  const rotationStrength = assessSyncPassphraseStrength(rotationNext)

  function buildNormalizedSyncPatch(): SyncConfigForm {
    return {
      githubOwner: syncForm.githubOwner.trim(),
      githubRepo: syncForm.githubRepo.trim(),
      githubBranch: syncForm.githubBranch.trim() || 'sync',
      githubPath: syncForm.githubPath.trim() || 'progress.json',
      autoSyncOnSubmit: syncForm.autoSyncOnSubmit,
    }
  }

  async function handleSaveSyncSettings() {
    const patch = buildNormalizedSyncPatch()
    if (credForm.syncPassphrase.length > 0 && !draftPassphraseValid) {
      onNotify(`同步加密口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`, 'error')
      return
    }

    const cleanCreds: SyncCredentials = {
      githubToken: credForm.githubToken.trim(),
      syncPassphrase: credForm.syncPassphrase,
    }

    const ok = await onUpdateSyncConfig({ ...settings, ...patch }, cleanCreds)
    if (!ok) return
    setSyncForm(patch)
    setCredForm(cleanCreds)
    markSyncDirty(false)
    markCredDirty(false)

    if (cleanCreds.githubToken && cleanCreds.syncPassphrase) {
      onNotify('配置与加密密钥已保存到本机 IndexedDB，后续无需重复输入', 'success')
    } else if (cleanCreds.githubToken) {
      onNotify('仓库配置与 Token 已保存，请补充至少 8 位加密口令后再执行同步', 'info')
    } else {
      onNotify('仓库配置已保存到本机', 'success')
    }
  }

  function handleSyncNowClick() {
    if (syncDirty || credDirty) {
      onNotify('你有未保存的同步配置或密钥改动，请先点击「保存配置」后再立即同步', 'info')
      return
    }
    onSyncNow()
  }

  async function handleRotatePassphrase() {
    const next = normalizeSyncPassphrase(rotationNext)
    if (!isValidSyncPassphrase(next)) {
      onNotify(`新口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`, 'error')
      return
    }
    if (next !== normalizeSyncPassphrase(rotationConfirm)) {
      onNotify('两次输入的新口令不一致', 'error')
      return
    }

    setRotating(true)
    try {
      if (onRotatePassphrase) {
        await onRotatePassphrase(next)
      } else {
        await rotateSyncPassphrase(settings, syncCredentials, next)
      }
      const saved = await onUpdateCredentials({
        ...syncCredentials,
        syncPassphrase: next,
      })
      if (!saved) {
        setCredForm((prev) => ({ ...prev, syncPassphrase: next }))
        markCredDirty(true)
        onNotify('云端密文已改用新口令，但本机密钥保存失败；请保持当前页面并重新保存新口令', 'error')
        return
      }
      setCredForm((prev) => ({ ...prev, syncPassphrase: next }))
      markCredDirty(false)
      setRotationNext('')
      setRotationConfirm('')
      setShowRotation(false)
      onNotify('云端密文已使用新口令重新加密并原子更新，本机密钥已同步保存', 'success')
    } catch (err) {
      onNotify(err instanceof Error ? `口令轮换失败：${err.message}` : '口令轮换失败', 'error')
    } finally {
      setRotating(false)
    }
  }

  const [clearCredsTrigger, setClearCredsTrigger] = useState<HTMLButtonElement | null>(null)

  async function confirmClearSavedCredentials() {
    setClearCredsTrigger(null)
    const empty: SyncCredentials = { githubToken: '', syncPassphrase: '' }
    const ok = await onUpdateCredentials(empty)
    if (ok) {
      setCredForm(empty)
      markCredDirty(false)
      onNotify('已从本机清除 GitHub Token 与加密口令', 'info')
    }
  }

  async function handleTestConnection() {
    const patch = buildNormalizedSyncPatch()
    const candidateSettings: LocalSettings = { ...settings, ...patch }
    const candidateCreds: SyncCredentials = {
      githubToken: credForm.githubToken.trim(),
      syncPassphrase: credForm.syncPassphrase,
    }

    setTesting(true)
    try {
      const msg = await testGitHubConnection(candidateSettings, candidateCreds)
      if (!testMountedRef.current) return
      onNotify(`${msg}（如需生效请点击「保存配置」）`, 'success')
    } catch (err) {
      if (!testMountedRef.current) return
      onNotify(err instanceof Error ? err.message : '连接测试失败', 'error')
    } finally {
      if (testMountedRef.current) setTesting(false)
    }
  }

  return (
    <section id="settings-sync" className="sectionCard" tabIndex={-1} aria-labelledby="sync-settings-title">
      <div className="sectionHeadRow">
        <div className="sectionTitleWithIcon">
          <CloudIcon size={18} />
          <h2 id="sync-settings-title" className="sectionTitle">
            客户端加密云同步
          </h2>
        </div>
        <span className={`statusPill ${syncUnlocked ? 'connected' : ''}`}>
          {syncUnlocked ? '已开启加密同步' : '仅本地存储'}
        </span>
      </div>
      <p className="sectionSub">
        所有学习记录、笔记与复盘模板在离开浏览器前均强制使用 <strong>PBKDF2-SHA256 + AES-256-GCM</strong> 加密。Token
        与口令仅存本机 <code>IndexedDB</code>（一次填写长期免重输），绝不写入 <code>localStorage</code>
        ，也不会随备份导出。
      </p>

      <div className="securityCallout">
        <strong>安全提示：</strong>若你此前曾向公开仓库同步过未加密的 <code>sync/progress.json</code>
        ，即使后续以密文覆写，Git 历史提交仍可查看旧数据；建议删除并重建 <code>sync</code>{' '}
        孤儿分支（或改用私有仓库）并轮换 GitHub PAT。另因同账号 GitHub Pages 共享域名，请确保 PAT
        仅授予本同步仓库最小权限。
      </div>

      <div className="fieldGrid2">
        <div className="fieldGroup">
          <label htmlFor="gh-token">GitHub Fine-grained PAT（仅存本机数据库）</label>
          <input
            id="gh-token"
            type="password"
            className="textInput"
            autoComplete="off"
            value={credForm.githubToken}
            onInput={(e) => {
              const value = (e.target as HTMLInputElement).value
              markCredDirty(true)
              setCredForm((prev) => ({ ...prev, githubToken: value }))
            }}
            placeholder="粘贴 github_pat_... 后保存即可长期使用"
          />
        </div>

        <div className="fieldGroup">
          <label htmlFor="sync-passphrase">
            客户端加密口令（至少 {MIN_SYNC_PASSPHRASE_LENGTH} 位，自动忽略首尾空白）
          </label>
          <input
            id="sync-passphrase"
            type="password"
            className="textInput"
            autoComplete="off"
            value={credForm.syncPassphrase}
            onInput={(e) => {
              const value = (e.target as HTMLInputElement).value
              markCredDirty(true)
              setCredForm((prev) => ({ ...prev, syncPassphrase: value }))
            }}
            placeholder="双端需一致（首尾空格自动忽略），丢失将无法解密"
          />
        </div>
      </div>

      {credForm.syncPassphrase.length > 0 && (
        <div className={`passphraseStrength strength-${draftPassphraseStrength.score}`} role="status">
          <div className="passphraseStrengthHead">
            <span>口令强度</span>
            <strong>{draftPassphraseStrength.label}</strong>
          </div>
          <div className="passphraseStrengthTrack" aria-hidden="true">
            <span style={{ width: `${Math.max(8, draftPassphraseStrength.score * 25)}%` }} />
          </div>
          <p>{draftPassphraseStrength.hints.join('；')}</p>
        </div>
      )}

      <label className="checkboxRow">
        <input
          type="checkbox"
          checked={syncForm.autoSyncOnSubmit}
          onChange={(e) => {
            const checked = (e.target as HTMLInputElement).checked
            markSyncDirty(true)
            setSyncForm((prev) => ({
              ...prev,
              autoSyncOnSubmit: checked,
            }))
          }}
        />
        <span>开启全自动静默加密同步（答题草稿、笔记、交卷、启动与切回前台自动同步，断网不影响本地记录）</span>
      </label>

      <div className="settingsActions">
        <button ref={saveConfigBtnRef} type="button" className="btn primary" onClick={handleSaveSyncSettings}>
          保存配置
        </button>
        <button
          type="button"
          className="btn soft"
          disabled={testing || !credForm.githubToken.trim()}
          onClick={handleTestConnection}
        >
          {testing ? '测试中…' : '测试连接'}
        </button>
        <button type="button" className="btn soft" disabled={syncing || !syncUnlocked} onClick={handleSyncNowClick}>
          <RefreshIcon size={14} className={syncing ? 'spin' : undefined} />
          <span>{syncing ? '加密同步中…' : '立即同步'}</span>
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={syncing || rotating || !syncUnlocked || syncDirty || credDirty}
          onClick={() => setShowRotation((v) => !v)}
          title={syncDirty || credDirty ? '请先保存当前配置再轮换口令' : undefined}
        >
          轮换加密口令…
        </button>
        {(credForm.githubToken || credForm.syncPassphrase || syncUnlocked) && (
          <button
            type="button"
            className="btn ghost"
            aria-haspopup="dialog"
            onClick={(event) => setClearCredsTrigger(event.currentTarget)}
          >
            清除本机密钥
          </button>
        )}
      </div>

      {showRotation && (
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
                onInput={(e) => setRotationNext((e.target as HTMLInputElement).value)}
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
                onInput={(e) => setRotationConfirm((e.target as HTMLInputElement).value)}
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
            <button
              type="button"
              className="btn ghost"
              disabled={rotating}
              onClick={() => {
                setShowRotation(false)
                setRotationNext('')
                setRotationConfirm('')
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={
                rotating ||
                syncing ||
                !isValidSyncPassphrase(rotationNext) ||
                normalizeSyncPassphrase(rotationNext) !== normalizeSyncPassphrase(rotationConfirm)
              }
              onClick={() => void handleRotatePassphrase()}
            >
              {rotating ? '正在轮换并上传…' : '确认轮换口令'}
            </button>
          </div>
        </div>
      )}

      <div className="syncMetaFooter">
        <span>
          最近同步：<b>{formatBeijingTime(settings.lastSyncedAt)}</b>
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
                onInput={(e) => {
                  const value = (e.target as HTMLInputElement).value
                  markSyncDirty(true)
                  setSyncForm((prev) => ({ ...prev, githubOwner: value }))
                }}
              />
            </div>
            <div className="fieldGroup">
              <label htmlFor="gh-repo">仓库名</label>
              <input
                id="gh-repo"
                type="text"
                className="textInput"
                value={syncForm.githubRepo}
                onInput={(e) => {
                  const value = (e.target as HTMLInputElement).value
                  markSyncDirty(true)
                  setSyncForm((prev) => ({ ...prev, githubRepo: value }))
                }}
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
                onInput={(e) => {
                  const value = (e.target as HTMLInputElement).value
                  markSyncDirty(true)
                  setSyncForm((prev) => ({ ...prev, githubBranch: value }))
                }}
              />
            </div>
            <div className="fieldGroup">
              <label htmlFor="gh-path">同步文件路径</label>
              <input
                id="gh-path"
                type="text"
                className="textInput"
                value={syncForm.githubPath}
                onInput={(e) => {
                  const value = (e.target as HTMLInputElement).value
                  markSyncDirty(true)
                  setSyncForm((prev) => ({ ...prev, githubPath: value }))
                }}
              />
            </div>
          </div>
        </div>
      )}

      {clearCredsTrigger && (
        <ActionDialog
          title="清除本机同步密钥"
          description="确认从本机清除已保存的 GitHub Token 与同步加密口令吗？清除后需重新填写才能同步。"
          triggerEl={clearCredsTrigger}
          fallbackRestoreRef={saveConfigBtnRef}
          onClose={() => setClearCredsTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setClearCredsTrigger(null)}>
              取消
            </button>
            <button type="button" className="btn danger" onClick={() => void confirmClearSavedCredentials()}>
              确认清除
            </button>
          </div>
        </ActionDialog>
      )}
    </section>
  )
}
