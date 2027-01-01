import { useCallback, useEffect, useRef } from 'preact/hooks'
import {
  AiRequestError,
  requestAiChat,
  type AiChatMessage,
  type AiChatOptions,
  type AiChatResult,
  type AiRequestErrorCode,
} from '../../lib/aiClient'
import { isAiConfigReady, loadAiConfig, type AiConfig } from '../../lib/aiConfig'

const NOT_CONFIGURED_MESSAGE = '尚未配置 AI 助手。请先在「设置 → AI 助手」填写模型名称与 API Key。'

export interface AiRequestFailure {
  message: string
  code?: AiRequestErrorCode
}

export interface PreparedAiRequest<TContext> {
  messages: readonly AiChatMessage[]
  options?: Omit<AiChatOptions, 'signal'>
  context: TContext
}

export interface RunAiRequestOptions<TContext> {
  key: string
  fallbackErrorMessage: string
  onStart?: () => void
  onConfigReady?: (config: AiConfig) => void
  prepare: (
    config: AiConfig,
    signal: AbortSignal,
  ) => PreparedAiRequest<TContext> | null | Promise<PreparedAiRequest<TContext> | null>
  onSuccess: (result: AiChatResult, context: TContext) => void
  onError: (failure: AiRequestFailure) => void
  onFinally?: () => void
  isCurrent?: () => boolean
}

function toFailure(err: unknown, fallbackMessage: string): AiRequestFailure {
  if (err instanceof AiRequestError) return { message: err.message, code: err.code }
  return { message: err instanceof Error ? err.message : fallbackMessage }
}

/**
 * Shared lifecycle for AI requests: config readiness, one active
 * AbortController per key, stale-result suppression, and error normalization.
 * Callers keep their own prompts, request options, and response handling.
 */
export function useAiRequest() {
  const seqRef = useRef<Record<string, number>>({})
  const abortRef = useRef<Record<string, AbortController | null>>({})

  const abort = useCallback((key: string) => {
    seqRef.current[key] = (seqRef.current[key] ?? 0) + 1
    const controller = abortRef.current[key]
    abortRef.current[key] = null
    controller?.abort()
  }, [])

  useEffect(() => {
    const seqSlots = seqRef.current
    const abortSlots = abortRef.current
    return () => {
      const keys = new Set([...Object.keys(seqSlots), ...Object.keys(abortSlots)])
      for (const key of keys) {
        seqSlots[key] = (seqSlots[key] ?? 0) + 1
        abortSlots[key]?.abort()
        abortSlots[key] = null
      }
    }
  }, [])

  const run = useCallback(async <TContext>(request: RunAiRequestOptions<TContext>): Promise<void> => {
    const { key } = request
    const seq = (seqRef.current[key] ?? 0) + 1
    seqRef.current[key] = seq
    abortRef.current[key]?.abort()
    const controller = new AbortController()
    abortRef.current[key] = controller
    const isCurrent = () => seqRef.current[key] === seq && !controller.signal.aborted && (request.isCurrent?.() ?? true)

    try {
      request.onStart?.()
      const config = await loadAiConfig()
      if (!isCurrent()) return
      if (!isAiConfigReady(config)) {
        request.onError({ message: NOT_CONFIGURED_MESSAGE, code: 'not_configured' })
        return
      }
      request.onConfigReady?.(config)
      const prepared = await request.prepare(config, controller.signal)
      if (!prepared || !isCurrent()) return
      const result = await requestAiChat(config, prepared.messages, {
        ...prepared.options,
        signal: controller.signal,
      })
      if (!isCurrent()) return
      request.onSuccess(result, prepared.context)
    } catch (err) {
      if (!isCurrent()) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      request.onError(toFailure(err, request.fallbackErrorMessage))
    } finally {
      if (seqRef.current[key] === seq) {
        if (abortRef.current[key] === controller) abortRef.current[key] = null
        request.onFinally?.()
      }
    }
  }, [])

  return { run, abort }
}
