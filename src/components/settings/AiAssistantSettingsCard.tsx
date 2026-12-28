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
import { isOpenCodeRelayAvailable } from '../../lib/openCodeEndpoint'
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
  const [showSearchApiKey, setShowSearchApiKey] = useState(false)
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
  const openCodeRelayReady = isOpenCodeRelayAvailable()
  const hasSavedKey = savedConfig.apiKey.trim().length > 0 || savedConfig.searchApiKey.trim().length > 0
  const otherFieldsDirty =
    form.provider !== savedConfig.provider ||
    form.baseUrl.trim() !== savedConfig.baseUrl.trim() ||
    form.model.trim() !== savedConfig.model.trim() ||
    form.apiKey !== savedConfig.apiKey ||
    form.reasoningEffort !== savedConfig.reasoningEffort ||
    form.temperature !== savedConfig.temperature ||
    form.webSearchEnabled !== savedConfig.webSearchEnabled ||
    form.searchApiKey !== savedConfig.searchApiKey
  const isDirty = otherFieldsDirty || Boolean(form.showCitations) !== Boolean(savedConfig.showCitations)
  const searchReady = Boolean(form.searchApiKey.trim() || (form.provider === 'deepseek' && form.apiKey.trim()))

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

  async function handleToggleWebSearch(checked: boolean) {
    updateForm({ webSearchEnabled: checked })
    if (configured && !otherFieldsDirty) {
      try {
        const saved = await saveAiConfig({ ...savedConfig, webSearchEnabled: checked })
        if (!mountedRef.current) return
        setForm(saved)
        setSavedConfig(saved)
        onNotify(checked ? '已开启联网搜索能力' : '已关闭联网搜索能力', 'info')
      } catch (err) {
        if (!mountedRef.current) return
        setForm((prev) => ({ ...prev, webSearchEnabled: savedConfig.webSearchEnabled }))
        onNotify(err instanceof Error ? err.message : '保存联网搜索开关失败', 'error')
      }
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
        默认使用
        DeepSeek，可配置思考深度与模型温度，并在刷题结算页直接进行单题讲解、错因归纳与主观题自动批改。联网搜索已拆分为独立开关，
        任意模型都可以按需请求 DeepSeek Search 检索；模型与搜索 Key 仅保存在本机 IndexedDB 的 <code>ai-config-v1</code>
        ，不写入 <code>localStorage</code>、本地备份或云同步。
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
          ；切换渠道会自动恢复对应官方地址并清空 API Key。OpenCode 检测到已配置的同源中转时，请求会自动改发到中转。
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

      {form.provider === 'opencode' && (
        <div
          className="securityCallout aiPrivacyCallout"
          role={openCodeRelayReady ? 'status' : 'alert'}
          aria-live="polite"
        >
          <strong>{openCodeRelayReady ? 'OpenCode 同源中转已启用' : 'OpenCode 官方接口不允许浏览器直连'}</strong>
          <p>
            {openCodeRelayReady
              ? '调用会自动经已配置的同源中转转发到 OpenCode Go / Console。API Key 只随本次请求传输，不会写入中转；请确认该中转地址由你控制。'
              : 'OpenCode Go / Console 对浏览器的 CORS 预检返回 404 且不带跨域响应头，因此输入有效 API Key 也会被浏览器拦截。请按 README 部署随项目提供的同源中转 Worker，或切换到 DeepSeek 等可直连渠道。'}
          </p>
        </div>
      )}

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
                ? '0 最稳定、2 最随机；关闭思考后的普通请求会使用该温度。'
                : 'DeepSeek 思考模式会忽略温度；仅在关闭思考的普通请求中生效。'}
            </span>
          </div>
        </div>
      )}

      <div className="prefGroup">
        <div className="prefLabel">联网搜索（适用于所有模型）</div>
        <div className="prefToggleStack">
          <label className="checkboxRow" htmlFor="ai-web-search-enabled">
            <input
              id="ai-web-search-enabled"
              type="checkbox"
              checked={form.webSearchEnabled}
              disabled={!loaded || saving || testing}
              onChange={(e) => void handleToggleWebSearch((e.target as HTMLInputElement).checked)}
            />
            <span className="checkboxText">
              <strong>启用联网搜索能力</strong>
              <small>
                开启后，只有模型判断题目确实需要核实现行规范、最新信息或权威来源时，才会请求 DeepSeek Search
                检索公开网页；不需要时不会消耗搜索额度。 任何支持普通 Chat Completions
                的模型都能使用，不要求模型自带工具调用能力。
              </small>
            </span>
          </label>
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
                默认关闭；开启后仅列出搜索服务返回且通过 http(s)
                校验的链接，复制回复时也会附来源。已保存有效模型配置时自动保存生效。
              </small>
            </span>
          </label>
        </div>
      </div>

      <div className="fieldGroup">
        <label htmlFor="ai-search-api-key">DeepSeek 搜索 API Key</label>
        <div className="secretInputWrap">
          {showSearchApiKey ? (
            <input
              id="ai-search-api-key"
              type="text"
              className="textInput"
              value={form.searchApiKey}
              placeholder="sk-..."
              autoComplete="new-password"
              spellcheck={false}
              disabled={!loaded || saving || testing}
              onInput={(e) => updateForm({ searchApiKey: (e.target as HTMLInputElement).value })}
            />
          ) : (
            <input
              id="ai-search-api-key"
              type="password"
              className="textInput"
              value={form.searchApiKey}
              placeholder="sk-..."
              autoComplete="new-password"
              spellcheck={false}
              disabled={!loaded || saving || testing}
              onInput={(e) => updateForm({ searchApiKey: (e.target as HTMLInputElement).value })}
            />
          )}
          <button
            type="button"
            className="secretToggleBtn"
            aria-pressed={showSearchApiKey}
            aria-label={showSearchApiKey ? '隐藏搜索 API Key' : '显示搜索 API Key'}
            onClick={() => setShowSearchApiKey((v) => !v)}
          >
            {showSearchApiKey ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
          </button>
        </div>
        <span className="aiFieldHint">
          {form.provider === 'deepseek'
            ? '留空时复用上方的 DeepSeek 模型 Key；也可以填写专用搜索 Key。'
            : '独立搜索链路，不使用当前模型渠道的 Key；使用 OpenCode、OpenAI、通义等模型时必须填写，或切换到 DeepSeek 模型复用同一 Key。'}
          {form.webSearchEnabled && !searchReady ? ' 当前尚未配置可用搜索 Key，模型请求检索时会提示补充。' : ''}
        </span>
      </div>

      <div className="securityCallout aiPrivacyCallout aiWebSearchCallout">
        <strong>独立联网搜索链路</strong>
        <p>
          搜索通过 DeepSeek Search API（<code>/v1/tools/search</code>
          ）单独执行，不依赖当前模型的工具调用能力。开启后，模型先判断是否需要核实；
          需要时客户端发起搜索并把公开网页摘要交回同一模型继续回答，不需要时直接回答且不产生搜索请求。搜索结果仅驻留当前请求内存，不写入备份或云同步；
          DeepSeek Search API 按成功搜索请求计费。
        </p>
      </div>
      <div className="securityCallout aiPrivacyCallout">
        <strong>发送范围与隐私提示</strong>
        <p>
          调用 AI 时，当前题目（题干、选项/评分要点、参考答案与解析）、你的作答、笔记与错因标注会通过 HTTPS
          发送到你选择的模型渠道，不经过 LearnLoop 服务器。开启联网搜索且模型请求检索时，模型生成的检索词会发送到
          DeepSeek Search API，返回的网页摘要会随原问题发送给当前模型渠道；请确认两者的隐私政策。AI
          生成内容可能存在错误，请以现行规范与教材为准。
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
