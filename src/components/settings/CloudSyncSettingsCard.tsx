import { useEffect, useRef, useState } from 'preact/hooks'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  assessSyncPassphraseStrength,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from '../../lib/syncCredentials'
import { buildSyncTargetBinding } from '../../lib/storageSettings'
import { installUnsavedClickGuard } from '../../lib/unsavedFormGuard'
import type { LocalSettings, SyncCredentials, SyncVisualState } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { CloudIcon, EyeIcon, EyeOffIcon, RefreshIcon } from '../Icons'
import { PassphraseRotationPanel } from './PassphraseRotationPanel'
import { SyncRepoAdvancedSection, type SyncConfigForm } from './SyncRepoAdvancedSection'

const SYNC_FORM_DRAFT_KEY = 'learnloop:cloud-sync-draft-v1'

function pickSyncForm(settings: LocalSettings): SyncConfigForm {
  return {
    githubOwner: settings.githubOwner,
    githubRepo: settings.githubRepo,
    githubBranch: settings.githubBranch,
    githubPath: settings.githubPath,
    autoSyncOnSubmit: settings.autoSyncOnSubmit,
  }
}

function getSyncDraftStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return (window as unknown as { sessionStorage?: Storage }).sessionStorage ?? null
  } catch {
    return null
  }
}

function readSyncFormDraft(): Partial<SyncConfigForm> | null {
  const storage = getSyncDraftStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(SYNC_FORM_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    const draft: Partial<SyncConfigForm> = {}
    for (const [key, value] of Object.entries(record)) {
      if (
        (key === 'githubOwner' || key === 'githubRepo' || key === 'githubBranch' || key === 'githubPath') &&
        typeof value === 'string'
      ) {
        draft[key] = value.slice(0, 300)
      } else if (key === 'autoSyncOnSubmit' && typeof value === 'boolean') {
        draft.autoSyncOnSubmit = value
      }
    }
    return Object.keys(draft).length > 0 ? draft : null
  } catch {
    return null
  }
}

function writeSyncFormDraft(form: SyncConfigForm): void {
  const storage = getSyncDraftStorage()
  if (!storage) return
  try {
    // Only non-sensitive target fields are drafted; Token and passphrase never
    // enter sessionStorage/localStorage.
    storage.setItem(SYNC_FORM_DRAFT_KEY, JSON.stringify(form))
  } catch {
    // Ignore quota/private-mode storage failures; the form still works in memory.
  }
}

function clearSyncFormDraft(): void {
  const storage = getSyncDraftStorage()
  if (!storage) return
  try {
    storage.removeItem(SYNC_FORM_DRAFT_KEY)
  } catch {
    // Ignore storage failures.
  }
}

function resolveInitialSyncForm(settings: LocalSettings): { form: SyncConfigForm; dirty: boolean } {
  const base = pickSyncForm(settings)
  const draft = readSyncFormDraft()
  if (!draft) return { form: base, dirty: false }
  const form: SyncConfigForm = {
    ...base,
    ...(draft.githubOwner !== undefined ? { githubOwner: draft.githubOwner } : {}),
    ...(draft.githubRepo !== undefined ? { githubRepo: draft.githubRepo } : {}),
    ...(draft.githubBranch !== undefined ? { githubBranch: draft.githubBranch } : {}),
    ...(draft.githubPath !== undefined ? { githubPath: draft.githubPath } : {}),
    ...(draft.autoSyncOnSubmit !== undefined ? { autoSyncOnSubmit: draft.autoSyncOnSubmit } : {}),
  }
  const dirty =
    form.githubOwner !== base.githubOwner ||
    form.githubRepo !== base.githubRepo ||
    form.githubBranch !== base.githubBranch ||
    form.githubPath !== base.githubPath ||
    form.autoSyncOnSubmit !== base.autoSyncOnSubmit
  return { form, dirty }
}

interface Props {
  settings: LocalSettings
  syncCredentials: SyncCredentials
  syncing: boolean
  syncVisualState?: SyncVisualState

  onUpdateCredentials: (next: SyncCredentials) => Promise<boolean>
  onUpdateSyncConfig: (settings: LocalSettings, credentials: SyncCredentials) => Promise<boolean>
  onSyncNow: () => void
  onRotatePassphrase?: (
    nextPassphrase: string,
    persistCredentials?: (next: SyncCredentials) => Promise<boolean>,
  ) => Promise<{ rotatedAt: number; sha?: string; credentialsSaved?: boolean }>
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
  const initialSyncStateRef = useRef<{ form: SyncConfigForm; dirty: boolean } | null>(null)
  if (!initialSyncStateRef.current) {
    initialSyncStateRef.current = resolveInitialSyncForm(settings)
  }
  const [syncForm, setSyncForm] = useState<SyncConfigForm>(initialSyncStateRef.current.form)
  const [syncDirty, setSyncDirty] = useState(initialSyncStateRef.current.dirty)
  const syncDirtyRef = useRef(initialSyncStateRef.current.dirty)
  const [targetError, setTargetError] = useState<string | null>(null)
  const saveConfigBtnRef = useRef<HTMLButtonElement | null>(null)
  const [credForm, setCredForm] = useState<SyncCredentials>(syncCredentials)
  const [credDirty, setCredDirty] = useState(false)
  const credDirtyRef = useRef(false)
  const sectionRef = useRef<HTMLElement | null>(null)

  const [testing, setTesting] = useState(false)
  const testMountedRef = useRef(true)
  useEffect(() => {
    testMountedRef.current = true
    return () => {
      testMountedRef.current = false
    }
  }, [])

  const [showRotation, setShowRotation] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [rotationNext, setRotationNext] = useState('')
  const [rotationConfirm, setRotationConfirm] = useState('')
  const [rotating, setRotating] = useState(false)
  const [clearCredsTrigger, setClearCredsTrigger] = useState<HTMLButtonElement | null>(null)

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

  const syncTargetValid = Boolean(buildSyncTargetBinding(settings))
  const syncUnlocked =
    syncTargetValid &&
    syncCredentials.githubToken.trim().length > 0 &&
    isValidSyncPassphrase(syncCredentials.syncPassphrase)
  const draftPassphraseValid = isValidSyncPassphrase(credForm.syncPassphrase)
  const draftPassphraseStrength = assessSyncPassphraseStrength(credForm.syncPassphrase)
  const hasUnsavedChanges = syncDirty || credDirty

  useEffect(() => {
    if (syncDirty) {
      writeSyncFormDraft(syncForm)
    } else {
      clearSyncFormDraft()
    }
  }, [syncDirty, syncForm])

  useEffect(() => {
    if (!hasUnsavedChanges) return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    const removeClickGuard = installUnsavedClickGuard(
      () => true,
      () => sectionRef.current,
    )
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      removeClickGuard()
    }
  }, [hasUnsavedChanges])

  function buildNormalizedSyncPatch(): SyncConfigForm {
    return {
      githubOwner: syncForm.githubOwner.trim(),
      githubRepo: syncForm.githubRepo.trim(),
      githubBranch: syncForm.githubBranch.trim() || 'sync',
      githubPath: syncForm.githubPath.trim() || 'progress.json',
      autoSyncOnSubmit: syncForm.autoSyncOnSubmit,
    }
  }

  async function handleSaveSyncSettings(): Promise<boolean> {
    const patch = buildNormalizedSyncPatch()
    if (!buildSyncTargetBinding({ ...settings, ...patch })) {
      const msg =
        '同步目标配置无效：请检查 GitHub 用户名（仅字母、数字与连字符）、仓库名、分支名与文件路径（禁止空段、.、..、反斜杠或控制字符）'
      setTargetError(msg)
      onNotify(msg, 'error')
      return false
    }
    setTargetError(null)
    if (credForm.syncPassphrase.length > 0 && !draftPassphraseValid) {
      onNotify(`同步加密口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`, 'error')
      return false
    }

    const cleanCreds: SyncCredentials = {
      githubToken: credForm.githubToken.trim(),
      syncPassphrase: credForm.syncPassphrase,
    }

    const ok = await onUpdateSyncConfig({ ...settings, ...patch }, cleanCreds)
    if (!ok) return false
    setSyncForm(patch)
    setCredForm(cleanCreds)
    markSyncDirty(false)
    markCredDirty(false)
    clearSyncFormDraft()

    if (cleanCreds.githubToken && cleanCreds.syncPassphrase) {
      onNotify('配置与加密密钥已保存到本机 IndexedDB，后续无需重复输入', 'success')
    } else if (cleanCreds.githubToken) {
      onNotify('仓库配置与 Token 已保存，请补充至少 8 位加密口令后再执行同步', 'info')
    } else {
      onNotify('仓库配置已保存到本机', 'success')
    }
    return true
  }

  async function handleSyncNowClick() {
    if (syncDirty || credDirty) {
      const ok = await handleSaveSyncSettings()
      if (!ok) return
      const cleanToken = credForm.githubToken.trim()
      if (!cleanToken || !isValidSyncPassphrase(credForm.syncPassphrase)) return
    }
    onSyncNow()
  }

  async function handleAutoSyncToggle(checked: boolean) {
    setSyncForm((prev) => ({
      ...prev,
      autoSyncOnSubmit: checked,
    }))
    if (!syncDirtyRef.current && !credDirtyRef.current) {
      const ok = await onUpdateSyncConfig({ ...settings, autoSyncOnSubmit: checked }, syncCredentials)
      if (!ok) {
        setSyncForm((prev) => ({ ...prev, autoSyncOnSubmit: !checked }))
        return
      }
      onNotify(checked ? '已开启自动静默加密同步' : '已关闭自动静默加密同步', 'info')
      return
    }
    markSyncDirty(true)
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
      let saved: boolean
      if (onRotatePassphrase) {
        const res = await onRotatePassphrase(next, onUpdateCredentials)
        saved =
          res.credentialsSaved !== undefined
            ? res.credentialsSaved
            : await onUpdateCredentials({
                ...syncCredentials,
                syncPassphrase: next,
              })
      } else {
        const { rotateSyncPassphrase } = await import('../../lib/githubSync')
        await rotateSyncPassphrase(settings, syncCredentials, next)
        saved = await onUpdateCredentials({
          ...syncCredentials,
          syncPassphrase: next,
        })
      }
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
      const { testGitHubConnection } = await import('../../lib/githubSync')
      const msg = await testGitHubConnection(candidateSettings, candidateCreds)
      if (!testMountedRef.current) return
      onNotify(hasUnsavedChanges ? `${msg}（别忘了点击「保存配置」生效）` : msg, 'success')
    } catch (err) {
      if (!testMountedRef.current) return
      onNotify(err instanceof Error ? err.message : '连接测试失败', 'error')
    } finally {
      if (testMountedRef.current) setTesting(false)
    }
  }

  return (
    <section
      id="settings-sync"
      ref={sectionRef}
      className="sectionCard"
      tabIndex={-1}
      aria-labelledby="sync-settings-title"
    >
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
        开启云同步后，所有学习记录与笔记在上传到 GitHub 前均强制使用 <strong>PBKDF2-SHA256 + AES-256-GCM</strong>{' '}
        加密。Token 与口令仅存本机 <code>IndexedDB</code>
        （一次填写长期免重输），绝不写入 <code>localStorage</code>，也不会随备份导出。注意：该加密仅作用于云端同步；
        设置页的「导出进度备份」与 Markdown 导出仍为<strong>明文文件</strong>，请自行妥善保管。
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
          <div className="secretInputWrap">
            {showToken ? (
              <input
                id="gh-token"
                type="text"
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
            ) : (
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
            )}
            <button
              type="button"
              className="secretToggleBtn"
              aria-pressed={showToken}
              aria-label={showToken ? '隐藏 GitHub Token' : '显示 GitHub Token'}
              onClick={() => setShowToken((v) => !v)}
            >
              {showToken ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
        </div>

        <div className="fieldGroup">
          <label htmlFor="sync-passphrase">
            客户端加密口令（至少 {MIN_SYNC_PASSPHRASE_LENGTH} 位，自动忽略首尾空白）
          </label>
          <div className="secretInputWrap">
            {showPassphrase ? (
              <input
                id="sync-passphrase"
                type="text"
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
            ) : (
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
            )}
            <button
              type="button"
              className="secretToggleBtn"
              aria-pressed={showPassphrase}
              aria-label={showPassphrase ? '隐藏同步加密口令' : '显示同步加密口令'}
              onClick={() => setShowPassphrase((v) => !v)}
            >
              {showPassphrase ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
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
            void handleAutoSyncToggle((e.target as HTMLInputElement).checked)
          }}
        />
        <span>开启全自动静默加密同步（答题草稿、笔记、交卷、启动与切回前台自动同步，断网不影响本地记录）</span>
      </label>

      <div className="settingsActions">
        <button
          ref={saveConfigBtnRef}
          type="button"
          className="btn primary"
          onClick={() => void handleSaveSyncSettings()}
        >
          保存配置
        </button>
        {hasUnsavedChanges && (
          <span className="settingsDirtyPill" role="status">
            有未保存更改
          </span>
        )}
        <button
          type="button"
          className="btn soft"
          disabled={testing || !credForm.githubToken.trim()}
          onClick={handleTestConnection}
        >
          {testing ? '测试中…' : '测试连接'}
        </button>
        <button
          type="button"
          className="btn soft"
          disabled={syncing || (!syncUnlocked && !hasUnsavedChanges)}
          onClick={() => void handleSyncNowClick()}
        >
          <RefreshIcon size={14} className={syncing ? 'spin' : undefined} />
          <span>{syncing ? '加密同步中…' : '立即同步'}</span>
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={syncing || rotating || !syncUnlocked || hasUnsavedChanges}
          onClick={() => setShowRotation((v) => !v)}
          title={hasUnsavedChanges ? '请先保存当前配置再轮换口令' : undefined}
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

      {targetError && (
        <div className="securityCallout" role="alert">
          <strong>无法保存：</strong>
          {targetError}
        </div>
      )}

      {showRotation && (
        <PassphraseRotationPanel
          rotationNext={rotationNext}
          rotationConfirm={rotationConfirm}
          rotating={rotating}
          syncing={syncing}
          onChangeNext={setRotationNext}
          onChangeConfirm={setRotationConfirm}
          onCancel={() => {
            setShowRotation(false)
            setRotationNext('')
            setRotationConfirm('')
          }}
          onConfirm={() => void handleRotatePassphrase()}
        />
      )}

      <SyncRepoAdvancedSection
        lastSyncedAt={settings.lastSyncedAt}
        syncUnlocked={syncUnlocked}
        syncVisualState={syncVisualState}
        syncForm={syncForm}
        onChangeField={(patch) => {
          setTargetError(null)
          markSyncDirty(true)
          setSyncForm((prev) => ({ ...prev, ...patch }))
        }}
      />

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
