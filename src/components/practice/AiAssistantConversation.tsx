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
            {modelLabel.startsWith('DeepSeek')
              ? 'AI 正在分析本题，必要时会自动联网检索，通常需要几秒到数十秒…'
              : 'AI 正在分析本题，通常需要几秒到数十秒…'}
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
              {modelLabel.startsWith('DeepSeek')
                ? 'AI 正在思考你的追问，必要时会自动联网检索…'
                : 'AI 正在思考你的追问…'}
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
