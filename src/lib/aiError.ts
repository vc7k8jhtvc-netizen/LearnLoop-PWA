export type AiRequestErrorCode =
  | 'not_configured'
  | 'invalid_config'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'insufficient_quota'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'http'
  | 'bad_response'
  | 'input_too_large'

export class AiRequestError extends Error {
  readonly code: AiRequestErrorCode
  readonly status?: number

  constructor(code: AiRequestErrorCode, message: string, status?: number) {
    super(message)
    this.name = 'AiRequestError'
    this.code = code
    this.status = status
  }
}
