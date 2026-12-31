export function validateReleaseSha(raw: unknown): string
export function parseReleaseChanged(raw: unknown): boolean
export function sortByCreatedAtDesc<T extends { id?: number | string; created_at?: string }>(items: T[]): T[]
export interface DeployDecision {
  sha: string
  proceed: boolean
  reason: 'changed' | 'already-deployed' | 'not-deployed' | 'deployments-unavailable'
  lastDeployedSha: string | null
  message: string
  notices: string[]
  warnings: string[]
}
export function resolveDeployDecision(options: {
  releaseSha: string
  releaseChanged: boolean | string
  repo?: string
  token?: string
  fetchImpl?: typeof fetch
  log?: ((line: string) => void) | null
  env?: Record<string, string | undefined>
}): Promise<DeployDecision>
