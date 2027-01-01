export function validateReleaseSha(raw: unknown): string
export function parseReleaseChanged(raw: unknown): boolean
export interface DeployDecision {
  sha: string
  proceed: true
  releaseChanged: boolean
  reason: 'changed' | 'unchanged'
  message: string
}
export function resolveDeployDecision(options: {
  releaseSha: string
  releaseChanged: boolean | string
  log?: ((line: string) => void) | null
}): DeployDecision
