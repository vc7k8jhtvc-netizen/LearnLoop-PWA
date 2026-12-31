#!/usr/bin/env node
// Resolve whether the Deploy workflow should build/deploy the release commit produced by
// Auto Version Bump. Deployment lookups are sorted explicitly by created_at so the decision
// does not depend on GitHub API ordering. Pure decision logic is exported for unit tests.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USER_AGENT = 'LearnLoop-ResolveDeploy/1.0'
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

const createdMs = (item) => {
  const parsed = Date.parse(item?.created_at ?? '')
  return Number.isFinite(parsed) ? parsed : null
}

const idNumber = (item) => {
  const value = Number(item?.id)
  return Number.isFinite(value) ? value : 0
}

/** Sort GitHub API objects newest first by created_at, then numeric id (descending). */
export function sortByCreatedAtDesc(items) {
  return [...(items ?? [])].sort((a, b) => {
    const ta = createdMs(a)
    const tb = createdMs(b)
    if (ta != null && tb != null && ta !== tb) return tb - ta
    if (ta != null && tb == null) return -1
    if (ta == null && tb != null) return 1
    return idNumber(b) - idNumber(a)
  })
}

async function githubJson(fetchImpl, url, token) {
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`GitHub API ${response.status}: ${text.slice(0, 160)}`)
  }
  return response.json()
}

/**
 * Decide whether the release commit should be built and deployed.
 * - New version bumps always proceed.
 * - Unchanged versions skip only when this exact commit is the latest successfully deployed
 *   GitHub Pages deployment; otherwise a rerun after an interrupted deploy still proceeds.
 * - Deployment API failures fail open (proceed with deployment) rather than silently skipping.
 */
export async function resolveDeployDecision({
  releaseSha,
  releaseChanged,
  repo,
  token,
  fetchImpl = fetch,
  log = null,
  env = process.env,
}) {
  const sha = validateReleaseSha(releaseSha)
  const changed = typeof releaseChanged === 'boolean' ? releaseChanged : parseReleaseChanged(releaseChanged)
  const notices = []
  const warnings = []
  const emit = (line) => {
    if (log) log(line)
  }

  if (changed) {
    const message = `Release commit ${sha} includes a version bump; continuing with build and deployment.`
    notices.push(message)
    emit(`::notice::${message}`)
    return { sha, proceed: true, reason: 'changed', lastDeployedSha: null, message, notices, warnings }
  }

  const repository = repo || env.GITHUB_REPOSITORY
  const authToken = token || env.GITHUB_TOKEN || env.GH_TOKEN
  if (!repository || !authToken) {
    const message = `Cannot inspect GitHub Pages deployments (missing repository/token); proceeding with deployment of ${sha}.`
    warnings.push(message)
    emit(`::warning::${message}`)
    return { sha, proceed: true, reason: 'deployments-unavailable', lastDeployedSha: null, message, notices, warnings }
  }

  const base = `https://api.github.com/repos/${repository}`
  let deployments
  try {
    deployments = await githubJson(fetchImpl, `${base}/deployments?environment=github-pages&per_page=30`, authToken)
  } catch (error) {
    const message = `Unable to list GitHub Pages deployments (${error?.message || error}); proceeding with deployment of ${sha}.`
    warnings.push(message)
    emit(`::warning::${message}`)
    return { sha, proceed: true, reason: 'deployments-unavailable', lastDeployedSha: null, message, notices, warnings }
  }

  let lastDeployedSha = null
  for (const deployment of sortByCreatedAtDesc(Array.isArray(deployments) ? deployments : [])) {
    const deployId = deployment?.id
    if (deployId == null) continue
    let statuses
    try {
      statuses = await githubJson(
        fetchImpl,
        `${base}/deployments/${encodeURIComponent(String(deployId))}/statuses?per_page=30`,
        authToken,
      )
    } catch (error) {
      warnings.push(`Unable to read statuses for deployment ${deployId}: ${error?.message || error}`)
      continue
    }
    const latestStatus = sortByCreatedAtDesc(Array.isArray(statuses) ? statuses : [])[0]
    if (latestStatus?.state === 'success') {
      lastDeployedSha = typeof deployment.sha === 'string' ? deployment.sha : null
      break
    }
  }

  if (lastDeployedSha === sha) {
    const message = `Commit ${sha} is already deployed to GitHub Pages; skipping build and deployment.`
    notices.push(message)
    emit(`::notice::${message}`)
    return { sha, proceed: false, reason: 'already-deployed', lastDeployedSha, message, notices, warnings }
  }

  const message = `No new version bump, but ${sha} has not been deployed successfully yet; continuing with build and deployment.`
  notices.push(message)
  emit(`::notice::${message}`)
  return { sha, proceed: true, reason: 'not-deployed', lastDeployedSha, message, notices, warnings }
}

function parseCliArgs(argv) {
  const args = { sha: null, changed: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sha' && argv[i + 1]) args.sha = argv[++i]
    else if (argv[i] === '--changed' && argv[i + 1]) args.changed = argv[++i]
  }
  return args
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const releaseSha = args.sha ?? process.env.RELEASE_SHA
  const releaseChanged = args.changed ?? process.env.RELEASE_CHANGED ?? 'true'
  const decision = await resolveDeployDecision({
    releaseSha,
    releaseChanged: parseReleaseChanged(releaseChanged),
    repo: process.env.GITHUB_REPOSITORY,
    token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
    log: console.log,
  })
  const output = `sha=${decision.sha}\nproceed=${decision.proceed}\n`
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output, 'utf8')
  else process.stdout.write(output)
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
