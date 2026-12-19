import { useEffect, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { AI_MAX_FOLLOW_UP_QUESTION_CHARS as MAX_FOLLOW_UP_CHARS } from '../../lib/aiBudget'
import { copyTextToClipboard } from '../../lib/clipboard'
import {
  AiRequestError,
  getAiAssistantMaxTokens,
  requestAiChat,
  type AiCitation,
  type AiRequestErrorCode,
} from '../../lib/aiClient'
import { getAiProviderPreset, isAiConfigReady, loadAiConfig } from '../../lib/aiConfig'
import { AI_TUTOR_SYSTEM_PROMPT, buildAiFollowUpMessages } from '../../lib/aiPrompts'
import { sanitizeMarkdownHref } from '../../lib/markdown'
import { MarkdownContent } from '../MarkdownContent'
import { AlertTriangleIcon, SearchIcon, SparklesIcon, XIcon } from '../Icons'
import '../../styles/practice-case.css'

export type AiAssistantMode = 'explain' | 'mistake'

interface ModeError {
  message: string
  code?: AiRequestErrorCode
  stage: 'initial' | 'follow-up'
}

interface AssistantResponseMeta {
  citations?: AiCitation[]
  serverToolCalls?: unknown[]
  webSearchUsed?: boolean
}

interface ChatTurn extends AssistantResponseMeta {
  id: number
  role: 'user' | 'assistant'
  content: string
}

interface PendingFollowUp {
  mode: AiAssistantMode
  text: string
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

function safeCitationHref(raw: string): string | null {
  const href = sanitizeMarkdownHref(raw)
  if (!href) return null
  try {
    const parsed = new URL(href)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? href : null
  } catch {
    return null
  }
}

function uniqueCitations(citations: AiCitation[] | undefined): AiCitation[] {
  const seen = new Set<string>()
  const unique: AiCitation[] = []
  for (const citation of citations ?? []) {
    const href = safeCitationHref(citation.url)
    if (!href || seen.has(href)) continue
    seen.add(href)
    unique.push({ ...citation, url: href })
  }
  return unique
}

function citationHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function formatReplyForCopy(text: string, citations: AiCitation[] | undefined): string {
  const unique = uniqueCitations(citations)
  if (unique.length === 0) return text
  const sourceLines = unique.map((citation, index) => `${index + 1}. ${citation.title}：${citation.url}`)
  return `${text}\n\n参考来源：\n${sourceLines.join('\n')}`
}

function AiCitationList({ citations }: { citations?: AiCitation[] }) {
  const unique = uniqueCitations(citations)
  if (unique.length === 0) return null
  return (
    <div className="aiAssistantSources">
      <div className="aiAssistantSourcesHead">
        <SearchIcon size={12} />
        <span>参考来源</span>
      </div>
      <ol className="aiAssistantSourcesList">
        {unique.map((citation, index) => {
          const href = safeCitationHref(citation.url)
          if (!href) return null
          const host = citationHost(href)
          const title = citation.title.trim() || host
          return (
            <li key={`${href}-${index}`}>
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {title}
              </a>
              {title !== host && <span className="aiAssistantSourceHost">{host}</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/**
 * Direct-to-provider AI assistant dialog for single-question explanation,
 * mistake diagnosis, and follow-up chat. Uses the user's locally stored
 * OpenAI-compatible config; DeepSeek tutor requests declare the server-side
 * web search tool and let the model decide whether to search. All AI responses
 * stay transient in component state.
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
  const [initialResults, setInitialResults] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [initialMeta, setInitialMeta] = useState<Partial<Record<AiAssistantMode, AssistantResponseMeta>>>({})
  const [threads, setThreads] = useState<Partial<Record<AiAssistantMode, ChatTurn[]>>>({})
  const [errors, setErrors] = useState<Partial<Record<AiAssistantMode, ModeError>>>({})
  const [loadingMode, setLoadingMode] = useState<AiAssistantMode | null>(null)
  const [loadingStage, setLoadingStage] = useState<'initial' | 'follow-up' | null>(null)
  const [pendingFollowUp, setPendingFollowUp] = useState<PendingFollowUp | null>(null)
  const [followUpDrafts, setFollowUpDrafts] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [modelLabel, setModelLabel] = useState('')
  const [showCitations, setShowCitations] = useState(false)
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const messageIdRef = useRef(0)
  const initialPromptRef = useRef<Partial<Record<AiAssistantMode, string>>>({})

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl,
    onEscape: onClose,
  })

  useEffect(() => {
    if (open) {
      setMode(initialMode)
      return
    }
    seqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setLoadingMode(null)
    setLoadingStage(null)
    setPendingFollowUp(null)
  }, [open, initialMode])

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
    if (el) el.scrollTop = el.scrollHeight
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
      setShowCitations(config.provider === 'deepseek' && Boolean(config.showCitations))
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
          webSearch: config.provider === 'deepseek',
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
          ...(res.serverToolCalls ? { serverToolCalls: res.serverToolCalls } : {}),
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
    const question = rawQuestion.trim().slice(0, MAX_FOLLOW_UP_CHARS)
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
      setShowCitations(config.provider === 'deepseek' && Boolean(config.showCitations))
      setModelLabel(`${getAiProviderPreset(config.provider).label} · ${config.model}`)
      let initialPrompt = initialPromptRef.current[targetMode]
      if (!initialPrompt) {
        initialPrompt = await buildPrompt(targetMode)
        if (seq !== seqRef.current || controller.signal.aborted) return
        initialPromptRef.current[targetMode] = initialPrompt
      }
      const res = await requestAiChat(
        config,
        buildAiFollowUpMessages({
          systemPrompt: AI_TUTOR_SYSTEM_PROMPT,
          initialPrompt,
          initialAnswer,
          initialServerToolCalls: initialMeta[targetMode]?.serverToolCalls,
          history,
          question,
        }),
        {
          maxTokens: getAiAssistantMaxTokens(config.provider, config.reasoningEffort),
          ...(config.provider === 'deepseek' ? {} : { temperature: 0.3 }),
          webSearch: config.provider === 'deepseek',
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
          ...(res.serverToolCalls ? { serverToolCalls: res.serverToolCalls } : {}),
          webSearchUsed: Boolean(res.webSearchUsed),
        },
      ]
      setThreads((prev) => ({ ...prev, [targetMode]: [...(prev[targetMode] ?? []), ...pair] }))
      setFollowUpDrafts((prev) => {
        const current = (prev[targetMode] ?? '').trim().slice(0, MAX_FOLLOW_UP_CHARS)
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
    if (!open) return
    if (initialResults[mode] !== undefined || errors[mode] || loadingMode === mode) return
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
  const webSearchCapable = modelLabel.startsWith('DeepSeek')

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
              。内容由你配置的模型渠道生成，仅供参考，请以现行规范与教材为准；题干、作答与笔记会直接发送至该渠道，回复后可继续追问。
              {webSearchCapable &&
                (showCitations
                  ? ' DeepSeek 会在需要时自主联网检索，参考来源会列在回复下方。'
                  : ' DeepSeek 会在需要时自主联网检索，参考来源默认不展示（可在「设置 → AI 助手」开启）。')}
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

          <div ref={bodyRef} className="summaryBody aiAssistantBody" role="log" aria-label="AI 对话" aria-live="polite">
            {initialLoading && (
              <div className="aiAssistantLoading" role="status">
                <span className="aiAssistantSpinner" aria-hidden="true" />
                <span>
                  {webSearchCapable
                    ? 'AI 正在分析本题，必要时会自动联网检索，通常需要几秒到数十秒…'
                    : 'AI 正在分析本题，通常需要几秒到数十秒…'}
                </span>
              </div>
            )}

            {!loading && error?.stage === 'initial' && !initialResult && (
              <div className="aiImportAlert error" role="alert">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>AI 请求未完成</strong>
                </div>
                <p className="aiAssistantErrorText">{error.message}</p>
                <div className="aiAssistantErrorActions">
                  <button type="button" className="btn sm soft" onClick={() => void runInitialRequest(mode)}>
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

            {initialResult && (
              <div className="aiAssistantResult" role="region" aria-label="AI 初始回复">
                <div className="aiAssistantResultHead">
                  <SparklesIcon size={14} />
                  <strong>{mode === 'mistake' ? '错因归纳' : '本题讲解'}</strong>
                  {currentMeta?.webSearchUsed && (
                    <span className="aiAssistantSearchBadge">
                      <SearchIcon size={11} />
                      已联网检索
                    </span>
                  )}
                  {modelLabel && <span>{modelLabel}</span>}
                </div>
                <MarkdownContent text={initialResult} className="aiAssistantResultText" />
                {showCitations && <AiCitationList citations={currentMeta?.citations} />}
              </div>
            )}

            {chatTurns.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="aiAssistantUserMessage">
                  {turn.content}
                </div>
              ) : (
                <div
                  key={turn.id}
                  className="aiAssistantResult aiAssistantFollowUpReply"
                  role="region"
                  aria-label="AI 追问回复"
                >
                  <div className="aiAssistantResultHead">
                    <SparklesIcon size={14} />
                    <strong>追问回复</strong>
                    {turn.webSearchUsed && (
                      <span className="aiAssistantSearchBadge">
                        <SearchIcon size={11} />
                        已联网检索
                      </span>
                    )}
                    {modelLabel && <span>{modelLabel}</span>}
                  </div>
                  <MarkdownContent text={turn.content} className="aiAssistantResultText" />
                  {showCitations && <AiCitationList citations={turn.citations} />}
                </div>
              ),
            )}

            {followUpLoading && pendingForMode && (
              <>
                <div className="aiAssistantUserMessage aiAssistantPendingMessage">{pendingForMode}</div>
                <div className="aiAssistantLoading" role="status">
                  <span className="aiAssistantSpinner" aria-hidden="true" />
                  <span>
                    {webSearchCapable ? 'AI 正在思考你的追问，必要时会自动联网检索…' : 'AI 正在思考你的追问…'}
                  </span>
                </div>
              </>
            )}

            {error?.stage === 'follow-up' && initialResult && (
              <div className="aiImportAlert error" role="alert">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>追问未完成</strong>
                </div>
                <p className="aiAssistantErrorText">{error.message}</p>
                <div className="aiAssistantErrorActions">
                  {error.code === 'not_configured' && onOpenSettings && (
                    <button type="button" className="btn sm primary" onClick={onOpenSettings}>
                      去设置配置
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm soft"
                    disabled={loading || !followUpDraft.trim()}
                    onClick={() => void runFollowUpRequest(mode, followUpDraft)}
                  >
                    重试追问
                  </button>
                </div>
              </div>
            )}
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
    </div>
  )
}
