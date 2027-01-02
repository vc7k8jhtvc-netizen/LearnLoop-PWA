import { useEffect, useRef, useState } from 'preact/hooks'
import {
  AI_CONFIG_KEY,
  AI_DEFAULT_MODEL,
  AI_REASONING_EFFORT_OPTIONS,
  clearAiConfig,
  createEmptyAiConfig,
  isAiConfigReady,
  loadAiConfigSnapshot,
  saveAiConfigGuarded,
  updateAiShowCitationsPreference,
  validateAiConfig,
  type AiConfig,
  type AiReasoningEffort,
} from '../../lib/aiConfig'
import { testAiConnection } from '../../lib/aiClient'
import { subscribeStorageUpdates } from '../../lib/storageBroadcast'
import { installUnsavedClickGuard } from '../../lib/unsavedFormGuard'
import { ActionDialog } from '../ActionDialog'
import { EyeIcon, EyeOffIcon, SparklesIcon } from '../Icons'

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

function isAiFormDirty(form: AiConfig, saved: AiConfig): boolean {
  return (
    form.model.trim() !== saved.model.trim() ||
    form.apiKey !== saved.apiKey ||
    form.reasoningEffort !== saved.reasoningEffort ||
    form.temperature !== saved.temperature ||
    Boolean(form.showCitations) !== Boolean(saved.showCitations)
  )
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
  const [externalKeyNotice, setExternalKeyNotice] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const testAbortRef = useRef<AbortController | null>(null)
  const sectionRef = useRef<HTMLElement | null>(null)
  const saveButtonRef = useRef<HTMLButtonElement | null>(null)
  const formRef = useRef(form)
  formRef.current = form
  const savedConfigRef = useRef(savedConfig)
  savedConfigRef.current = savedConfig
  const savedRevisionRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void loadAiConfigSnapshot().then((snapshot) => {
      if (cancelled || !mountedRef.current) return
      savedRevisionRef.current = snapshot.revision
      setForm(applyAiConfigDraft(snapshot.config, readAiConfigDraft()))
      setSavedConfig(snapshot.config)
      setLoaded(true)
    })
    return () => {
      cancelled = true
      mountedRef.current = false
      testAbortRef.current?.abort()
      testAbortRef.current = null
    }
  }, [])

  // Refresh from storage when another tab saves or clears the AI config so a
  // stale form never writes back a removed or rotated key.
  useEffect(() => {
    if (!loaded) return
    let cancelled = false
    const unsubscribe = subscribeStorageUpdates([AI_CONFIG_KEY], () => {
      void loadAiConfigSnapshot().then((snapshot) => {
        if (cancelled || !mountedRef.current) return
        const previousSaved = savedConfigRef.current
        const latest = snapshot.config
        const keyChanged = latest.apiKey !== previousSaved.apiKey
        const dirty = isAiFormDirty(formRef.current, previousSaved)
        savedConfigRef.current = latest
        savedRevisionRef.current = snapshot.revision
        setSavedConfig(latest)
        if (!dirty) {
          setForm(latest)
          setExternalKeyNotice(null)
          clearAiConfigDraft()
          return
        }
        if (keyChanged) {
          // Another tab cleared or rotated the key: drop the stale local key and require reconfirmation.
          setForm((prev) => ({ ...prev, apiKey: '' }))
          setExternalKeyNotice(
            latest.apiKey
              ? '其他标签页已更换 API Key，已清空本页旧输入；请重新确认 API Key 后再保存。'
              : '其他标签页已清除 AI 配置，已清空本页旧 API Key；请重新确认后再保存。',
          )
          onNotify('其他标签页的 AI 配置已变更，本页旧 API Key 已清空，请重新确认后保存。', 'error')
        }
      })
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [loaded, onNotify])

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
    if (otherFieldsDirty) return
    let snapshot
    try {
      snapshot = await loadAiConfigSnapshot()
    } catch {
      return
    }
    if (!mountedRef.current) return
    const latest = snapshot.config
    const previousSaved = savedConfigRef.current
    const externalKeyChanged = latest.apiKey !== previousSaved.apiKey
    const currentForm = formRef.current
    const formMatchesLatestNonSensitive =
      currentForm.model.trim() === latest.model.trim() &&
      currentForm.reasoningEffort === latest.reasoningEffort &&
      currentForm.temperature === latest.temperature
    savedConfigRef.current = latest
    savedRevisionRef.current = snapshot.revision
    setSavedConfig(latest)
    if (externalKeyChanged) {
      // Sync the latest non-sensitive fields and key instead of leaving the stale key behind.
      setForm({ ...latest, showCitations: checked })
      setExternalKeyNotice(
        latest.apiKey
          ? '其他标签页已更换 API Key，已同步最新配置；请重新确认后再保存其他更改。'
          : '其他标签页已清除 AI 配置，仅保留本页参考来源偏好。',
      )
    } else if (!formMatchesLatestNonSensitive) {
      setForm({ ...latest, showCitations: checked })
      setExternalKeyNotice('其他标签页已更新 AI 配置，已同步最新非敏感设置。')
    }
    if (!isAiConfigReady(latest)) {
      if (!externalKeyChanged) setForm({ ...latest, showCitations: checked })
      return
    }
    try {
      const saved = await updateAiShowCitationsPreference(checked)
      if (!mountedRef.current) return
      if (!saved) {
        // Config was cleared between the read and the atomic write.
        const refreshedSnapshot = await loadAiConfigSnapshot()
        if (!mountedRef.current) return
        savedConfigRef.current = refreshedSnapshot.config
        savedRevisionRef.current = refreshedSnapshot.revision
        setSavedConfig(refreshedSnapshot.config)
        setForm({ ...refreshedSnapshot.config, showCitations: checked })
        if (!isAiConfigReady(refreshedSnapshot.config)) {
          setExternalKeyNotice('其他标签页已清除 AI 配置，仅保留本页参考来源偏好。')
        }
        return
      }
      const afterSnapshot = await loadAiConfigSnapshot()
      if (!mountedRef.current) return
      savedConfigRef.current = saved
      savedRevisionRef.current = afterSnapshot.revision
      setSavedConfig(saved)
      setForm(saved)
      setExternalKeyNotice(null)
      onNotify('已更新参考来源展示偏好', 'info')
    } catch (err) {
      if (!mountedRef.current) return
      const refreshedSnapshot = await loadAiConfigSnapshot()
      if (!mountedRef.current) return
      savedConfigRef.current = refreshedSnapshot.config
      savedRevisionRef.current = refreshedSnapshot.revision
      setSavedConfig(refreshedSnapshot.config)
      setForm((prev) => ({ ...prev, showCitations: refreshedSnapshot.config.showCitations }))
      onNotify(err instanceof Error ? err.message : '保存参考来源偏好失败', 'error')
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
      let lastConflict = false
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await saveAiConfigGuarded(validation.config, {
          revision: savedRevisionRef.current,
          apiKey: savedConfigRef.current.apiKey,
        })
        if (!mountedRef.current) return
        if (result.ok) {
          savedConfigRef.current = result.config
          savedRevisionRef.current = result.revision
          clearAiConfigDraft()
          setExternalKeyNotice(null)
          setForm(result.config)
          setSavedConfig(result.config)
          onNotify('AI 助手配置已保存到本机 IndexedDB（API Key 不会进入备份或云同步）', 'success')
          return
        }
        const previousSaved = savedConfigRef.current
        const latest = result.snapshot.config
        const keyChanged = latest.apiKey !== previousSaved.apiKey
        savedConfigRef.current = latest
        savedRevisionRef.current = result.snapshot.revision
        setSavedConfig(latest)
        lastConflict = true
        if (keyChanged) {
          // Another tab cleared or rotated the key while this form was dirty: never resurrect it.
          setForm((prev) => ({ ...prev, apiKey: '' }))
          setExternalKeyNotice(
            latest.apiKey
              ? '其他标签页已更换 API Key，已阻止保存旧 Key；请重新确认 API Key 后再保存。'
              : '其他标签页已清除 AI 配置，已阻止恢复旧 Key；请重新确认后再保存。',
          )
          onNotify(
            latest.apiKey
              ? '检测到其他标签页已更换 API Key，已阻止保存旧 Key；请重新输入并确认后再保存。'
              : '检测到其他标签页已清除 AI 配置，已阻止恢复旧 Key；请重新确认后再保存。',
            'error',
          )
          return
        }
        // Only non-sensitive fields changed elsewhere; retry against the refreshed baseline.
      }
      if (lastConflict) {
        onNotify('AI 配置在保存过程中被其他标签页更新，请重新确认后再保存。', 'error')
      }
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
      savedRevisionRef.current = 0
      setExternalKeyNotice(null)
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
        DeepSeek 直连，用于单题讲解、错因归纳与主观题批改；API Key 仅存本机，不进入备份与云同步。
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
          <span className="settingsHint">{reasoningEffortHint}</span>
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
          <span className="settingsHint">
            {form.reasoningEffort === 'none' ? '0 最稳定 · 2 最随机' : '思考模式与联网搜索下不生效'}
          </span>
        </div>
      </div>

      <div className="prefGroup">
        <label className="checkboxRow" htmlFor="ai-show-citations">
          <input
            id="ai-show-citations"
            type="checkbox"
            checked={form.showCitations}
            disabled={!loaded || saving || testing || !configured}
            onChange={(e) => void handleToggleShowCitations((e.target as HTMLInputElement).checked)}
          />
          <span className="checkboxText">
            <strong>在回复下方显示参考来源</strong>
            <small>
              {configured
                ? '默认开启；关闭后仍会按需联网搜索，只是不展示来源。'
                : '配置并保存 API Key 后可修改此偏好。'}
            </small>
          </span>
        </label>
      </div>

      {externalKeyNotice && (
        <p className="settingsHint" role="alert">
          {externalKeyNotice}
        </p>
      )}

      <div className="settingsActions">
        <button
          ref={saveButtonRef}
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

      <details className="settingsDetails">
        <summary>联网搜索、费用与隐私说明</summary>
        <ul>
          <li>
            联网搜索：向模型提供 <code>deepseek_web_search</code> 工具，由模型根据题目自主判断是否需要联网检索；搜索由
            DeepSeek 服务端执行，会增加 token 消耗。
          </li>
          <li>
            {
              '发送范围：当前题目与解析、作答、笔记、错因、历史作答统计、存疑与评分状态、题目原图及图片替代文本、题源/争议提示、关联讲义考点与页码、选项洗牌映射，以及关联的共享案例背景全文（最多 5000 字），经 HTTPS 直连 DeepSeek，不经过 LearnLoop 服务器。'
            }
          </li>
          <li>
            费用：API Key 需在 DeepSeek 开放平台自行申请；费用由你的 DeepSeek 账户按官方价格结算，LearnLoop
            不代收、不转售。
          </li>
          <li>
            隐私：API Key 仅存本机 IndexedDB（<code>ai-config-v1</code>
            ），不进入备份与云同步；非敏感草稿仅暂存当前标签页；AI 内容可能有误，请以现行规范与教材为准。
          </li>
        </ul>
      </details>

      {clearTrigger && (
        <ActionDialog
          title="清除本机 AI 助手配置"
          description="确认从本机清除已保存的 DeepSeek 模型与 API Key 吗？清除后直连讲解、错因归纳与自动批改将不可用，需重新填写。"
          triggerEl={clearTrigger}
          fallbackRestoreRef={saveButtonRef}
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
    </section>
  )
}
