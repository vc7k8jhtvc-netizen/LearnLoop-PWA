import { useEffect, useRef, useState } from 'preact/hooks'
import {
  AI_PROVIDER_PRESETS,
  AI_REASONING_EFFORT_OPTIONS,
  changeAiProvider,
  clearAiConfig,
  createEmptyAiConfig,
  getAiProviderPreset,
  isAiConfigReady,
  loadAiConfig,
  saveAiConfig,
  validateAiConfig,
  type AiConfig,
  type AiReasoningEffort,
} from '../../lib/aiConfig'
import { testAiConnection } from '../../lib/aiClient'
import { MAX_OPENCODE_CONFIG_CHARS, parseOpenCodeConfig } from '../../lib/openCodeConfig'
import { ActionDialog } from '../ActionDialog'
import { AlertTriangleIcon, ChevronDownIcon, EyeIcon, EyeOffIcon, SparklesIcon } from '../Icons'
import '../../styles/settings-ai.css'

interface Props {
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for bring-your-own-key AI channels. API keys live only in
 * IndexedDB (`ai-config-v1`) and are excluded from localStorage, backups, and cloud sync.
 */
export function AiAssistantSettingsCard({ onNotify }: Props) {
  const [form, setForm] = useState<AiConfig>(() => createEmptyAiConfig())
  const [savedConfig, setSavedConfig] = useState<AiConfig>(() => createEmptyAiConfig())
  const [showApiKey, setShowApiKey] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearTrigger, setClearTrigger] = useState<HTMLButtonElement | null>(null)
  const [openCodePanelOpen, setOpenCodePanelOpen] = useState(false)
  const [openCodeConfigText, setOpenCodeConfigText] = useState('')
  const [importingOpenCodeFile, setImportingOpenCodeFile] = useState(false)
  const mountedRef = useRef(true)
  const testAbortRef = useRef<AbortController | null>(null)
  const openCodeFileRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void loadAiConfig().then((cfg) => {
      if (cancelled || !mountedRef.current) return
      setForm(cfg)
      setSavedConfig(cfg)
      setLoaded(true)
    })
    return () => {
      cancelled = true
      mountedRef.current = false
      testAbortRef.current?.abort()
      testAbortRef.current = null
    }
  }, [])

  const preset = getAiProviderPreset(form.provider)
  const reasoningEffortHint =
    AI_REASONING_EFFORT_OPTIONS.find((option) => option.id === form.reasoningEffort)?.hint ?? ''
  const configured = isAiConfigReady(savedConfig)
  const hasSavedKey = savedConfig.apiKey.trim().length > 0
  const otherFieldsDirty =
    form.provider !== savedConfig.provider ||
    form.baseUrl.trim() !== savedConfig.baseUrl.trim() ||
    form.model.trim() !== savedConfig.model.trim() ||
    form.apiKey !== savedConfig.apiKey ||
    form.reasoningEffort !== savedConfig.reasoningEffort ||
    form.temperature !== savedConfig.temperature
  const isDirty = otherFieldsDirty || Boolean(form.showCitations) !== Boolean(savedConfig.showCitations)

  function updateForm(patch: Partial<AiConfig>) {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function handleProviderChange(nextId: string) {
    setForm((prev) => changeAiProvider(prev, nextId))
  }

  function applyOpenCodeConfig(rawText: string) {
    const parsed = parseOpenCodeConfig(rawText, form)
    if (!parsed.ok) {
      onNotify(parsed.error, 'error')
      return
    }
    setForm(parsed.config)
    setShowApiKey(false)
    setOpenCodeConfigText('')
    const label = getAiProviderPreset(parsed.config.provider).label
    const keyNote = parsed.needsApiKey
      ? parsed.envKey
        ? `配置引用了环境变量 ${parsed.envKey}，浏览器无法读取本机环境变量，请在 API Key 输入框手动粘贴。`
        : '配置未包含可用 API Key，请在导入后手动填写。'
      : '已读取配置中的 API Key。'
    onNotify(
      `已解析 OpenCode 配置：${label} · ${parsed.config.model}。${keyNote} 确认后点击「保存 AI 配置」。`,
      parsed.needsApiKey ? 'info' : 'success',
    )
  }

  async function handleOpenCodeFile(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_OPENCODE_CONFIG_CHARS * 4) {
      onNotify('OpenCode 配置文件过大（上限 64 KiB 配置内容），请精简后再导入。', 'error')
      return
    }
    setImportingOpenCodeFile(true)
    try {
      const text = await file.text()
      if (!mountedRef.current) return
      applyOpenCodeConfig(text)
    } catch {
      if (mountedRef.current) onNotify('读取 OpenCode 配置文件失败，请检查文件权限后重试。', 'error')
    } finally {
      if (mountedRef.current) setImportingOpenCodeFile(false)
    }
  }

  async function handleToggleShowCitations(checked: boolean) {
    updateForm({ showCitations: checked })
    if (configured && !otherFieldsDirty) {
      try {
        const saved = await saveAiConfig({ ...savedConfig, showCitations: checked })
        if (!mountedRef.current) return
        setForm(saved)
        setSavedConfig(saved)
        onNotify('已更新参考来源展示偏好', 'info')
      } catch (err) {
        if (!mountedRef.current) return
        setForm((prev) => ({ ...prev, showCitations: savedConfig.showCitations }))
        onNotify(err instanceof Error ? err.message : '保存参考来源偏好失败', 'error')
      }
    }
  }

  async function handleSave() {
    if (saving || testing) return
    const validation = validateAiConfig(form)
    if (!validation.ok) {
      onNotify(validation.error, 'error')
      return
    }
    setSaving(true)
    try {
      const saved = await saveAiConfig(validation.config)
      if (!mountedRef.current) return
      setForm(saved)
      setSavedConfig(saved)
      onNotify('AI 助手配置已保存到本机 IndexedDB（API Key 不会进入备份或云同步）', 'success')
    } catch (err) {
      if (!mountedRef.current) return
      onNotify(err instanceof Error ? err.message : 'AI 助手配置保存失败', 'error')
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  async function handleTest() {
    if (testing || saving) return
    const validation = validateAiConfig(form)
    if (!validation.ok) {
      onNotify(validation.error, 'error')
      return
    }
    testAbortRef.current?.abort()
    const abortController = new AbortController()
    testAbortRef.current = abortController
    setTesting(true)
    try {
      const result = await testAiConnection(validation.config, { signal: abortController.signal })
      if (!mountedRef.current) return
      onNotify(
        isDirty
          ? `连接成功：${result.model} 已响应（别忘了点击「保存 AI 配置」生效）`
          : `连接成功：${result.model} 已响应`,
        'success',
      )
    } catch (err) {
      if (!mountedRef.current || abortController.signal.aborted) return
      onNotify(err instanceof Error ? err.message : 'AI 连接测试失败', 'error')
    } finally {
      if (testAbortRef.current === abortController) testAbortRef.current = null
      if (mountedRef.current) setTesting(false)
    }
  }

  async function confirmClear() {
    setClearing(true)
    try {
      await clearAiConfig()
      if (!mountedRef.current) return
      const empty = createEmptyAiConfig()
      setForm(empty)
      setSavedConfig(empty)
      setOpenCodeConfigText('')
      setClearTrigger(null)
      onNotify('已清除本机 AI 助手配置与 API Key', 'success')
    } catch (err) {
      if (!mountedRef.current) return
      onNotify(err instanceof Error ? err.message : '清除 AI 配置失败', 'error')
    } finally {
      if (mountedRef.current) setClearing(false)
    }
  }

  return (
    <section id="settings-ai" className="sectionCard" tabIndex={-1} aria-labelledby="ai-assistant-title">
      <div className="sectionHeadRow">
        <div className="sectionTitleWithIcon">
          <SparklesIcon size={18} />
          <h2 id="ai-assistant-title" className="sectionTitle">
            AI 助手（直连模型）
          </h2>
        </div>
        <span className={`statusPill${configured ? ' connected' : ''}`}>{configured ? '已配置' : '未配置'}</span>
      </div>
      <p className="sectionSub">
        默认使用 DeepSeek，可配置思考深度与模型温度，并在刷题结算页直接进行单题讲解、错因归纳与主观题自动批改；DeepSeek
        会在需要时自主联网核实，参考来源默认不展示（可在下方开启）。API Key 仅保存在本机 IndexedDB 的{' '}
        <code>ai-config-v1</code>，不写入 <code>localStorage</code>、本地备份或云同步。
      </p>

      <div className="fieldGroup">
        <label htmlFor="ai-provider">模型渠道</label>
        <select
          id="ai-provider"
          className="textInput"
          value={form.provider}
          disabled={!loaded || saving || testing}
          onChange={(e) => handleProviderChange((e.target as HTMLSelectElement).value)}
        >
          {AI_PROVIDER_PRESETS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="aiFieldHint">{preset.hint}</span>
      </div>

      <div className="fieldGroup">
        <label htmlFor="ai-base-url">接口地址（Base URL）</label>
        <input
          id="ai-base-url"
          type="url"
          className="textInput"
          value={form.baseUrl}
          placeholder={preset.baseUrl}
          autoComplete="off"
          spellcheck={false}
          disabled={!loaded || saving || testing}
          onInput={(e) => updateForm({ baseUrl: (e.target as HTMLInputElement).value })}
        />
        <span className="aiFieldHint">
          仅支持 HTTPS，且域名必须属于当前所选渠道（与站点 CSP 白名单一致），仅可调整官方域名下的版本路径（如{' '}
          <code>/v1</code>；DeepSeek 官方当前为根域名），无需包含 <code>/chat/completions</code>
          ；切换渠道会自动恢复对应官方地址并清空 API Key。
        </span>
      </div>

      <div className="fieldGrid2">
        <div className="fieldGroup">
          <label htmlFor="ai-model">模型名称</label>
          <input
            id="ai-model"
            type="text"
            className="textInput"
            value={form.model}
            placeholder={preset.defaultModel}
            autoComplete="off"
            spellcheck={false}
            disabled={!loaded || saving || testing}
            onInput={(e) => updateForm({ model: (e.target as HTMLInputElement).value })}
          />
        </div>
        <div className="fieldGroup">
          <label htmlFor="ai-api-key">API Key</label>
          <div className="secretInputWrap">
            {showApiKey ? (
              <input
                id="ai-api-key"
                type="text"
                className="textInput"
                value={form.apiKey}
                placeholder="sk-..."
                autoComplete="new-password"
                spellcheck={false}
                disabled={!loaded || saving || testing}
                onInput={(e) => updateForm({ apiKey: (e.target as HTMLInputElement).value })}
              />
            ) : (
              <input
                id="ai-api-key"
                type="password"
                className="textInput"
                value={form.apiKey}
                placeholder="sk-..."
                autoComplete="new-password"
                spellcheck={false}
                disabled={!loaded || saving || testing}
                onInput={(e) => updateForm({ apiKey: (e.target as HTMLInputElement).value })}
              />
            )}
            <button
              type="button"
              className="secretToggleBtn"
              aria-pressed={showApiKey}
              aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
              onClick={() => setShowApiKey((v) => !v)}
            >
              {showApiKey ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
        </div>
      </div>

      <div className="openCodeImportPanel">
        <button
          type="button"
          className="openCodeImportSummary"
          aria-expanded={openCodePanelOpen}
          aria-controls="openCodeImportBody"
          onClick={() => setOpenCodePanelOpen((v) => !v)}
        >
          <span>从 OpenCode 配置导入</span>
          <ChevronDownIcon size={15} className={`openCodeImportChevron${openCodePanelOpen ? ' open' : ''}`} />
        </button>
        {openCodePanelOpen && (
          <div id="openCodeImportBody" className="openCodeImportBody">
            <p className="aiFieldHint">
              解析 <code>opencode.json</code> / <code>opencode.jsonc</code> 中当前选中的渠道、模型、Base URL 与 API
              Key（兼容旧版 <code>provider</code> 与新版 <code>providers</code>
              ）。文件与文本只在本机浏览器内解析，不会上传；环境变量占位符仍需手动补填 Key。
            </p>
            <div className="fieldGroup">
              <label htmlFor="opencode-config-text">OpenCode 配置内容</label>
              <textarea
                id="opencode-config-text"
                className="textInput openCodeConfigInput"
                rows={5}
                maxLength={MAX_OPENCODE_CONFIG_CHARS}
                placeholder={'{\n  "model": "opencode-go/deepseek-v4.1-flash",\n  ...\n}'}
                spellcheck={false}
                disabled={!loaded || saving || testing || importingOpenCodeFile}
                value={openCodeConfigText}
                onInput={(e) => setOpenCodeConfigText((e.target as HTMLTextAreaElement).value)}
              />
            </div>
            <div className="openCodeImportActions">
              <button
                type="button"
                className="btn soft"
                disabled={!loaded || saving || testing || importingOpenCodeFile}
                onClick={() => openCodeFileRef.current?.click()}
              >
                {importingOpenCodeFile ? '读取中…' : '选择配置文件'}
              </button>
              <input
                ref={openCodeFileRef}
                id="opencode-config-file"
                className="srOnly"
                type="file"
                accept=".json,.jsonc,application/json,text/plain"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  const input = e.currentTarget as HTMLInputElement
                  const file = input.files?.[0]
                  input.value = ''
                  void handleOpenCodeFile(file)
                }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={!loaded || saving || testing || importingOpenCodeFile || !openCodeConfigText.trim()}
                onClick={() => applyOpenCodeConfig(openCodeConfigText)}
              >
                解析并填入
              </button>
            </div>
          </div>
        )}
      </div>

      {form.provider === 'deepseek' && (
        <div className="fieldGrid2">
          <div className="fieldGroup">
            <label htmlFor="ai-reasoning-effort">思考深度</label>
            <select
              id="ai-reasoning-effort"
              className="textInput"
              value={form.reasoningEffort}
              disabled={!loaded || saving || testing}
              onChange={(e) =>
                updateForm({ reasoningEffort: (e.target as HTMLSelectElement).value as AiReasoningEffort })
              }
            >
              {AI_REASONING_EFFORT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="aiFieldHint">{reasoningEffortHint}</span>
          </div>
          <div className="fieldGroup">
            <label htmlFor="ai-temperature" className="aiTemperatureLabel">
              <span>模型温度</span>
              <span className="aiTemperatureValue">{form.temperature.toFixed(1)}</span>
            </label>
            <input
              id="ai-temperature"
              className="aiTemperatureRange"
              type="range"
              min={0}
              max={2}
              step={0.1}
              value={form.temperature}
              disabled={!loaded || saving || testing}
              aria-valuetext={`${form.temperature.toFixed(1)}（0 最稳定，2 最随机）`}
              onInput={(e) => updateForm({ temperature: Number((e.target as HTMLInputElement).value) })}
            />
            <span className="aiFieldHint">
              {form.reasoningEffort === 'none'
                ? '0 最稳定、2 最随机；关闭思考后普通请求会使用该温度，但 DeepSeek 在联网搜索请求中会忽略温度。'
                : 'DeepSeek 思考模式或启用联网搜索工具时会忽略温度；仅在关闭思考的普通请求中生效。'}
            </span>
          </div>
        </div>
      )}

      {form.provider === 'deepseek' && (
        <div className="prefGroup">
          <div className="prefLabel">联网搜索来源</div>
          <div className="prefToggleStack">
            <label className="checkboxRow" htmlFor="ai-show-citations">
              <input
                id="ai-show-citations"
                type="checkbox"
                checked={form.showCitations}
                disabled={!loaded || saving || testing}
                onChange={(e) => void handleToggleShowCitations((e.target as HTMLInputElement).checked)}
              />
              <span className="checkboxText">
                <strong>在回复下方显示参考来源</strong>
                <small>
                  默认关闭：联网检索仍由模型按需执行，但回复下方不列出引用链接，复制回复时也不附来源；开启后仅列出服务端返回且通过
                  http(s) 校验的链接。已保存有效配置时自动保存生效。
                </small>
              </span>
            </label>
          </div>
        </div>
      )}

      {form.provider === 'deepseek' && (
        <div className="securityCallout aiPrivacyCallout aiWebSearchCallout">
          <strong>DeepSeek 按需联网搜索已启用</strong>
          <p>
            AI 讲解与追问会把服务端搜索工具 <code>deepseek_web_search</code>{' '}
            交给模型，由模型根据题目自主判断是否需要联网检索，不会强制每次都搜索。遇到需要核实现行规范或最新信息的问题时，模型可自行搜索并读取公开网页；搜索由
            DeepSeek 服务端执行，不经过 LearnLoop
            服务器。参考来源默认不在回复下方展示；打开上方「在回复下方显示参考来源」开关并保存后，才会列出服务端返回的可点击参考来源。联网检索到的网页内容会增加模型
            token 消耗。
          </p>
        </div>
      )}

      <div className="securityCallout aiPrivacyCallout">
        <strong>发送范围与隐私提示</strong>
        <p>
          调用 AI 时，当前题目（题干、选项/评分要点、参考答案与解析）、你的作答、笔记与错因标注会通过 HTTPS
          直接发送到你选择的模型渠道，不经过 LearnLoop 服务器。请确认该渠道的隐私政策；AI
          生成内容可能存在错误，请以现行规范与教材为准。使用 DeepSeek
          且模型触发联网搜索时，模型生成的检索词和必要上下文会由 DeepSeek 服务端用于检索公开网页，网页内容与来源由
          DeepSeek 处理；LearnLoop 仅在开启来源展示时列出服务端返回的引用链接，不会自行抓取或加载来源网页。
        </p>
      </div>

      <div className="settingsActions">
        <button
          type="button"
          className="btn primary"
          disabled={!loaded || saving || testing}
          onClick={() => void handleSave()}
        >
          {saving ? '保存中…' : '保存 AI 配置'}
        </button>
        {loaded && isDirty && (
          <span className="settingsDirtyPill" role="status">
            有未保存更改
          </span>
        )}
        <button
          type="button"
          className="btn soft"
          disabled={!loaded || testing || saving}
          onClick={() => void handleTest()}
        >
          {testing ? '测试中…' : '测试 AI 连接'}
        </button>
        {hasSavedKey && (
          <button
            type="button"
            className="btn ghost"
            disabled={clearing || saving || testing}
            aria-haspopup="dialog"
            onClick={(event) => setClearTrigger(event.currentTarget)}
          >
            清除 AI 配置
          </button>
        )}
      </div>

      {clearTrigger && (
        <ActionDialog
          title="清除本机 AI 助手配置"
          description="确认从本机清除已保存的 AI 渠道、模型与 API Key 吗？清除后直连讲解、错因归纳与自动批改将不可用，需重新填写。"
          triggerEl={clearTrigger}
          onClose={() => setClearTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setClearTrigger(null)}>
              取消
            </button>
            <button type="button" className="btn danger" disabled={clearing} onClick={() => void confirmClear()}>
              {clearing ? '清除中…' : '确认清除'}
            </button>
          </div>
        </ActionDialog>
      )}

      {!configured && (
        <div className="aiSetupHint" role="status">
          <AlertTriangleIcon size={14} />
          <span>保存有效的 API Key 与模型后，刷题页的「AI 讲解」与「AI 自动批改」即可使用。</span>
        </div>
      )}
    </section>
  )
}
