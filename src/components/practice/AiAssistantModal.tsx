import { createPortal } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { AI_MAX_FOLLOW_UP_QUESTION_CHARS as MAX_FOLLOW_UP_CHARS, clipAiText } from '../../lib/aiBudget'
import { copyTextToClipboard } from '../../lib/clipboard'
import { AiRequestError, createAiSessionId, getAiAssistantMaxTokens, type AiCitation } from '../../lib/aiClient'
import { requestAiChatWithSearch } from '../../lib/aiWebSearch'
import { getAiProviderPreset, isAiConfigReady, loadAiConfig } from '../../lib/aiConfig'
import { AI_TUTOR_SYSTEM_PROMPT, buildAiFollowUpMessages } from '../../lib/aiPrompts'
import { uniqueCitations } from './AiAssistantCitations'
import { AiAssistantConversation } from './AiAssistantConversation'
import type { AiAssistantMode, AssistantResponseMeta, ChatTurn, ModeError, PendingFollowUp } from './aiAssistantTypes'
export type { AiAssistantMode } from './aiAssistantTypes'
import { SearchIcon, XIcon } from '../Icons'
import '../../styles/practice-ai.css'

export interface AiAssistantSessionSnapshot {
  initialResults: Partial<Record<AiAssistantMode, string>>
  initialMeta: Partial<Record<AiAssistantMode, AssistantResponseMeta>>
  threads: Partial<Record<AiAssistantMode, ChatTurn[]>>
  modelLabel: string
  webSearchEnabled?: boolean
  openCodeSessionIds?: Partial<Record<AiAssistantMode, string>>
}

interface Props {
  open: boolean
  initialMode: AiAssistantMode
  questionLabel: string
  triggerEl: HTMLElement | null
  sessionKey?: string
  initialSession?: AiAssistantSessionSnapshot
  onSessionChange?: (sessionKey: string, snapshot: AiAssistantSessionSnapshot) => void
  onAppendToNote?: (text: string) => void
  buildPrompt: (mode: AiAssistantMode) => Promise<string>
  onClose: () => void
  onOpenSettings?: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function formatReplyForCopy(text: string, citations: AiCitation[] | undefined): string {
  const unique = uniqueCitations(citations)
  if (unique.length === 0) return text
  const sourceLines = unique.map((citation, index) => `${index + 1}. ${citation.title}：${citation.url}`)
  return `${text}\n\n参考来源：\n${sourceLines.join('\n')}`
}

/**
 * Direct-to-provider AI assistant dialog for single-question explanation,
 * mistake diagnosis, and follow-up chat. Uses the user's locally stored
 * OpenAI-compatible config. The standalone web-search switch lets any model
 * request a DeepSeek Search lookup only when it decides verification is needed.
 * All AI responses stay transient in component state.
 */
export function AiAssistantModal({
  open,
  initialMode,
  questionLabel,
  triggerEl,
  sessionKey,
  initialSession,
  onSessionChange,
  onAppendToNote,
  buildPrompt,
  onClose,
  onOpenSettings,
  onNotify,
}: Props) {
  const [mode, setMode] = useState<AiAssistantMode>(initialMode)
  const [initialResults, setInitialResults] = useState<Partial<Record<AiAssistantMode, string>>>(
    () => initialSession?.initialResults ?? {},
  )
  const [initialMeta, setInitialMeta] = useState<Partial<Record<AiAssistantMode, AssistantResponseMeta>>>(
    () => initialSession?.initialMeta ?? {},
  )
  const [threads, setThreads] = useState<Partial<Record<AiAssistantMode, ChatTurn[]>>>(
    () => initialSession?.threads ?? {},
  )
  const [errors, setErrors] = useState<Partial<Record<AiAssistantMode, ModeError>>>({})
  const [loadingMode, setLoadingMode] = useState<AiAssistantMode | null>(null)
  const [loadingStage, setLoadingStage] = useState<'initial' | 'follow-up' | null>(null)
  const [pendingFollowUp, setPendingFollowUp] = useState<PendingFollowUp | null>(null)
  const [followUpDrafts, setFollowUpDrafts] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [modelLabel, setModelLabel] = useState(() => initialSession?.modelLabel ?? '')
  const [showCitations, setShowCitations] = useState(false)
  const [webSearchEnabled, setWebSearchEnabled] = useState(() => Boolean(initialSession?.webSearchEnabled))
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const messageIdRef = useRef(
    Object.values(initialSession?.threads ?? {})
      .flat()
      .reduce((max, turn) => Math.max(max, turn?.id ?? 0), 0),
  )
  const initialPromptRef = useRef<Partial<Record<AiAssistantMode, string>>>({})
  const openCodeSessionIdsRef = useRef<Partial<Record<AiAssistantMode, string>>>({
    ...(initialSession?.openCodeSessionIds ?? {}),
  })
  const openModeReadyRef = useRef(false)
  const webSearchPreferenceRef = useRef<boolean | null>(initialSession?.webSearchEnabled ?? null)
  const autoRequestModeRef = useRef<AiAssistantMode | null>(null)

  function getOpenCodeSessionId(targetMode: AiAssistantMode): string {
    const existing = openCodeSessionIdsRef.current[targetMode]
    if (existing) return existing
    const created = createAiSessionId()
    openCodeSessionIdsRef.current[targetMode] = created
    return created
  }

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl,
    onEscape: onClose,
  })

  useEffect(() => {
    if (!sessionKey || !onSessionChange) return
    if (Object.keys(initialResults).length === 0 && Object.keys(threads).length === 0) return
    onSessionChange(sessionKey, {
      initialResults,
      initialMeta,
      threads,
      modelLabel,
      ...(webSearchPreferenceRef.current !== null ? { webSearchEnabled: webSearchPreferenceRef.current } : {}),
      openCodeSessionIds: { ...openCodeSessionIdsRef.current },
    })
  }, [sessionKey, onSessionChange, initialResults, initialMeta, threads, modelLabel, webSearchEnabled])

  useEffect(() => {
    if (open) {
      if (!openModeReadyRef.current) {
        if (mode !== initialMode) {
          setMode(initialMode)
          return
        }
        openModeReadyRef.current = true
        autoRequestModeRef.current = initialMode
      }
      let cancelled = false
      void loadAiConfig().then((config) => {
        if (cancelled) return
        setShowCitations(Boolean(config.showCitations))
        if (webSearchPreferenceRef.current === null) setWebSearchEnabled(Boolean(config.webSearchEnabled))
      })
      return () => {
        cancelled = true
      }
    }
    openModeReadyRef.current = false
    autoRequestModeRef.current = null
    seqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setLoadingMode(null)
    setLoadingStage(null)
    setPendingFollowUp(null)
  }, [open, initialMode, mode])

  useEffect(() => {
    return () => {
      seqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const el = bodyRef.current
    if (!el) return
    const hasFollowUps = (threads[mode]?.length ?? 0) > 0
    const isFollowUpActive = (loadingMode === mode && loadingStage === 'follow-up') || pendingFollowUp?.mode === mode
    if (hasFollowUps || isFollowUpActive) {
      el.scrollTop = el.scrollHeight
    } else if (initialResults[mode]) {
      el.scrollTop = 0
    }
  }, [open, mode, initialResults, threads, errors, loadingMode, loadingStage, pendingFollowUp])

  async function runInitialRequest(targetMode: AiAssistantMode) {
    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoadingMode(targetMode)
    setLoadingStage('initial')
    setPendingFollowUp(null)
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
            stage: 'initial',
          },
        }))
        return
      }
      const useWebSearch = webSearchPreferenceRef.current ?? Boolean(config.webSearchEnabled)
      setWebSearchEnabled(useWebSearch)
      setShowCitations(Boolean(config.showCitations))
      setModelLabel(`${getAiProviderPreset(config.provider).label} · ${config.model}`)
      const prompt = await buildPrompt(targetMode)
      if (seq !== seqRef.current || controller.signal.aborted) return
      const res = await requestAiChatWithSearch(
        config,
        [
          { role: 'system', content: AI_TUTOR_SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
        {
          maxTokens: getAiAssistantMaxTokens(config.provider, config.reasoningEffort),
          ...(config.provider === 'deepseek' ? {} : { temperature: 0.3 }),
          webSearch: useWebSearch,
          ...(config.provider === 'opencode' ? { sessionId: getOpenCodeSessionId(targetMode) } : {}),
          signal: controller.signal,
        },
      )
      if (seq !== seqRef.current) return
      initialPromptRef.current[targetMode] = prompt
      setInitialResults((prev) => ({ ...prev, [targetMode]: res.text }))
      setInitialMeta((prev) => ({
        ...prev,
        [targetMode]: {
          ...(res.citations ? { citations: res.citations } : {}),
          webSearchUsed: Boolean(res.webSearchUsed),
        },
      }))
      setThreads((prev) => ({ ...prev, [targetMode]: [] }))
    } catch (err) {
      if (seq !== seqRef.current) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      setErrors((prev) => ({
        ...prev,
        [targetMode]: {
          message: err instanceof Error ? err.message : 'AI 请求失败，请稍后重试',
          ...(err instanceof AiRequestError ? { code: err.code } : {}),
          stage: 'initial',
        },
      }))
    } finally {
      if (seq === seqRef.current) {
        setLoadingMode(null)
        setLoadingStage(null)
      }
    }
  }

  async function runFollowUpRequest(targetMode: AiAssistantMode, rawQuestion: string) {
    const question = clipAiText(rawQuestion.trim(), MAX_FOLLOW_UP_CHARS)
    const initialAnswer = initialResults[targetMode]
    if (!question || !initialAnswer) return

    const history = threads[targetMode] ?? []
    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoadingMode(targetMode)
    setLoadingStage('follow-up')
    setPendingFollowUp({ mode: targetMode, text: question })
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    try {
      const config = await loadAiConfig()
      if (seq !== seqRef.current) return
      if (!isAiConfigReady(config)) {
        setPendingFollowUp(null)
        setErrors((prev) => ({
          ...prev,
          [targetMode]: {
            message: '尚未配置 AI 助手。请先在「设置 → AI 助手」选择渠道、填写模型名称与 API Key。',
            code: 'not_configured',
            stage: 'follow-up',
          },
        }))
        return
      }
      const useWebSearch = webSearchPreferenceRef.current ?? Boolean(config.webSearchEnabled)
      setWebSearchEnabled(useWebSearch)
      setShowCitations(Boolean(config.showCitations))
      setModelLabel(`${getAiProviderPreset(config.provider).label} · ${config.model}`)
      let initialPrompt = initialPromptRef.current[targetMode]
      if (!initialPrompt) {
        initialPrompt = await buildPrompt(targetMode)
        if (seq !== seqRef.current || controller.signal.aborted) return
        initialPromptRef.current[targetMode] = initialPrompt
      }
      const res = await requestAiChatWithSearch(
        config,
        buildAiFollowUpMessages({
          systemPrompt: AI_TUTOR_SYSTEM_PROMPT,
          initialPrompt,
          initialAnswer,
          history,
          question,
        }),
        {
          maxTokens: getAiAssistantMaxTokens(config.provider, config.reasoningEffort),
          ...(config.provider === 'deepseek' ? {} : { temperature: 0.3 }),
          webSearch: useWebSearch,
          ...(config.provider === 'opencode' ? { sessionId: getOpenCodeSessionId(targetMode) } : {}),
          signal: controller.signal,
        },
      )
      if (seq !== seqRef.current) return
      const pair: ChatTurn[] = [
        { id: ++messageIdRef.current, role: 'user', content: question },
        {
          id: ++messageIdRef.current,
          role: 'assistant',
          content: res.text,
          ...(res.citations ? { citations: res.citations } : {}),
          webSearchUsed: Boolean(res.webSearchUsed),
        },
      ]
      setThreads((prev) => ({ ...prev, [targetMode]: [...(prev[targetMode] ?? []), ...pair] }))
      setFollowUpDrafts((prev) => {
        const current = clipAiText((prev[targetMode] ?? '').trim(), MAX_FOLLOW_UP_CHARS)
        return current === question ? { ...prev, [targetMode]: '' } : prev
      })
      setPendingFollowUp(null)
    } catch (err) {
      if (seq !== seqRef.current) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      setPendingFollowUp(null)
      setErrors((prev) => ({
        ...prev,
        [targetMode]: {
          message: err instanceof Error ? err.message : 'AI 追问失败，请稍后重试',
          ...(err instanceof AiRequestError ? { code: err.code } : {}),
          stage: 'follow-up',
        },
      }))
    } finally {
      if (seq === seqRef.current) {
        setLoadingMode(null)
        setLoadingStage(null)
      }
    }
  }

  const runInitialRequestRef = useRef(runInitialRequest)
  runInitialRequestRef.current = runInitialRequest

  useEffect(() => {
    if (!open || !openModeReadyRef.current) return
    if (autoRequestModeRef.current !== mode) return
    if (initialResults[mode] !== undefined || errors[mode] || loadingMode === mode) {
      autoRequestModeRef.current = null
      return
    }
    autoRequestModeRef.current = null
    void runInitialRequestRef.current(mode)
  }, [open, mode, initialResults, errors, loadingMode])

  const initialResult = initialResults[mode]
  const currentMeta = initialMeta[mode]
  const chatTurns = threads[mode] ?? []
  const error = errors[mode]
  const loading = loadingMode === mode
  const initialLoading = loading && loadingStage === 'initial'
  const followUpLoading = loading && loadingStage === 'follow-up'
  const followUpDraft = followUpDrafts[mode] ?? ''
  const pendingForMode = pendingFollowUp?.mode === mode ? pendingFollowUp.text : null
  const latestAssistantTurn = chatTurns.filter((turn) => turn.role === 'assistant').at(-1)
  const latestReply = latestAssistantTurn?.content ?? initialResult
  const latestCitations = latestAssistantTurn ? latestAssistantTurn.citations : currentMeta?.citations
  function handleToggleWebSearch(checked: boolean) {
    webSearchPreferenceRef.current = checked
    setWebSearchEnabled(checked)
  }

  function handleFollowUpInput(value: string) {
    setFollowUpDrafts((prev) => ({ ...prev, [mode]: value }))
    if (errors[mode]?.stage === 'follow-up') {
      setErrors((prev) => ({ ...prev, [mode]: undefined }))
    }
  }

  function handleSendFollowUp() {
    if (loading) return
    const question = followUpDraft.trim()
    if (!question || !initialResult) return
    void runFollowUpRequest(mode, question)
  }

  function handleRegenerate() {
    const targetMode = mode
    delete initialPromptRef.current[targetMode]
    delete openCodeSessionIdsRef.current[targetMode]
    setInitialResults((prev) => {
      const next = { ...prev }
      delete next[targetMode]
      return next
    })
    setInitialMeta((prev) => {
      const next = { ...prev }
      delete next[targetMode]
      return next
    })
    setThreads((prev) => ({ ...prev, [targetMode]: [] }))
    setPendingFollowUp(null)
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    setFollowUpDrafts((prev) => ({ ...prev, [targetMode]: '' }))
    void runInitialRequest(targetMode)
  }

  async function handleCopyResult() {
    if (!latestReply) return
    const ok = await copyTextToClipboard(formatReplyForCopy(latestReply, showCitations ? latestCitations : undefined))
    onNotify(ok ? '已复制 AI 回复' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error')
  }

  if (!open) return null

  return createPortal(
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
              。内容由你配置的模型渠道生成，仅供参考，请以现行规范与教材为准；题干、作答与笔记会直接发送至该渠道，回复后可继续追问。
              {webSearchEnabled &&
                (showCitations
                  ? ' 联网搜索已开启：模型会按需请求 DeepSeek Search 检索，参考来源会列在回复下方。'
                  : ' 联网搜索已开启：模型会按需请求 DeepSeek Search 检索，参考来源默认不展示（可在「设置 → AI 助手」开启）。')}
            </p>
            <label className="checkboxRow aiAssistantSearchToggle" htmlFor="ai-assistant-web-search">
              <input
                id="ai-assistant-web-search"
                type="checkbox"
                checked={webSearchEnabled}
                disabled={loading}
                onChange={(e) => handleToggleWebSearch((e.target as HTMLInputElement).checked)}
              />
              <span className="checkboxText">
                <strong>
                  <SearchIcon size={12} /> 联网搜索
                </strong>
                <small>
                  {webSearchEnabled
                    ? '仅当模型判断需要核实现行规范或最新信息时才发起搜索。'
                    : '关闭后，本次会话的所有模型请求都不会触发联网搜索。'}
                </small>
              </span>
            </label>
            <div className="pillTabs aiAssistantTabs" role="group" aria-label="AI 任务类型">
              <button
                type="button"
                aria-pressed={mode === 'explain'}
                className={`pillTab${mode === 'explain' ? ' active' : ''}`}
                onClick={() => {
                  autoRequestModeRef.current = null
                  setMode('explain')
                }}
              >
                本题讲解
              </button>
              <button
                type="button"
                aria-pressed={mode === 'mistake'}
                className={`pillTab${mode === 'mistake' ? ' active' : ''}`}
                onClick={() => {
                  autoRequestModeRef.current = null
                  setMode('mistake')
                }}
              >
                错因归纳
              </button>
            </div>
          </header>

          <div ref={bodyRef} className="summaryBody aiAssistantBody" role="log" aria-label="AI 对话" aria-live="polite">
            <AiAssistantConversation
              mode={mode}
              loading={loading}
              initialLoading={initialLoading}
              followUpLoading={followUpLoading}
              error={error}
              initialResult={initialResult}
              currentMeta={currentMeta}
              modelLabel={modelLabel}
              showCitations={showCitations}
              webSearchEnabled={webSearchEnabled}
              chatTurns={chatTurns}
              pendingFollowUpText={pendingForMode}
              followUpDraft={followUpDraft}
              onRetryInitial={() => void runInitialRequest(mode)}
              onOpenSettings={onOpenSettings}
              onRetryFollowUp={() => void runFollowUpRequest(mode, followUpDraft)}
            />
          </div>

          <div className="aiAssistantComposer">
            <label htmlFor="ai-assistant-follow-up-input" className="srOnly">
              向 AI 追问
            </label>
            <textarea
              id="ai-assistant-follow-up-input"
              className="aiAssistantChatInput"
              value={followUpDraft}
              rows={1}
              maxLength={MAX_FOLLOW_UP_CHARS}
              placeholder={
                initialResult
                  ? '继续追问，例如：为什么 B 选项不对？'
                  : error?.stage === 'initial'
                    ? '请先重试 AI 初始讲解，再继续追问…'
                    : '等待 AI 完成本题讲解后可继续追问…'
              }
              disabled={!initialResult || loading}
              onInput={(e) => handleFollowUpInput((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  handleSendFollowUp()
                }
              }}
            />
            <button
              type="button"
              className="btn primary aiAssistantSendBtn"
              disabled={!initialResult || loading || !followUpDraft.trim()}
              onClick={handleSendFollowUp}
            >
              {followUpLoading ? '发送中…' : '发送'}
            </button>
          </div>
        </div>

        <footer className="summaryFooter aiAssistantFooter">
          <button type="button" className="btn soft" onClick={onClose}>
            关闭
          </button>
          {latestReply && onAppendToNote && (
            <button type="button" className="btn soft" onClick={() => onAppendToNote(latestReply)}>
              加入本题笔记
            </button>
          )}
          {latestReply && (
            <button type="button" className="btn soft" onClick={() => void handleCopyResult()}>
              复制回复
            </button>
          )}
          <button
            type="button"
            className="btn primary"
            disabled={loading}
            onClick={() => {
              if (initialResult) handleRegenerate()
              else void runInitialRequest(mode)
            }}
          >
            {loading ? '生成中…' : initialResult ? '重新生成' : '开始生成'}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  )
}
