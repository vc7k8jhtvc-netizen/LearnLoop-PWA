import type { AiAssistantMode, AssistantResponseMeta, ChatTurn, ModeError } from './aiAssistantTypes'
import { AiCitationList } from './AiAssistantCitations'
import { AlertTriangleIcon, SearchIcon, SparklesIcon } from '../Icons'
import { MarkdownContent } from '../MarkdownContent'

interface Props {
  mode: AiAssistantMode
  loading: boolean
  initialLoading: boolean
  followUpLoading: boolean
  error?: ModeError
  initialResult?: string
  currentMeta?: AssistantResponseMeta
  modelLabel: string
  showCitations: boolean
  chatTurns: ChatTurn[]
  pendingFollowUpText?: string | null
  followUpDraft: string
  onRetryInitial: () => void
  onOpenSettings?: () => void
  onRetryFollowUp: () => void
}

function formatUsageTokens(tokens: number): string {
  return tokens.toLocaleString('en-US')
}

function formatUsageTitle(usage: AssistantResponseMeta['usage']): string | undefined {
  if (!usage) return undefined
  const parts: string[] = []
  if (usage.promptTokens !== undefined) parts.push(`输入 ${formatUsageTokens(usage.promptTokens)}`)
  if (usage.completionTokens !== undefined) parts.push(`输出 ${formatUsageTokens(usage.completionTokens)}`)
  return parts.length > 0 ? `${parts.join(' / ')} tokens` : undefined
}

function UsageLabel({ usage }: { usage: AssistantResponseMeta['usage'] }) {
  if (usage?.totalTokens === undefined) return null
  return (
    <span className="aiAssistantUsage" title={formatUsageTitle(usage)}>
      本次 {formatUsageTokens(usage.totalTokens)} tokens
    </span>
  )
}

export function AiAssistantConversation({
  mode,
  loading,
  initialLoading,
  followUpLoading,
  error,
  initialResult,
  currentMeta,
  modelLabel,
  showCitations,
  chatTurns,
  pendingFollowUpText,
  followUpDraft,
  onRetryInitial,
  onOpenSettings,
  onRetryFollowUp,
}: Props) {
  return (
    <>
      {initialLoading && (
        <div className="aiAssistantLoading" role="status">
          <span className="aiAssistantSpinner" aria-hidden="true" />
          <span>
            AI
            正在分析本题，必要时会自动联网检索；通常需要几十秒到一两分钟，可随时点击「取消请求」。取消后不会保留未完成内容，服务端可能已产生用量。
          </span>
        </div>
      )}

      {!loading && !error && !initialResult && (
        <div className="aiAssistantIdleState" role="status">
          <SparklesIcon size={18} />
          <p>切换到「{mode === 'mistake' ? '错因归纳' : '本题讲解'}」不会自动消耗 API 额度。</p>
          <button type="button" className="btn sm primary" onClick={onRetryInitial}>
            开始生成{mode === 'mistake' ? '错因归纳' : '本题讲解'}
          </button>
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
            <button type="button" className="btn sm soft" onClick={onRetryInitial}>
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
            <UsageLabel usage={currentMeta?.usage} />
          </div>
          <MarkdownContent text={initialResult} className="aiAssistantResultText" headingOffset={2} />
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
              <UsageLabel usage={turn.usage} />
            </div>
            <MarkdownContent text={turn.content} className="aiAssistantResultText" headingOffset={2} />
            {showCitations && <AiCitationList citations={turn.citations} />}
          </div>
        ),
      )}

      {followUpLoading && pendingFollowUpText && (
        <>
          <div className="aiAssistantUserMessage aiAssistantPendingMessage">{pendingFollowUpText}</div>
          <div className="aiAssistantLoading" role="status">
            <span className="aiAssistantSpinner" aria-hidden="true" />
            <span>
              AI
              正在思考你的追问，必要时会自动联网检索；可点击「取消请求」中止（不保留未完成内容，服务端可能已产生用量）。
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
              onClick={onRetryFollowUp}
            >
              重试追问
            </button>
          </div>
        </div>
      )}
    </>
  )
}
