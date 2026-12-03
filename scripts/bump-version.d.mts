export type BumpLevel = 'none' | 'patch' | 'minor' | 'major'

export function parseSemver(version: string): { major: number; minor: number; patch: number }
export function bumpSemver(version: string, level: BumpLevel): string
export function classifyCommits(messages: readonly string[]): BumpLevel
export function readGitCommitsSinceLastRelease(rootDir?: string): string[]
export function syncVersionFiles(
  nextVersion: string,
  opts?: { rootDir?: string; dryRun?: boolean },
): {
  prevVersion: string
  nextVersion: string
  lockUpdated: boolean
}
export function checkVersionConsistency(rootDir?: string): string
