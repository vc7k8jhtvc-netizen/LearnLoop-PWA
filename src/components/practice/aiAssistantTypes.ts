import type { AiCitation, AiRequestErrorCode } from '../../lib/aiClient'

export type AiAssistantMode = 'explain' | 'mistake'

export interface ModeError {
  message: string
  code?: AiRequestErrorCode
  stage: 'initial' | 'follow-up'
}

export interface AssistantResponseUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
}

export interface AssistantResponseMeta {
  citations?: AiCitation[]
  serverToolCalls?: unknown[]
  serverToolCallsOmitted?: boolean
  webSearchUsed?: boolean
  usage?: AssistantResponseUsage
}

export interface ChatTurn extends AssistantResponseMeta {
  id: number
  role: 'user' | 'assistant'
  content: string
}

export interface PendingFollowUp {
  mode: AiAssistantMode
  text: string
}
