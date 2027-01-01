#!/usr/bin/env node
// Resolve the verified commit handed from Auto Version Bump to Deploy. The release
// workflow already proved the candidate; this script only validates and forwards it.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SHA_RE = /^[0-9a-f]{40}$/

export function validateReleaseSha(raw) {
  const sha = String(raw ?? '').trim()
  if (!SHA_RE.test(sha)) {
    throw new Error(`Invalid release SHA: ${JSON.stringify(raw)} (expected 40 lowercase hex characters)`)
  }
  return sha
}

export function parseReleaseChanged(raw) {
  if (raw == null || raw === '') return true
  const value = String(raw).trim().toLowerCase()
  if (value === 'false') return false
  if (value === 'true') return true
  throw new Error(`Invalid release-changed value: ${JSON.stringify(raw)} (expected true or false)`)
}

/**
 * The verified candidate is always deployable. A no-bump run still deploys the
 * current main commit, which keeps interrupted or manually triggered deployments
 * recoverable without querying the Deployments API.
 */
export function resolveDeployDecision({ releaseSha, releaseChanged, log = null }) {
  const sha = validateReleaseSha(releaseSha)
  const changed = typeof releaseChanged === 'boolean' ? releaseChanged : parseReleaseChanged(releaseChanged)
  const message = changed
    ? `Release commit ${sha} includes a version bump; continuing with build and deployment.`
    : `Verified main commit ${sha} has no new version bump; continuing with build and deployment.`
  if (log) log(`::notice::${message}`)
  return {
    sha,
    proceed: true,
    releaseChanged: changed,
    reason: changed ? 'changed' : 'unchanged',
    message,
  }
}

function parseCliArgs(argv) {
  const args = { sha: null, changed: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sha' && argv[i + 1]) args.sha = argv[++i]
    else if (argv[i] === '--changed' && argv[i + 1]) args.changed = argv[++i]
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const decision = resolveDeployDecision({
    releaseSha: args.sha ?? process.env.RELEASE_SHA,
    releaseChanged: args.changed ?? process.env.RELEASE_CHANGED ?? 'true',
    log: console.log,
  })
  const output = `sha=${decision.sha}\nproceed=${decision.proceed}\nrelease_changed=${decision.releaseChanged}\n`
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output, 'utf8')
  else process.stdout.write(output)
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isMain) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
