import { useEffect, useRef, useState } from 'preact/hooks'
import type {
  FontScale,
  LocalSettings,
  ManifestSubject,
  PracticeMode,
  SubjectPack,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
  ThemeMode,
} from '../types'
import { getSyncVisualMeta } from '../lib/autoSync'
import {
  MIN_SYNC_PASSPHRASE_LENGTH,
  isValidSyncPassphrase,
  normalizeSyncPassphrase,
} from '../lib/crypto'
import { downloadJsonFile, downloadTextFile } from '../lib/download'
import { buildNotesMarkdownHandbook, type HandbookScope } from '../lib/exportNotes'
import { DEFAULT_PROMPT_TEMPLATE, PROMPT_PRESETS } from '../lib/prompt'
import { testGitHubConnection } from '../lib/githubSync'
import { parseImportedBackupWithReport } from '../lib/storage'
import type { SwStatus } from '../lib/swRegister'
import {
  ChevronDownIcon,
  CloudIcon,
  DownloadIcon,
  EyeIcon,
  FileTextIcon,
  MoonIcon,
  RefreshIcon,
  SparklesIcon,
  SunIcon,
  UploadIcon,
} from './Icons'

interface Props {
  settings: LocalSettings
  syncCredentials: SyncCredentials
  progress: SyncableProgress
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  syncing: boolean
  syncVisualState?: SyncVisualState
  swStatus?: SwStatus
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onUpdateSettings: (
    updater: LocalSettings | ((prev: LocalSettings) => LocalSettings),
  ) => Promise<boolean>
  onUpdateCredentials: (next: SyncCredentials) => Promise<boolean>
  onSyncNow: () => void
  onUpdatePromptTemplate: (text: string) => void
  onImportProgress: (imported: SyncableProgress) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const FONT_SCALE_OPTIONS: ReadonlyArray<{ value: FontScale; label: string; hint: string }> = [
  { value: 'normal', label: '标准', hint: '100%' },
  { value: 'large', label: '较大', hint: '112%' },
  { value: 'xlarge', label: '超大', hint: '124%' },
]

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

export function SettingsView({
  settings,
  syncCredentials,
  progress,
  subjects,
  packs,
  syncing,
  syncVisualState,
  swStatus = { state: 'idle' },
  onRetrySw,
  onApplySwUpdate,
  onUpdateSettings,
  onUpdateCredentials,
  onSyncNow,
  onUpdatePromptTemplate,
  onImportProgress,
  onNotify,
}: Props) {
  const [syncForm, setSyncForm] = useState<SyncConfigForm>(() => pickSyncForm(settings))
  const [syncDirty, setSyncDirty] = useState(false)
  const syncDirtyRef = useRef(false)
  const [credForm, setCredForm] = useState<SyncCredentials>(syncCredentials)
  const [credDirty, setCredDirty] = useState(false)
  const credDirtyRef = useRef(false)

  const [showAdvancedRepo, setShowAdvancedRepo] = useState(false)
  const [showTokenGuide, setShowTokenGuide] = useState(false)
  const [testing, setTesting] = useState(false)
  const [promptDraft, setPromptDraft] = useState(
    progress.promptTemplate?.text ?? DEFAULT_PROMPT_TEMPLATE,
  )
  const promptDirtyRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  function markSyncDirty(dirty: boolean) {
    syncDirtyRef.current = dirty
    setSyncDirty(dirty)
  }

  function markCredDirty(dirty: boolean) {
    credDirtyRef.current = dirty
    setCredDirty(dirty)
  }

  function markPromptDirty(dirty: boolean) {
    promptDirtyRef.current = dirty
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

  useEffect(() => {
    if (!promptDirtyRef.current) {
      setPromptDraft(progress.promptTemplate?.text ?? DEFAULT_PROMPT_TEMPLATE)
    }
  }, [progress.promptTemplate?.text])

  const currentTheme: ThemeMode = settings.theme === 'dark' ? 'dark' : 'light'
  const syncUnlocked =
    syncCredentials.githubToken.trim().length > 0 &&
    isValidSyncPassphrase(syncCredentials.syncPassphrase)
  const draftPassphraseValid = isValidSyncPassphrase(credForm.syncPassphrase)

  function handleSelectTheme(theme: ThemeMode) {
    void onUpdateSettings((prev) => ({ ...prev, theme }))
  }

  async function handleSelectDefaultMode(mode: PracticeMode) {
    const ok = await onUpdateSettings((prev) => ({ ...prev, defaultMode: mode }))
    if (ok) {
      onNotify(
        mode === 'study' ? '默认已切换为「逐题即看」模式' : '默认已切换为「模考交卷」模式',
        'info',
      )
    }
  }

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
      onNotify(
        `同步加密口令去除首尾空白后至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符`,
        'error',
      )
      return
    }

    const cleanCreds: SyncCredentials = {
      githubToken: credForm.githubToken.trim(),
      syncPassphrase: normalizeSyncPassphrase(credForm.syncPassphrase),
    }

    const [settingsOk, credsOk] = await Promise.all([
      onUpdateSettings((prev) => ({ ...prev, ...patch })),
      onUpdateCredentials(cleanCreds),
    ])

    if (settingsOk) {
      setSyncForm(patch)
      markSyncDirty(false)
    }
    if (credsOk) {
      setCredForm(cleanCreds)
      markCredDirty(false)
    }

    if (!settingsOk || !credsOk) {
      return
    }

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

  async function handleClearSavedCredentials() {
    if (!window.confirm('确认从本机清除已保存的 GitHub Token 与同步加密口令吗？清除后需重新填写才能同步。')) {
      return
    }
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
      syncPassphrase: normalizeSyncPassphrase(credForm.syncPassphrase),
    }

    setTesting(true)
    try {
      const msg = await testGitHubConnection(candidateSettings, candidateCreds)
      onNotify(`${msg}（如需生效请点击「保存配置」）`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '连接测试失败', 'error')
    } finally {
      setTesting(false)
    }
  }

  function getBeijingStamp(): string {
    const now = new Date(Date.now() + 8 * 3600 * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`
  }

  function handleExportBackup() {
    const payload = JSON.stringify(progress, null, 2) + '\n'
    downloadJsonFile(`learnloop-progress-${getBeijingStamp()}.json`, payload)
    onNotify('已导出本地进度备份（不含 Token 与加密口令）', 'success')
  }

  function handleExportHandbook(scope: HandbookScope) {
    const result = buildNotesMarkdownHandbook({
      subjects,
      packs,
      progress,
      scope,
    })
    if (result.questionCount === 0) {
      onNotify('当前暂无可导出的笔记或错题', 'info')
      return
    }
    const prefix = scope === 'notes' ? 'learnloop-notes' : 'learnloop-handbook'
    downloadTextFile(
      `${prefix}-${getBeijingStamp()}.md`,
      result.markdown,
      'text/markdown;charset=utf-8',
    )
    onNotify(`已导出 Markdown 手册（共 ${result.questionCount} 题）`, 'success')
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    try {
      const raw = await file.text()
      const report = parseImportedBackupWithReport(JSON.parse(raw))
      onImportProgress(report.progress)
      const droppedTotal =
        report.droppedActiveRuns +
        report.droppedSettledRuns +
        report.droppedNotes +
        report.droppedDeletedIds +
        report.droppedStarred
      if (droppedTotal > 0) {
        onNotify(
          `已合并导入有效记录，另有 ${droppedTotal} 条格式异常条目被自动隔离跳过`,
          'info',
        )
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入失败：无效的 JSON 文件', 'error')
    } finally {
      input.value = ''
    }
  }

  const settledCount = Object.keys(progress.settledRuns).length
  const activeCount = Object.keys(progress.activeRuns).length
  const noteCount = Object.values(progress.questionNotes).filter((n) => n.text.trim()).length
  const starredCount = Object.values(progress.starredQuestions ?? {}).filter((s) => s.starred).length

  return (
    <main className="pageWrap">
      <div className="pageHeader">
        <div>
          <h1 className="pageTitle">学习偏好与设置</h1>
          <p className="pageSubtitle">自定义你的阅读外观、刷题节奏与客户端加密云同步</p>
        </div>
      </div>

      {/* Section 1: Appearance & Study Preferences */}
      <section className="sectionCard">
        <h2 className="sectionTitle">外观主题与刷题偏好</h2>
        <p className="sectionSub">按阅读环境随时切换，刷题过程中也能在右上角一键切换。</p>

        <div className="prefGroup">
          <div className="prefLabel">界面外观</div>
          <div className="themeCardGrid">
            <button
              type="button"
              className={`themeChoiceCard${currentTheme === 'light' ? ' active' : ''}`}
              aria-pressed={currentTheme === 'light'}
              onClick={() => handleSelectTheme('light')}
            >
              <span className="themeSwatch light" aria-hidden="true">
                <i />
                <b />
              </span>
              <div className="themeChoiceText">
                <strong>
                  <SunIcon size={14} /> 清爽日间
                </strong>
                <span>柔白学院画布，久读不累眼</span>
              </div>
            </button>

            <button
              type="button"
              className={`themeChoiceCard${currentTheme === 'dark' ? ' active' : ''}`}
              aria-pressed={currentTheme === 'dark'}
              onClick={() => handleSelectTheme('dark')}
            >
              <span className="themeSwatch dark" aria-hidden="true">
                <i />
                <b />
              </span>
              <div className="themeChoiceText">
                <strong>
                  <MoonIcon size={14} /> 护眼暗夜
                </strong>
                <span>柔和深海靛灰，夜间刷题不刺眼</span>
              </div>
            </button>
          </div>
        </div>

        <div className="prefGroup">
          <div className="prefLabel">默认刷题模式</div>
          <div className="themeCardGrid">
            <button
              type="button"
              className={`themeChoiceCard${settings.defaultMode === 'exam' ? ' active' : ''}`}
              aria-pressed={settings.defaultMode === 'exam'}
              onClick={() => handleSelectDefaultMode('exam')}
            >
              <span className="prefIconBubble">
                <FileTextIcon size={18} />
              </span>
              <div className="themeChoiceText">
                <strong>模考交卷</strong>
                <span>整组作答完后统一判分出成绩</span>
              </div>
            </button>

            <button
              type="button"
              className={`themeChoiceCard${settings.defaultMode === 'study' ? ' active' : ''}`}
              aria-pressed={settings.defaultMode === 'study'}
              onClick={() => handleSelectDefaultMode('study')}
            >
              <span className="prefIconBubble teal">
                <EyeIcon size={18} />
              </span>
              <div className="themeChoiceText">
                <strong>逐题即看</strong>
                <span>每选完一题立刻核对答案和解析</span>
              </div>
            </button>
          </div>
        </div>

        <div className="prefGroup">
          <div className="prefLabel">出题与反馈微调</div>
          <div className="prefToggleStack">
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={Boolean(settings.shuffleQuestions)}
                onChange={(e) => {
                  const checked = (e.target as HTMLInputElement).checked
                  void onUpdateSettings((prev) => ({ ...prev, shuffleQuestions: checked }))
                }}
              />
              <span>乱序出题：每次开练随机打乱题目顺序，避免记住原卷题号</span>
            </label>
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={Boolean(settings.shuffleOptions)}
                onChange={(e) => {
                  const checked = (e.target as HTMLInputElement).checked
                  void onUpdateSettings((prev) => ({ ...prev, shuffleOptions: checked }))
                }}
              />
              <span>选项洗牌：每题确定性打乱选项顺序（揭晓答案后自动标注原卷字母）</span>
            </label>
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={Boolean(settings.autoAdvanceOnCorrect)}
                onChange={(e) => {
                  const checked = (e.target as HTMLInputElement).checked
                  void onUpdateSettings((prev) => ({ ...prev, autoAdvanceOnCorrect: checked }))
                }}
              />
              <span>逐题即看：答对后自动停留 0.9 秒跳转下一题（随时可点「留在本题」取消）</span>
            </label>
          </div>
        </div>

        <div className="prefGroup">
          <div className="prefLabel">阅读字号</div>
          <div className="fontScaleGroup" role="group" aria-label="阅读字号">
            {FONT_SCALE_OPTIONS.map((opt) => {
              const active = (settings.fontScale ?? 'normal') === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`fontScaleCard${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    void onUpdateSettings((prev) => ({ ...prev, fontScale: opt.value }))
                  }}
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.hint}</span>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {/* Section 2: End-to-End Encrypted Cloud Sync */}
      <section className="sectionCard">
        <div className="sectionHeadRow">
          <div className="sectionTitleWithIcon">
            <CloudIcon size={18} />
            <h2 className="sectionTitle">客户端加密云同步</h2>
          </div>
          <span className={`statusPill ${syncUnlocked ? 'connected' : ''}`}>
            {syncUnlocked ? '已开启加密同步' : '仅本地存储'}
          </span>
        </div>
        <p className="sectionSub">
          所有学习记录、笔记与复盘模板在离开浏览器前均强制使用{' '}
          <strong>PBKDF2-SHA256 + AES-256-GCM</strong> 加密。Token 与口令仅存本机{' '}
          <code>IndexedDB</code>（一次填写长期免重输），绝不写入 <code>localStorage</code>，也不会随备份导出。
        </p>

        <div className="securityCallout">
          <strong>安全提示：</strong>若你此前曾向公开仓库同步过未加密的{' '}
          <code>sync/progress.json</code>，即使后续以密文覆写，Git 历史提交仍可查看旧数据；建议删除并重建{' '}
          <code>sync</code> 孤儿分支（或改用私有仓库）并轮换 GitHub PAT。另因同账号 GitHub Pages 共享域名，请确保 PAT 仅授予本同步仓库最小权限。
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
          <span>
            开启全自动静默加密同步（答题草稿、笔记、交卷、启动与切回前台自动同步，断网不影响本地记录）
          </span>
        </label>

        <div className="settingsActions">
          <button type="button" className="btn primary" onClick={handleSaveSyncSettings}>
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
          <button
            type="button"
            className="btn soft"
            disabled={syncing || !syncUnlocked}
            onClick={handleSyncNowClick}
          >
            <RefreshIcon size={14} className={syncing ? 'spin' : undefined} />
            <span>{syncing ? '加密同步中…' : '立即同步'}</span>
          </button>
          {(credForm.githubToken || credForm.syncPassphrase || syncUnlocked) && (
            <button
              type="button"
              className="btn ghost"
              onClick={handleClearSavedCredentials}
            >
              清除本机密钥
            </button>
          )}
        </div>

        <div className="syncMetaFooter">
          <span>
            最近同步：<b>{formatBeijingTime(settings.lastSyncedAt)}</b>
            {syncUnlocked && syncVisualState
              ? getSyncVisualMeta(syncVisualState).footerHint
              : ''}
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
            2. GitHub → Settings → Developer settings → Personal access tokens →{' '}
            <code>Fine-grained tokens</code> → Repository access 选择 <code>Only select repositories</code> →
            仅勾选 <code>{syncForm.githubRepo || 'LearnLoop-PWA'}</code>。
            <br />
            3. Permissions → Repository permissions → <code>Contents</code> 设为{' '}
            <code>Read and write</code>（建议设置较短有效期）。
            <br />
            4. 粘贴 PAT 并设置至少 {MIN_SYNC_PASSPHRASE_LENGTH} 位的加密口令（双端保持一致，自动忽略首尾空白），点击「保存配置」即可长期使用。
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
      </section>

      {/* Section 3: AI Review Prompt Template */}
      <section className="sectionCard">
        <div className="sectionTitleWithIcon">
          <SparklesIcon size={18} />
          <h2 className="sectionTitle">AI 复盘提示词模板</h2>
        </div>
        <p className="sectionSub">
          点击「AI 复盘」时自动附在错题、个人笔记与关联讲义之前，加密同步时也会随进度一并同步。
        </p>
        <div className="presetPills" role="group" aria-label="AI 复盘模板预设">
          {PROMPT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`pillTab${promptDraft.trim() === preset.text.trim() ? ' active' : ''}`}
              title={preset.description}
              onClick={() => {
                setPromptDraft(preset.text)
                markPromptDirty(false)
                onUpdatePromptTemplate(preset.text)
                onNotify(`已切换为「${preset.label}」复盘模板`, 'success')
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="fieldGroup">
          <textarea
            aria-label="AI 复盘提示词模板"
            className="noteTextarea promptTextarea"
            value={promptDraft}
            onInput={(e) => {
              const value = (e.target as HTMLTextAreaElement).value
              markPromptDirty(true)
              setPromptDraft(value)
            }}
          />
        </div>
        <div className="settingsActions">
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              onUpdatePromptTemplate(promptDraft)
              markPromptDirty(false)
              onNotify('AI 复盘提示词模板已保存', 'success')
            }}
          >
            保存模板
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setPromptDraft(DEFAULT_PROMPT_TEMPLATE)
              markPromptDirty(false)
              onUpdatePromptTemplate(DEFAULT_PROMPT_TEMPLATE)
              onNotify('已恢复默认提示词模板', 'info')
            }}
          >
            恢复默认
          </button>
        </div>
      </section>

      {/* Section 4: Local Backup & Offline Cache */}
      <section className="sectionCard">
        <div className="sectionHeadRow">
          <h2 className="sectionTitle">本地数据备份与离线缓存</h2>
          {swStatus.state === 'registered' && (
            <span className="statusPill connected">离线缓存已就绪</span>
          )}
          {swStatus.state === 'update_available' && (
            <span className="statusPill connected">发现新版本</span>
          )}
          {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
            <span className="statusPill">离线缓存不可用</span>
          )}
        </div>
        <p className="sectionSub">所有做题记录默认保存在浏览器离线数据库中，随时可导出或无损合并。</p>

        {swStatus.state === 'update_available' && (
          <div className="securityCallout updateCallout" role="status">
            <strong>发现新版本离线缓存：</strong>
            后台已准备好最新应用与题库缓存，点击下方按钮即可平滑切换至新版本。
            {onApplySwUpdate && (
              <div className="settingsActions" style={{ marginTop: 10 }}>
                <button type="button" className="btn sm primary" onClick={onApplySwUpdate}>
                  <RefreshIcon size={14} />
                  <span>立即更新并刷新</span>
                </button>
              </div>
            )}
          </div>
        )}

        {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
          <div className="securityCallout" role="status">
            <strong>离线缓存不可用：</strong>
            {swStatus.reason}。你仍可正常在线刷题和同步记录，但断网后无法离线加载题库。
            {swStatus.state === 'failed' && onRetrySw && (
              <div className="settingsActions" style={{ marginTop: 10 }}>
                <button type="button" className="btn sm soft" onClick={onRetrySw}>
                  <RefreshIcon size={14} />
                  <span>重新检测离线缓存</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div className="dataStatsRow">
          <div className="dataStatChip">
            <strong>{settledCount}</strong>
            <span>已结算轮次</span>
          </div>
          <div className="dataStatChip">
            <strong>{activeCount}</strong>
            <span>进行中草稿</span>
          </div>
          <div className="dataStatChip">
            <strong>{noteCount}</strong>
            <span>题目笔记</span>
          </div>
          <div className="dataStatChip">
            <strong>{starredCount}</strong>
            <span>收藏题目</span>
          </div>
        </div>

        <div className="settingsActions">
          <button type="button" className="btn soft" onClick={handleExportBackup}>
            <DownloadIcon size={15} />
            <span>导出进度备份</span>
          </button>
          <button
            type="button"
            className="btn soft"
            onClick={() => handleExportHandbook('wrong_and_notes')}
          >
            <FileTextIcon size={15} />
            <span>导出复习手册 (.md)</span>
          </button>
          <button
            type="button"
            className="btn soft"
            onClick={() => handleExportHandbook('notes')}
          >
            <FileTextIcon size={15} />
            <span>仅导出笔记 (.md)</span>
          </button>
          <button
            type="button"
            className="btn soft"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon size={15} />
            <span>导入并合并</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
        </div>
      </section>
    </main>
  )
}
