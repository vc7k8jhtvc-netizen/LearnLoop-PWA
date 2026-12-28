import { useEffect, useRef, useState } from 'preact/hooks'
import {
  AI_DEFAULT_MODEL,
  AI_REASONING_EFFORT_OPTIONS,
  clearAiConfig,
  createEmptyAiConfig,
  isAiConfigReady,
  loadAiConfig,
  saveAiConfig,
  validateAiConfig,
  type AiConfig,
  type AiReasoningEffort,
} from '../../lib/aiConfig'
import { testAiConnection } from '../../lib/aiClient'
import { installUnsavedClickGuard } from '../../lib/unsavedFormGuard'
import { ActionDialog } from '../ActionDialog'
import { AlertTriangleIcon, EyeIcon, EyeOffIcon, SparklesIcon } from '../Icons'

interface Props {
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const AI_CONFIG_DRAFT_STORAGE_KEY = 'learnloop:ai-config-draft-v1'

interface AiConfigDraft {
  model: string
  reasoningEffort: AiReasoningEffort
  temperature: number
  showCitations: boolean
}

function getAiDraftStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return (window as unknown as { sessionStorage?: Storage }).sessionStorage ?? null
  } catch {
    return null
  }
}

function extractAiConfigDraft(config: AiConfig): AiConfigDraft {
  return {
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    temperature: config.temperature,
    showCitations: Boolean(config.showCitations),
  }
}

function readAiConfigDraft(): Partial<AiConfigDraft> | null {
  const storage = getAiDraftStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(AI_CONFIG_DRAFT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    const draft: Partial<AiConfigDraft> = {}
    if (typeof record.model === 'string') draft.model = record.model.slice(0, 120)
    if (
      typeof record.reasoningEffort === 'string' &&
      AI_REASONING_EFFORT_OPTIONS.some((option) => option.id === record.reasoningEffort)
    ) {
      draft.reasoningEffort = record.reasoningEffort as AiReasoningEffort
    }
    if (typeof record.temperature === 'number' && Number.isFinite(record.temperature)) {
      draft.temperature = Math.round(Math.min(2, Math.max(0, record.temperature)) * 10) / 10
    }
    if (typeof record.showCitations === 'boolean') draft.showCitations = record.showCitations
    return Object.keys(draft).length > 0 ? draft : null
  } catch {
    return null
  }
}

function writeAiConfigDraft(config: AiConfig): void {
  const storage = getAiDraftStorage()
  if (!storage) return
  try {
    // Only non-sensitive preferences are drafted; API Key never enters sessionStorage.
    storage.setItem(AI_CONFIG_DRAFT_STORAGE_KEY, JSON.stringify(extractAiConfigDraft(config)))
  } catch {
    // Ignore quota/private-mode storage failures; the form still works in memory.
  }
}

function clearAiConfigDraft(): void {
  const storage = getAiDraftStorage()
  if (!storage) return
  try {
    storage.removeItem(AI_CONFIG_DRAFT_STORAGE_KEY)
  } catch {
    // Ignore storage failures.
  }
}

function applyAiConfigDraft(config: AiConfig, draft: Partial<AiConfigDraft> | null): AiConfig {
  if (!draft) return config
  return {
    ...config,
    ...(draft.model !== undefined ? { model: draft.model } : {}),
    ...(draft.reasoningEffort !== undefined ? { reasoningEffort: draft.reasoningEffort } : {}),
    ...(draft.temperature !== undefined ? { temperature: draft.temperature } : {}),
    ...(draft.showCitations !== undefined ? { showCitations: draft.showCitations } : {}),
  }
}

/**
 * Settings section for the built-in DeepSeek AI assistant. The API key lives only in
 * IndexedDB (`ai-config-v1`) and is excluded from localStorage, backups, and cloud sync.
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
  const mountedRef = useRef(true)
  const testAbortRef = useRef<AbortController | null>(null)
  const sectionRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void loadAiConfig().then((cfg) => {
      if (cancelled || !mountedRef.current) return
      setForm(applyAiConfigDraft(cfg, readAiConfigDraft()))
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

  const reasoningEffortHint =
    AI_REASONING_EFFORT_OPTIONS.find((option) => option.id === form.reasoningEffort)?.hint ?? ''
  const configured = isAiConfigReady(savedConfig)
  const hasSavedKey = savedConfig.apiKey.trim().length > 0
  const otherFieldsDirty =
    form.model.trim() !== savedConfig.model.trim() ||
    form.apiKey !== savedConfig.apiKey ||
    form.reasoningEffort !== savedConfig.reasoningEffort ||
    form.temperature !== savedConfig.temperature
  const isDirty = otherFieldsDirty || Boolean(form.showCitations) !== Boolean(savedConfig.showCitations)

  useEffect(() => {
    if (!loaded) return
    const nonSensitiveDirty =
      form.model !== savedConfig.model ||
      form.reasoningEffort !== savedConfig.reasoningEffort ||
      form.temperature !== savedConfig.temperature ||
      Boolean(form.showCitations) !== Boolean(savedConfig.showCitations)
    if (!nonSensitiveDirty) {
      clearAiConfigDraft()
      return
    }
    writeAiConfigDraft(form)
  }, [loaded, form, savedConfig])

  useEffect(() => {
    if (!loaded || !isDirty) return
    const handleBeforeUnload = (event: Event) => {
      event.preventDefault()
      ;(event as BeforeUnloadEvent).returnValue = ''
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
  }, [loaded, isDirty])

  function updateForm(patch: Partial<AiConfig>) {
    setForm((prev) => ({ ...prev, ...patch }))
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
      clearAiConfigDraft()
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
      clearAiConfigDraft()
      const empty = createEmptyAiConfig()
      setForm(empty)
      setSavedConfig(empty)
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
    <section
      id="settings-ai"
      ref={sectionRef}
      className="sectionCard"
      tabIndex={-1}
      aria-labelledby="ai-assistant-title"
    >
      <div className="sectionHeadRow">
        <div className="sectionTitleWithIcon">
          <SparklesIcon size={18} />
          <h2 id="ai-assistant-title" className="sectionTitle">
            AI 助手（DeepSeek）
          </h2>
        </div>
        <span className={`statusPill${configured ? ' connected' : ''}`}>{configured ? '已配置' : '未配置'}</span>
      </div>
      <p className="sectionSub">
        使用 DeepSeek
        原生模型与内置按需联网搜索，可配置思考深度与模型温度；在刷题结果页即可使用单题讲解、错因归纳与主观题自动批改，参考来源默认展示（可在下方关闭）。
        API Key 仅保存在本机 IndexedDB 的 <code>ai-config-v1</code>，不写入 <code>localStorage</code>
        、本地备份或云同步。
      </p>

      <div className="fieldGrid2">
        <div className="fieldGroup">
          <label htmlFor="ai-model">模型名称</label>
          <input
            id="ai-model"
            type="text"
            className="textInput"
            value={form.model}
            placeholder={AI_DEFAULT_MODEL}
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
          <span className="aiFieldHint">
            {
              'API Key 需在 DeepSeek 开放平台自行申请；调用费用由你的 DeepSeek 账户按 DeepSeek 官方价格结算，LearnLoop 不代收、不转售。'
            }
          </span>
        </div>
      </div>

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
                {
                  '默认开启：回复下方会列出服务端返回且通过 http(s) 校验的引用链接，复制回复时一并附上来源；关闭后联网检索仍按需执行，但回复下方不展示来源，复制回复时也不附带来源。已保存有效配置且其他字段未改动时，切换会自动保存生效。'
                }
              </small>
            </span>
          </label>
        </div>
      </div>

      <div className="securityCallout aiPrivacyCallout aiWebSearchCallout">
        <strong>DeepSeek 按需联网搜索已启用</strong>
        <p>
          {'AI 讲解与追问会把服务端搜索工具 '}
          <code>deepseek_web_search</code>
          {
            ' 交给模型，由模型根据题目自主判断是否需要联网检索，不会强制每次都搜索。遇到需要核实现行规范或最新信息的问题时，模型可自行搜索并读取公开网页；搜索由 DeepSeek 服务端执行，不经过 LearnLoop 服务器。参考来源默认会在回复下方列出（仅展示服务端返回且通过 http(s) 校验的可点击链接，可在上方「在回复下方显示参考来源」关闭）。联网检索到的网页内容会增加模型 token 消耗。'
          }
        </p>
      </div>

      <div className="securityCallout aiPrivacyCallout">
        <strong>发送范围与隐私提示</strong>
        <p>
          {
            '调用 AI 时，当前题目（题干、选项/评分要点、参考答案与解析）、你的作答、首次笔记、复盘补记、错因标注、历史作答统计（累计作答/正误次数）、存疑标记与评分状态、题目关联原图及图片替代文本、题源/争议提示、关联讲义考点与页码、选项洗牌映射（显示序号与原卷字母对照），以及关联的共享案例背景全文（最多 5000 字），会通过 HTTPS 直连发送到 DeepSeek，不经过 LearnLoop 服务器；批量批改时，会对本次范围内的多道主观题分别发送上述内容。DeepSeek 触发联网搜索时，模型生成的检索词和必要上下文会由 DeepSeek 服务端用于检索公开网页，网页内容与来源由 DeepSeek 处理；LearnLoop 仅在开启来源展示时列出服务端返回的引用链接，不会自行抓取或加载来源网页。AI 生成内容可能存在错误，请以现行规范与教材为准；仅非敏感配置草稿会暂存于当前标签页 sessionStorage（API Key 不写入 sessionStorage、localStorage 或云同步）。'
          }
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
          description="确认从本机清除已保存的 DeepSeek 模型与 API Key 吗？清除后直连讲解、错因归纳与自动批改将不可用，需重新填写。"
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
          <span>{'保存有效的 API Key 与模型名称后，刷题页的「AI 讲解」「错因归纳」与「AI 自动批改」即可使用。'}</span>
        </div>
      )}
    </section>
  )
}
