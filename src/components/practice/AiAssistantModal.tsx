import { createPortal } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useVisualViewportFit } from '../../hooks/useVisualViewportFit'
import { AI_MAX_FOLLOW_UP_QUESTION_CHARS as MAX_FOLLOW_UP_CHARS, clipAiText } from '../../lib/aiBudget'
import { copyTextToClipboard } from '../../lib/clipboard'
import {
  AiRequestError,
  getAiAssistantMaxTokens,
  requestAiChat,
  type AiCitation,
  type AiMessageContentPart,
} from '../../lib/aiClient'
import { loadAiImageParts, type AiImageSource } from '../../lib/aiImages'
import {
  AI_PROVIDER_LABEL,
  buildVisionUnsupportedMessage,
  isAiConfigReady,
  loadAiConfig,
  modelSupportsVision,
} from '../../lib/aiConfig'
import { AI_TUTOR_SYSTEM_PROMPT, buildAiFollowUpMessages } from '../../lib/aiPrompts'
import { uniqueCitations } from './AiAssistantCitations'
import { AiAssistantConversation } from './AiAssistantConversation'
import type { AiAssistantMode, AssistantResponseMeta, ChatTurn, ModeError } from './aiAssistantTypes'
export type { AiAssistantMode } from './aiAssistantTypes'
import { ActionDialog } from '../ActionDialog'
import { XIcon } from '../Icons'
import '../../styles/practice-ai.css'

export interface AiAssistantSessionSnapshot {
  initialResults: Partial<Record<AiAssistantMode, string>>
  initialMeta: Partial<Record<AiAssistantMode, AssistantResponseMeta>>
  threads: Partial<Record<AiAssistantMode, ChatTurn[]>>
  modelLabel: string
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
  getPromptImageSources?: () => AiImageSource[]
  onClose: () => void
  onOpenSettings?: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

interface PreparedAiPrompt {
  text: string
  imageParts: AiMessageContentPart[]
}

async function prepareAiPrompt(
  prompt: string,
  getPromptImageSources: (() => AiImageSource[]) | undefined,
  signal: AbortSignal,
  model: string,
): Promise<PreparedAiPrompt> {
  if (!getPromptImageSources) return { text: prompt, imageParts: [] }
  const sources = getPromptImageSources()
  if (sources.length === 0) return { text: prompt, imageParts: [] }
  if (!modelSupportsVision(model)) {
    throw new AiRequestError('invalid_config', buildVisionUnsupportedMessage(model))
  }
  try {
    return { text: prompt, imageParts: await loadAiImageParts(sources, signal) }
  } catch (err) {
    if (signal.aborted) throw new AiRequestError('aborted', '已取消 AI 请求。')
    const detail = err instanceof Error ? err.message : '题目图片加载失败'
    throw new AiRequestError('network', `${detail}，无法生成可靠的图片题解析。`)
  }
}

function buildUserMessageContent(prompt: PreparedAiPrompt): string | AiMessageContentPart[] {
  if (prompt.imageParts.length === 0) return prompt.text
  return [{ type: 'text', text: prompt.text }, ...prompt.imageParts]
}

function formatReplyForCopy(text: string, citations: AiCitation[] | undefined): string {
  const unique = uniqueCitations(citations)
  if (unique.length === 0) return text
  const sourceLines = unique.map((citation, index) => `${index + 1}. ${citation.title}：${citation.url}`)
  return `${text}\n\n参考来源：\n${sourceLines.join('\n')}`
}

/**
 * Direct-to-DeepSeek AI assistant dialog for single-question explanation,
 * mistake diagnosis, and follow-up chat. DeepSeek tutor requests declare the
 * server-side web search tool and let the model decide whether to search.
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
  getPromptImageSources,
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
  const [loadingStages, setLoadingStages] = useState<Record<AiAssistantMode, 'initial' | 'follow-up' | null>>({
    explain: null,
    mistake: null,
  })
  const [pendingFollowUps, setPendingFollowUps] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [followUpDrafts, setFollowUpDrafts] = useState<Partial<Record<AiAssistantMode, string>>>({})
  const [modelLabel, setModelLabel] = useState(() => initialSession?.modelLabel ?? '')
  const [showCitations, setShowCitations] = useState(false)
  const [regenerateTrigger, setRegenerateTrigger] = useState<HTMLButtonElement | null>(null)
  const viewportFit = useVisualViewportFit(open)
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<Partial<Record<AiAssistantMode, AbortController | null>>>({})
  const seqRef = useRef<Record<AiAssistantMode, number>>({ explain: 0, mistake: 0 })
  const followUpAttemptedRef = useRef<Partial<Record<AiAssistantMode, boolean>>>({})
  const messageIdRef = useRef(
    Object.values(initialSession?.threads ?? {})
      .flat()
      .reduce((max, turn) => Math.max(max, turn?.id ?? 0), 0),
  )
  const initialPromptRef = useRef<Partial<Record<AiAssistantMode, PreparedAiPrompt>>>({})
  const openModeReadyRef = useRef(false)
  const autoRequestModeRef = useRef<AiAssistantMode | null>(null)

  function abortMode(targetMode: AiAssistantMode) {
    seqRef.current[targetMode] += 1
    const controller = abortRef.current[targetMode]
    abortRef.current[targetMode] = null
    controller?.abort()
  }

  function clearPendingFollowUp(targetMode: AiAssistantMode) {
    setPendingFollowUps((prev) => {
      if (!(targetMode in prev)) return prev
      const next = { ...prev }
      delete next[targetMode]
      return next
    })
  }

  function stopMode(targetMode: AiAssistantMode) {
    abortMode(targetMode)
    setLoadingStages((prev) => ({ ...prev, [targetMode]: null }))
    clearPendingFollowUp(targetMode)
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
    // Always sync, including cleared snapshots, so parent cache cannot resurrect old content.
    onSessionChange(sessionKey, {
      initialResults,
      initialMeta,
      threads,
      modelLabel,
    })
  }, [sessionKey, onSessionChange, initialResults, initialMeta, threads, modelLabel])

  useEffect(() => {
    if (!open) {
      openModeReadyRef.current = false
      autoRequestModeRef.current = null
      for (const modeKey of ['explain', 'mistake'] as const) {
        abortMode(modeKey)
      }
      setLoadingStages({ explain: null, mistake: null })
      setPendingFollowUps({})
      followUpAttemptedRef.current = {}
      setRegenerateTrigger(null)
      return
    }
    if (!openModeReadyRef.current) {
      openModeReadyRef.current = true
      autoRequestModeRef.current = initialMode
      if (mode !== initialMode) setMode(initialMode)
    }
    let cancelled = false
    void loadAiConfig().then((config) => {
      if (cancelled) return
      setShowCitations(Boolean(config.showCitations))
    })
    return () => {
      cancelled = true
    }
    // mode is intentionally not a dependency: switching tabs must not abort the other mode's request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialMode])

  useEffect(() => {
    const seqSlots = seqRef.current
    const abortSlots = abortRef.current
    return () => {
      for (const modeKey of ['explain', 'mistake'] as const) {
        seqSlots[modeKey] += 1
        abortSlots[modeKey]?.abort()
        abortSlots[modeKey] = null
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const el = bodyRef.current
    if (!el) return
    const hasFollowUps = (threads[mode]?.length ?? 0) > 0
    const isFollowUpActive =
      loadingStages[mode] === 'follow-up' || Boolean(pendingFollowUps[mode]) || errors[mode]?.stage === 'follow-up'
    if (hasFollowUps || isFollowUpActive || followUpAttemptedRef.current[mode]) {
      el.scrollTop = el.scrollHeight
    } else if (initialResults[mode]) {
      el.scrollTop = 0
    }
  }, [open, mode, initialResults, threads, errors, loadingStages, pendingFollowUps])

  async function runInitialRequest(targetMode: AiAssistantMode) {
    const seq = (seqRef.current[targetMode] = seqRef.current[targetMode] + 1)
    abortRef.current[targetMode]?.abort()
    const controller = new AbortController()
    abortRef.current[targetMode] = controller
    setLoadingStages((prev) => ({ ...prev, [targetMode]: 'initial' }))
    clearPendingFollowUp(targetMode)
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    try {
      const config = await loadAiConfig()
      if (seq !== seqRef.current[targetMode]) return
      if (!isAiConfigReady(config)) {
        setErrors((prev) => ({
          ...prev,
          [targetMode]: {
            message: '尚未配置 AI 助手。请先在「设置 → AI 助手」填写模型名称与 API Key。',
            code: 'not_configured',
            stage: 'initial',
          },
        }))
        return
      }
      setShowCitations(Boolean(config.showCitations))
      setModelLabel(`${AI_PROVIDER_LABEL} · ${config.model}`)
      const prompt = await buildPrompt(targetMode)
      if (seq !== seqRef.current[targetMode] || controller.signal.aborted) return
      const preparedPrompt = await prepareAiPrompt(prompt, getPromptImageSources, controller.signal, config.model)
      if (seq !== seqRef.current[targetMode] || controller.signal.aborted) return
      const res = await requestAiChat(
        config,
        [
          { role: 'system', content: AI_TUTOR_SYSTEM_PROMPT },
          { role: 'user', content: buildUserMessageContent(preparedPrompt) },
        ],
        {
          maxTokens: getAiAssistantMaxTokens(config.reasoningEffort),
          webSearch: true,
          signal: controller.signal,
        },
      )
      if (seq !== seqRef.current[targetMode]) return
      initialPromptRef.current[targetMode] = preparedPrompt
      followUpAttemptedRef.current[targetMode] = false
      setInitialResults((prev) => ({ ...prev, [targetMode]: res.text }))
      setInitialMeta((prev) => ({
        ...prev,
        [targetMode]: {
          ...(res.citations ? { citations: res.citations } : {}),
          ...(res.serverToolCalls ? { serverToolCalls: res.serverToolCalls } : {}),
          webSearchUsed: Boolean(res.webSearchUsed),
          ...(res.usage ? { usage: res.usage } : {}),
        },
      }))
      setThreads((prev) => ({ ...prev, [targetMode]: [] }))
    } catch (err) {
      if (seq !== seqRef.current[targetMode]) return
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
      if (seq === seqRef.current[targetMode]) {
        if (abortRef.current[targetMode] === controller) abortRef.current[targetMode] = null
        setLoadingStages((prev) => ({ ...prev, [targetMode]: null }))
      }
    }
  }

  async function runFollowUpRequest(targetMode: AiAssistantMode, rawQuestion: string) {
    const question = clipAiText(rawQuestion.trim(), MAX_FOLLOW_UP_CHARS)
    const initialAnswer = initialResults[targetMode]
    if (!question || !initialAnswer) return

    const history = threads[targetMode] ?? []
    const seq = (seqRef.current[targetMode] = seqRef.current[targetMode] + 1)
    abortRef.current[targetMode]?.abort()
    const controller = new AbortController()
    abortRef.current[targetMode] = controller
    followUpAttemptedRef.current[targetMode] = true
    setLoadingStages((prev) => ({ ...prev, [targetMode]: 'follow-up' }))
    setPendingFollowUps((prev) => ({ ...prev, [targetMode]: question }))
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    try {
      const config = await loadAiConfig()
      if (seq !== seqRef.current[targetMode]) return
      if (!isAiConfigReady(config)) {
        clearPendingFollowUp(targetMode)
        setErrors((prev) => ({
          ...prev,
          [targetMode]: {
            message: '尚未配置 AI 助手。请先在「设置 → AI 助手」填写模型名称与 API Key。',
            code: 'not_configured',
            stage: 'follow-up',
          },
        }))
        return
      }
      setShowCitations(Boolean(config.showCitations))
      setModelLabel(`${AI_PROVIDER_LABEL} · ${config.model}`)
      let initialPrompt = initialPromptRef.current[targetMode]
      if (!initialPrompt) {
        const prompt = await buildPrompt(targetMode)
        if (seq !== seqRef.current[targetMode] || controller.signal.aborted) return
        initialPrompt = await prepareAiPrompt(prompt, getPromptImageSources, controller.signal, config.model)
        if (seq !== seqRef.current[targetMode] || controller.signal.aborted) return
        initialPromptRef.current[targetMode] = initialPrompt
      } else if (initialPrompt.imageParts.length > 0 && !modelSupportsVision(config.model)) {
        throw new AiRequestError('invalid_config', buildVisionUnsupportedMessage(config.model))
      }
      const res = await requestAiChat(
        config,
        buildAiFollowUpMessages({
          systemPrompt: AI_TUTOR_SYSTEM_PROMPT,
          initialPrompt: initialPrompt.text,
          initialImageParts: initialPrompt.imageParts,
          initialAnswer,
          initialServerToolCalls: initialMeta[targetMode]?.serverToolCalls,
          history,
          question,
        }),
        {
          maxTokens: getAiAssistantMaxTokens(config.reasoningEffort),
          webSearch: true,
          signal: controller.signal,
        },
      )
      if (seq !== seqRef.current[targetMode]) return
      const pair: ChatTurn[] = [
        { id: ++messageIdRef.current, role: 'user', content: question },
        {
          id: ++messageIdRef.current,
          role: 'assistant',
          content: res.text,
          ...(res.citations ? { citations: res.citations } : {}),
          ...(res.serverToolCalls ? { serverToolCalls: res.serverToolCalls } : {}),
          webSearchUsed: Boolean(res.webSearchUsed),
          ...(res.usage ? { usage: res.usage } : {}),
        },
      ]
      setThreads((prev) => ({ ...prev, [targetMode]: [...(prev[targetMode] ?? []), ...pair] }))
      setFollowUpDrafts((prev) => {
        const current = clipAiText((prev[targetMode] ?? '').trim(), MAX_FOLLOW_UP_CHARS)
        return current === question ? { ...prev, [targetMode]: '' } : prev
      })
      clearPendingFollowUp(targetMode)
    } catch (err) {
      if (seq !== seqRef.current[targetMode]) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      clearPendingFollowUp(targetMode)
      setErrors((prev) => ({
        ...prev,
        [targetMode]: {
          message: err instanceof Error ? err.message : 'AI 追问失败，请稍后重试',
          ...(err instanceof AiRequestError ? { code: err.code } : {}),
          stage: 'follow-up',
        },
      }))
    } finally {
      if (seq === seqRef.current[targetMode]) {
        if (abortRef.current[targetMode] === controller) abortRef.current[targetMode] = null
        setLoadingStages((prev) => ({ ...prev, [targetMode]: null }))
      }
    }
  }

  const runInitialRequestRef = useRef(runInitialRequest)
  runInitialRequestRef.current = runInitialRequest

  useEffect(() => {
    if (!open || !openModeReadyRef.current) return
    if (autoRequestModeRef.current !== mode) return
    if (initialResults[mode] !== undefined || errors[mode] || loadingStages[mode]) {
      autoRequestModeRef.current = null
      return
    }
    autoRequestModeRef.current = null
    void runInitialRequestRef.current(mode)
  }, [open, mode, initialResults, errors, loadingStages])

  const initialResult = initialResults[mode]
  const currentMeta = initialMeta[mode]
  const chatTurns = threads[mode] ?? []
  const error = errors[mode]
  const loadingStage = loadingStages[mode]
  const loading = loadingStage !== null
  const initialLoading = loadingStage === 'initial'
  const followUpLoading = loadingStage === 'follow-up'
  const followUpDraft = followUpDrafts[mode] ?? ''
  const pendingForMode = pendingFollowUps[mode] ?? null
  const latestAssistantTurn = chatTurns.filter((turn) => turn.role === 'assistant').at(-1)
  const latestReply = latestAssistantTurn?.content ?? initialResult
  const latestCitations = latestAssistantTurn ? latestAssistantTurn.citations : currentMeta?.citations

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
    seqRef.current[targetMode] += 1
    const previousController = abortRef.current[targetMode]
    abortRef.current[targetMode] = null
    previousController?.abort()
    delete initialPromptRef.current[targetMode]
    followUpAttemptedRef.current[targetMode] = false
    const nextInitialResults = { ...initialResults }
    delete nextInitialResults[targetMode]
    const nextInitialMeta = { ...initialMeta }
    delete nextInitialMeta[targetMode]
    const nextThreads = { ...threads }
    delete nextThreads[targetMode]
    setInitialResults(nextInitialResults)
    setInitialMeta(nextInitialMeta)
    setThreads(nextThreads)
    clearPendingFollowUp(targetMode)
    setErrors((prev) => ({ ...prev, [targetMode]: undefined }))
    setFollowUpDrafts((prev) => ({ ...prev, [targetMode]: '' }))
    if (sessionKey && onSessionChange) {
      onSessionChange(sessionKey, {
        initialResults: nextInitialResults,
        initialMeta: nextInitialMeta,
        threads: nextThreads,
        modelLabel,
      })
    }
    void runInitialRequest(targetMode)
  }

  function handleStop() {
    stopMode(mode)
  }

  function handlePrimaryAction(trigger: HTMLButtonElement) {
    if (!initialResult) {
      void runInitialRequest(mode)
      return
    }
    if (chatTurns.length > 0) {
      setRegenerateTrigger(trigger)
      return
    }
    handleRegenerate()
  }

  async function handleCopyResult() {
    if (!latestReply) return
    const ok = await copyTextToClipboard(formatReplyForCopy(latestReply, showCitations ? latestCitations : undefined))
    onNotify(ok ? '已复制 AI 回复' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error')
  }

  const backdropStyle = viewportFit
    ? {
        top: `${viewportFit.top}px`,
        bottom: 'auto',
        height: `${viewportFit.height}px`,
        '--vv-offset-top': `${viewportFit.top}px`,
      }
    : undefined

  if (!open) return null

  return (
    <>
      {createPortal(
        <div
          className={`summaryBackdrop aiImportBackdrop${viewportFit ? ' keyboardOpen' : ''}`}
          style={backdropStyle}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose()
          }}
        >
          <section
            ref={dialogRef}
            className={`summarySheet aiAssistantSheet${viewportFit ? ' keyboardOpen' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-assistant-title"
            aria-describedby="ai-assistant-desc"
          >
            <div className="summaryContent">
              <header className="summaryHead">
                <div className="summaryHeadTop">
                  <div>
                    <span className="summaryEyebrow">AI 助手 · {modelLabel || 'DeepSeek'}</span>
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
                <div className="pillTabs aiAssistantTabs" role="group" aria-label="AI 任务类型">
                  <button
                    type="button"
                    aria-pressed={mode === 'explain'}
                    aria-busy={loadingStages.explain !== null}
                    className={`pillTab${mode === 'explain' ? ' active' : ''}`}
                    onClick={() => {
                      autoRequestModeRef.current = null
                      setMode('explain')
                    }}
                  >
                    {loadingStages.explain ? '本题讲解 · 进行中' : '本题讲解'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'mistake'}
                    aria-busy={loadingStages.mistake !== null}
                    className={`pillTab${mode === 'mistake' ? ' active' : ''}`}
                    onClick={() => {
                      autoRequestModeRef.current = null
                      setMode('mistake')
                    }}
                  >
                    {loadingStages.mistake ? '错因归纳 · 进行中' : '错因归纳'}
                  </button>
                </div>
              </header>

              <div
                ref={bodyRef}
                className="summaryBody aiAssistantBody"
                role="log"
                aria-label="AI 对话"
                aria-live="polite"
              >
                <details className="aiAssistantDisclosure">
                  <summary>数据发送与隐私说明</summary>
                  <p id="ai-assistant-desc" className="summaryIntro">
                    {questionLabel}
                    {
                      '。内容由 DeepSeek 生成，仅供参考，请以现行规范与教材为准。发送内容包括题干、选项/评分要点、参考答案与解析、作答、笔记、错因标注、历史作答统计、题目关联原图及图片替代文本、题源/争议提示、关联讲义考点与页码、选项洗牌映射（显示序号与原卷字母对照），以及关联的共享案例背景全文（最多 5000 字）；以上内容会通过 HTTPS 直连发送至 DeepSeek，回复后可继续追问。'
                    }
                    {showCitations
                      ? ' DeepSeek 会在需要时按需联网检索，参考来源列在回复下方。'
                      : ' 当前已隐藏参考来源（可在「设置 → AI 助手」开启），DeepSeek 仍会在需要时按需联网检索。'}
                    {' AI 对话仅在当前页面保留，刷新或离开后会清空，可点「加入本题笔记」保存。'}
                  </p>
                </details>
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
                      : error?.code === 'not_configured'
                        ? '请先前往「设置 → AI 助手」完成配置后再追问…'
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

            {/* Keep the footer mounted in keyboard mode so 取消请求 / 关闭 / 重新生成 stay reachable. */}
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
              {loading ? (
                <button
                  type="button"
                  className="btn soft"
                  title="取消后不会保留未完成的回复内容，服务端可能已产生用量"
                  onClick={handleStop}
                >
                  取消请求
                </button>
              ) : (
                <button type="button" className="btn primary" onClick={(e) => handlePrimaryAction(e.currentTarget)}>
                  {initialResult ? '重新生成' : '开始生成'}
                </button>
              )}
            </footer>
          </section>
        </div>,
        document.body,
      )}
      {regenerateTrigger && (
        <ActionDialog
          title="重新生成初始讲解"
          description="重新生成会清空当前模式的全部追问记录，并再次调用 DeepSeek 生成新的初始讲解，会产生新的 token 消耗。"
          triggerEl={regenerateTrigger}
          onClose={() => setRegenerateTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setRegenerateTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setRegenerateTrigger(null)
                handleRegenerate()
              }}
            >
              确认重新生成
            </button>
          </div>
        </ActionDialog>
      )}
    </>
  )
}
