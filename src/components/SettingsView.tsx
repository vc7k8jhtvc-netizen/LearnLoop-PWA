import { useRef, useState } from 'preact/hooks'
import type { LocalSettings, SyncableProgress } from '../types'
import { DEFAULT_PROMPT_TEMPLATE } from '../lib/prompt'
import { testGitHubConnection } from '../lib/githubSync'
import { sanitizeImportedProgress } from '../lib/merge'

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
  const [testing, setTesting] = useState(false)
  const [promptDraft, setPromptDraft] = useState(
    progress.promptTemplate?.text ?? DEFAULT_PROMPT_TEMPLATE,
  )
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  function handleSaveSyncSettings() {
    onSaveSettings({
      ...draft,
      githubOwner: draft.githubOwner.trim(),
      githubRepo: draft.githubRepo.trim(),
      githubBranch: draft.githubBranch.trim() || 'sync',
      githubPath: draft.githubPath.trim() || 'progress.json',
      githubToken: draft.githubToken.trim(),
    })
    onNotify('同步配置已保存到本机', 'success')
  }

  async function handleTestConnection() {
    const candidate: LocalSettings = {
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

  return (
    <main className="pageWrap">
      <h1 className="srOnly">设置与同步</h1>

      {/* Section 1: GitHub Token Sync */}
      <section className="sectionCard">
        <h2 className="sectionTitle">GitHub Token 双向同步</h2>
        <p className="sectionSub">
          进度默认读写 <code>{draft.githubOwner}/{draft.githubRepo}</code> 的独立{' '}
          <code>{draft.githubBranch}</code> 分支，不触发页面重建。Token 仅保存在当前设备本地，绝不上传或导出。
        </p>

        <div className="fieldGroup">
          <label htmlFor="gh-token">GitHub Fine-grained Personal Access Token</label>
          <input
            id="gh-token"
            type="password"
            className="textInput"
            autoComplete="off"
            value={draft.githubToken}
            onInput={(e) =>
              setDraft({ ...draft, githubToken: (e.target as HTMLInputElement).value })
            }
            placeholder="github_pat_..."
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
          <span>交卷后自动静默同步（断网时自动跳过，本地记录不受影响）</span>
        </label>

        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn sm subtle"
            onClick={() => setShowAdvancedRepo((v) => !v)}
          >
            {showAdvancedRepo ? '收起仓库与分支配置 ▴' : '自定义同步仓库 / 分支 ▾'}
          </button>
        </div>

        {showAdvancedRepo && (
          <>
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
          </>
        )}

        <div className="settingsActions">
          <button type="button" className="btn primary" onClick={handleSaveSyncSettings}>
            保存配置
          </button>
          <button
            type="button"
            className="btn"
            disabled={testing || !draft.githubToken.trim()}
            onClick={handleTestConnection}
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={syncing || !settings.githubToken.trim()}
            onClick={onSyncNow}
          >
            {syncing ? '同步中…' : '立即同步'}
          </button>
        </div>

        <p className="sectionSub" style={{ marginTop: 12 }}>
          最近同步（北京时间）：<b>{formatBeijingTime(settings.lastSyncedAt)}</b>
        </p>

        <div className="helpBox">
          <strong>3 步生成安全 Token：</strong>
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
      </section>

      {/* Section 2: Customizable AI Review Prompt Template */}
      <section className="sectionCard">
        <h2 className="sectionTitle">一键复制 AI 复盘提示词模板</h2>
        <p className="sectionSub">
          点击「复制复盘」时会自动把这段指令附在题目、你的理由笔记和讲义考点最前面；支持随同步到另一台设备。
        </p>
        <div className="fieldGroup">
          <textarea
            className="noteTextarea"
            style={{ minHeight: 150 }}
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
              onNotify('复盘提示词模板已保存', 'success')
            }}
          >
            保存模板
          </button>
          <button
            type="button"
            className="btn subtle"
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

      {/* Section 3: Local Backup & Data Info */}
      <section className="sectionCard">
        <h2 className="sectionTitle">本地备份与数据概览</h2>
        <p className="sectionSub">
          当前本地存有 <b>{settledCount}</b> 轮已结算记录、<b>{activeCount}</b> 轮进行中草稿、
          <b>{noteCount}</b> 条题目笔记。导入时采用按时间智能合并，不会粗暴覆盖已有记录。
        </p>
        <div className="settingsActions">
          <button type="button" className="btn" onClick={handleExportBackup}>
            导出进度 JSON
          </button>
          <button
            type="button"
            className="btn subtle"
            onClick={() => fileInputRef.current?.click()}
          >
            导入并合并 JSON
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
