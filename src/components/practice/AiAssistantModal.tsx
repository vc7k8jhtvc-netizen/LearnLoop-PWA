import { useEffect, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { copyTextToClipboard } from '../../lib/clipboard'
import { AiRequestError, getAiAssistantMaxTokens, requestAiChat, type AiRequestErrorCode } from '../../lib/aiClient'
import { getAiProviderPreset, isAiConfigReady, loadAiConfig } from '../../lib/aiConfig'
import { AI_TUTOR_SYSTEM_PROMPT } from '../../lib/aiPrompts'
import { MarkdownContent } from '../MarkdownContent'
import { AlertTriangleIcon, SparklesIcon, XIcon } from '../Icons'
import '../../styles/practice-case.css'

export type AiAssistantMode = 'explain' | 'mistake'

interface ModeError {
  message: string
  code?: AiRequestErrorCode
}

interface Props {
  open: boolean
  initialMode: AiAssistantMode
  questionLabel: string
  triggerEl: HTMLElement | null
  buildPrompt: (mode: AiAssistantMode) => Promise<string>
  onClose: () => void
  onOpenSettings?: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Direct-to-provider AI assistant dialog for single-question explanation and
 * mistake diagnosis. Uses the user's locally stored OpenAI-compatible config;
 * AI responses stay transient in component state and are never written to storage.
 */
export function AiAssistantModal({
  open,
  initialMode,
  questionLabel,
  triggerEl,
  buildPrompt,
  onClose,
  onOpenSettings,
  onNotify,
}: Props) {
  const [mode, setMode] = useState<AiAssistantMode>(initialMode)
  const [results, setResults] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [errors, setErrors] = useState<Partial<Record<AiAssistantMode, ModeError>>>({})
  const [loadingMode, setLoadingMode] = useState<AiAssistantMode | null>(null)
  const [modelLabel, setModelLabel] = useState('')
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl,
    onEscape: onClose,
  })

  useEffect(() => {
    if (!open) return
    seqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setMode(initialMode)
    setResults({})
    setErrors({})
    setLoadingMode(null)
    setModelLabel('')
    return () => {
      seqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [open, initialMode])

  async function runRequest(targetMode: AiAssistantMode) {
    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoadingMode(targetMode)
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    try {
      const config = await loadAiConfig()
      if (seq !== seqRef.current) return
      if (!isAiConfigReady(config)) {
        setErrors((prev) => ({
          ...prev,
          [targetMode]: {
            message: '尚未配置 AI 助手。请先在「设置 → AI 助手」选择渠道、填写模型名称与 API Key。',
            code: 'not_configured',
          },
        }))
        return
      }
      setModelLabel(`${getAiProviderPreset(config.provider).label} · ${config.model}`)
      const prompt = await buildPrompt(targetMode)
      if (seq !== seqRef.current || controller.signal.aborted) return
      const res = await requestAiChat(
        config,
        [
          { role: 'system', content: AI_TUTOR_SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
        {
          maxTokens: getAiAssistantMaxTokens(config.provider, config.reasoningEffort),
          ...(config.provider === 'deepseek' ? {} : { temperature: 0.3 }),
          signal: controller.signal,
        },
      )
      if (seq !== seqRef.current) return
      setResults((prev) => ({ ...prev, [targetMode]: res.text }))
    } catch (err) {
      if (seq !== seqRef.current) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      setErrors((prev) => ({
        ...prev,
        [targetMode]: {
          message: err instanceof Error ? err.message : 'AI 请求失败，请稍后重试',
          ...(err instanceof AiRequestError ? { code: err.code } : {}),
        },
      }))
    } finally {
      if (seq === seqRef.current) setLoadingMode(null)
    }
  }

  const runRequestRef = useRef(runRequest)
  runRequestRef.current = runRequest

  useEffect(() => {
    if (!open) return
    if (results[mode] !== undefined || errors[mode] || loadingMode === mode) return
    void runRequestRef.current(mode)
  }, [open, mode, results, errors, loadingMode])

  const result = results[mode]
  const error = errors[mode]
  const loading = loadingMode === mode

  async function handleCopyResult() {
    if (!result) return
    const ok = await copyTextToClipboard(result)
    onNotify(ok ? '已复制 AI 回复' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error')
  }

  if (!open) return null

  return (
    <div
      className="summaryBackdrop aiImportBackdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        className="summarySheet aiAssistantSheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-assistant-title"
        aria-describedby="ai-assistant-desc"
      >
        <div className="summaryContent">
          <header className="summaryHead">
            <div className="summaryHeadTop">
              <div>
                <span className="summaryEyebrow">AI 直连 · {modelLabel || 'BYOK'}</span>
                <h2 id="ai-assistant-title">AI 讲解与错因归纳</h2>
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                className="iconToolBtn sm"
                aria-label="关闭 AI 助手弹窗"
                onClick={onClose}
              >
                <XIcon size={16} />
              </button>
            </div>
            <p id="ai-assistant-desc" className="summaryIntro">
              {questionLabel}
              。内容由你配置的模型渠道生成，仅供参考，请以现行规范与教材为准；题干、作答与笔记会直接发送至该渠道。
            </p>
            <div className="pillTabs aiAssistantTabs" role="group" aria-label="AI 任务类型">
              <button
                type="button"
                aria-pressed={mode === 'explain'}
                className={`pillTab${mode === 'explain' ? ' active' : ''}`}
                onClick={() => setMode('explain')}
              >
                本题讲解
              </button>
              <button
                type="button"
                aria-pressed={mode === 'mistake'}
                className={`pillTab${mode === 'mistake' ? ' active' : ''}`}
                onClick={() => setMode('mistake')}
              >
                错因归纳
              </button>
            </div>
          </header>

          <div className="summaryBody aiAssistantBody">
            {loading && (
              <div className="aiAssistantLoading" role="status" aria-live="polite">
                <span className="aiAssistantSpinner" aria-hidden="true" />
                <span>AI 正在分析本题，通常需要几秒到数十秒…</span>
              </div>
            )}

            {!loading && error && (
              <div className="aiImportAlert error" role="alert">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>AI 请求未完成</strong>
                </div>
                <p className="aiAssistantErrorText">{error.message}</p>
                <div className="aiAssistantErrorActions">
                  <button type="button" className="btn sm soft" onClick={() => void runRequest(mode)}>
                    重试
                  </button>
                  {error.code === 'not_configured' && onOpenSettings && (
                    <button type="button" className="btn sm primary" onClick={onOpenSettings}>
                      去设置配置
                    </button>
                  )}
                </div>
              </div>
            )}

            {!loading && result && (
              <div className="aiAssistantResult" role="region" aria-label="AI 回复">
                <div className="aiAssistantResultHead">
                  <SparklesIcon size={14} />
                  <strong>{mode === 'mistake' ? '错因归纳' : '本题讲解'}</strong>
                  {modelLabel && <span>{modelLabel}</span>}
                </div>
                <MarkdownContent text={result} className="aiAssistantResultText" />
              </div>
            )}
          </div>
        </div>

        <footer className="summaryFooter aiAssistantFooter">
          <button type="button" className="btn soft" onClick={onClose}>
            关闭
          </button>
          {result && (
            <button type="button" className="btn soft" onClick={() => void handleCopyResult()}>
              复制回复
            </button>
          )}
          <button type="button" className="btn primary" disabled={loading} onClick={() => void runRequest(mode)}>
            {loading ? '生成中…' : result ? '重新生成' : '开始生成'}
          </button>
        </footer>
      </section>
    </div>
  )
}
