import { useRef, useState } from 'preact/hooks'
import type { LocalSettings, PracticeMode, SyncableProgress, ThemeMode } from '../types'
import { DEFAULT_PROMPT_TEMPLATE } from '../lib/prompt'
import { testGitHubConnection } from '../lib/githubSync'
import { sanitizeImportedProgress } from '../lib/merge'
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
  progress: SyncableProgress
  syncing: boolean
  onSaveSettings: (next: LocalSettings) => void
  onSyncNow: () => void
  onUpdatePromptTemplate: (text: string) => void
  onImportProgress: (imported: SyncableProgress) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function formatBeijingTime(ms?: number): string {
  if (!ms) return '尚未同步'
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

export function SettingsView({
  settings,
  progress,
  syncing,
  onSaveSettings,
  onSyncNow,
  onUpdatePromptTemplate,
  onImportProgress,
  onNotify,
}: Props) {
  const [draft, setDraft] = useState<LocalSettings>(settings)
  const [showAdvancedRepo, setShowAdvancedRepo] = useState(false)
  const [showTokenGuide, setShowTokenGuide] = useState(false)
  const [testing, setTesting] = useState(false)
  const [promptDraft, setPromptDraft] = useState(
    progress.promptTemplate?.text ?? DEFAULT_PROMPT_TEMPLATE,
  )
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const currentTheme: ThemeMode = settings.theme === 'dark' ? 'dark' : 'light'

  function handleSelectTheme(theme: ThemeMode) {
    const next = { ...settings, ...draft, theme }
    setDraft(next)
    onSaveSettings(next)
  }

  function handleSelectDefaultMode(mode: PracticeMode) {
    const next = { ...settings, ...draft, defaultMode: mode }
    setDraft(next)
    onSaveSettings(next)
    onNotify(mode === 'study' ? '默认已切换为「逐题即看」模式' : '默认已切换为「模考交卷」模式', 'info')
  }

  function handleSaveSyncSettings() {
    onSaveSettings({
      ...settings,
      ...draft,
      githubOwner: draft.githubOwner.trim(),
      githubRepo: draft.githubRepo.trim(),
      githubBranch: draft.githubBranch.trim() || 'sync',
      githubPath: draft.githubPath.trim() || 'progress.json',
      githubToken: draft.githubToken.trim(),
    })
    onNotify('云同步配置已保存到本机', 'success')
  }

  async function handleTestConnection() {
    const candidate: LocalSettings = {
      ...settings,
      ...draft,
      githubOwner: draft.githubOwner.trim(),
      githubRepo: draft.githubRepo.trim(),
      githubBranch: draft.githubBranch.trim() || 'sync',
      githubPath: draft.githubPath.trim() || 'progress.json',
      githubToken: draft.githubToken.trim(),
    }
    onSaveSettings(candidate)
    setTesting(true)
    try {
      const msg = await testGitHubConnection(candidate)
      onNotify(msg, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '连接测试失败', 'error')
    } finally {
      setTesting(false)
    }
  }

  function handleExportBackup() {
    const payload = JSON.stringify(progress, null, 2) + '\n'
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const now = new Date(Date.now() + 8 * 3600 * 1000)
    const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}-${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}`
    a.href = url
    a.download = `learnloop-progress-${stamp}.json`
    a.click()
    URL.revokeObjectURL(url)
    onNotify('已导出本地进度备份（不含 Token）', 'success')
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    try {
      const raw = await file.text()
      const parsed = sanitizeImportedProgress(JSON.parse(raw))
      onImportProgress(parsed)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入失败：无效的 JSON 文件', 'error')
    } finally {
      input.value = ''
    }
  }

  const settledCount = Object.keys(progress.settledRuns).length
  const activeCount = Object.keys(progress.activeRuns).length
  const noteCount = Object.values(progress.questionNotes).filter((n) => n.text.trim()).length
  const syncConnected = Boolean(settings.githubToken.trim())

  return (
    <main className="pageWrap">
      <div className="pageHeader">
        <div>
          <h1 className="pageTitle">学习偏好与设置</h1>
          <p className="pageSubtitle">自定义你的阅读外观、刷题节奏与双端数据同步</p>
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
      </section>

      {/* Section 2: Cloud Sync */}
      <section className="sectionCard">
        <div className="sectionHeadRow">
          <div className="sectionTitleWithIcon">
            <CloudIcon size={18} />
            <h2 className="sectionTitle">多端云同步</h2>
          </div>
          <span className={`statusPill ${syncConnected ? 'connected' : ''}`}>
            {syncConnected ? '已开启同步' : '仅本地存储'}
          </span>
        </div>
        <p className="sectionSub">
          通过个人 GitHub 仓库的独立数据分支在手机与电脑之间安全同步进度与笔记。密钥仅存于当前设备。
        </p>

        <div className="fieldGroup">
          <label htmlFor="gh-token">同步访问密钥（GitHub Fine-grained Token）</label>
          <input
            id="gh-token"
            type="password"
            className="textInput"
            autoComplete="off"
            value={draft.githubToken}
            onInput={(e) =>
              setDraft({ ...draft, githubToken: (e.target as HTMLInputElement).value })
            }
            placeholder="粘贴 github_pat_... 后保存即可启用"
          />
        </div>

        <label className="checkboxRow">
          <input
            type="checkbox"
            checked={draft.autoSyncOnSubmit}
            onChange={(e) =>
              setDraft({ ...draft, autoSyncOnSubmit: (e.target as HTMLInputElement).checked })
            }
          />
          <span>每次交卷后自动静默同步（断网不影响本地记录）</span>
        </label>

        <div className="settingsActions">
          <button type="button" className="btn primary" onClick={handleSaveSyncSettings}>
            保存配置
          </button>
          <button
            type="button"
            className="btn soft"
            disabled={testing || !draft.githubToken.trim()}
            onClick={handleTestConnection}
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button
            type="button"
            className="btn soft"
            disabled={syncing || !settings.githubToken.trim()}
            onClick={onSyncNow}
          >
            <RefreshIcon size={14} className={syncing ? 'spin' : undefined} />
            <span>{syncing ? '同步中…' : '立即同步'}</span>
          </button>
        </div>

        <div className="syncMetaFooter">
          <span>
            最近同步：<b>{formatBeijingTime(settings.lastSyncedAt)}</b>
          </span>
          <div className="disclosureRow">
            <button
              type="button"
              className="linkToggleBtn"
              onClick={() => setShowTokenGuide((v) => !v)}
            >
              <span>如何获取密钥</span>
              <ChevronDownIcon size={14} className={showTokenGuide ? 'rotated' : undefined} />
            </button>
            <button
              type="button"
              className="linkToggleBtn"
              onClick={() => setShowAdvancedRepo((v) => !v)}
            >
              <span>自定义同步仓库</span>
              <ChevronDownIcon size={14} className={showAdvancedRepo ? 'rotated' : undefined} />
            </button>
          </div>
        </div>

        {showTokenGuide && (
          <div className="helpBox">
            <strong>3 步生成安全同步密钥：</strong>
            <br />
            1. 打开 GitHub → Settings → Developer settings → Personal access tokens →{' '}
            <code>Fine-grained tokens</code> → Generate new token。
            <br />
            2. Repository access 选择 <code>Only select repositories</code> → 仅勾选{' '}
            <code>{draft.githubRepo || 'LearnLoop-PWA'}</code>。
            <br />
            3. Permissions → Repository permissions → <code>Contents</code> 选{' '}
            <code>Read and write</code>，生成后粘贴到上方即可。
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
                  value={draft.githubOwner}
                  onInput={(e) =>
                    setDraft({ ...draft, githubOwner: (e.target as HTMLInputElement).value })
                  }
                />
              </div>
              <div className="fieldGroup">
                <label htmlFor="gh-repo">仓库名</label>
                <input
                  id="gh-repo"
                  type="text"
                  className="textInput"
                  value={draft.githubRepo}
                  onInput={(e) =>
                    setDraft({ ...draft, githubRepo: (e.target as HTMLInputElement).value })
                  }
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
                  value={draft.githubBranch}
                  onInput={(e) =>
                    setDraft({ ...draft, githubBranch: (e.target as HTMLInputElement).value })
                  }
                />
              </div>
              <div className="fieldGroup">
                <label htmlFor="gh-path">同步文件路径</label>
                <input
                  id="gh-path"
                  type="text"
                  className="textInput"
                  value={draft.githubPath}
                  onInput={(e) =>
                    setDraft({ ...draft, githubPath: (e.target as HTMLInputElement).value })
                  }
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
          点击「AI 复盘」时自动附在错题、个人笔记与关联讲义之前，支持随云同步到所有设备。
        </p>
        <div className="fieldGroup">
          <textarea
            className="noteTextarea"
            style={{ minHeight: 140 }}
            value={promptDraft}
            onInput={(e) => setPromptDraft((e.target as HTMLTextAreaElement).value)}
          />
        </div>
        <div className="settingsActions">
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              onUpdatePromptTemplate(promptDraft)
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
              onUpdatePromptTemplate(DEFAULT_PROMPT_TEMPLATE)
              onNotify('已恢复默认提示词模板', 'info')
            }}
          >
            恢复默认
          </button>
        </div>
      </section>

      {/* Section 4: Local Backup */}
      <section className="sectionCard">
        <h2 className="sectionTitle">本地数据备份</h2>
        <p className="sectionSub">所有做题记录默认保存在浏览器离线数据库中，随时可导出或无损合并。</p>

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
        </div>

        <div className="settingsActions">
          <button type="button" className="btn soft" onClick={handleExportBackup}>
            <DownloadIcon size={15} />
            <span>导出进度备份</span>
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
