import type { SettledRun } from '../../types'
import { isSettledItemAnswered, isSettledItemPending } from '../scoring'
import type { HistorySummaryMetrics, HistorySummaryRunPoint } from './types'

/**
 * Computes high-level overview and instrument gauge metrics for settled runs.
 */
export function buildHistorySummary(runs: readonly SettledRun[]): HistorySummaryMetrics {
  const sorted = [...runs].sort((a, b) => {
    if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
    if (a.id === b.id) return 0
    return a.id < b.id ? -1 : 1
  })

  let gradedRunCount = 0
  let pendingRunCount = 0
  let passedCount = 0
  let totalAnswered = 0
  let correctItems = 0
  let omissionItems = 0
  let wrongItems = 0
  let pendingAnsweredItems = 0
  let earnedSum = 0
  let maxSum = 0
  const allRunPoints: HistorySummaryRunPoint[] = []

  for (const r of sorted) {
    let runPending = 0
    let runGradedScore = 0
    let runGradedMax = 0
    for (const it of r.items) {
      if (isSettledItemPending(it)) {
        runPending += 1
        if ((it.textAnswer ?? '').trim().length > 0) {
          totalAnswered += 1
          pendingAnsweredItems += 1
        }
      } else {
        if (isSettledItemAnswered(it)) {
          totalAnswered += 1
          if (it.outcome === 'correct') correctItems += 1
          else if (it.outcome === 'omission') omissionItems += 1
          else wrongItems += 1
        }
        runGradedScore += it.earnedScore
        runGradedMax += it.maxScore
        earnedSum += it.earnedScore
        maxSum += it.maxScore
      }
    }

    if (runPending > 0) pendingRunCount += 1
    const isGradedRun = runPending === 0 && r.maxScore > 0
    if (isGradedRun) gradedRunCount += 1
    const passed = isGradedRun && r.totalScore / r.maxScore >= 0.6
    if (passed) passedCount += 1

    const denom = runPending > 0 ? runGradedMax : r.maxScore
    const numer = runPending > 0 ? runGradedScore : r.totalScore
    const pct = denom > 0 ? Math.max(0, Math.min(100, Math.round((numer / denom) * 100))) : null
    allRunPoints.push({
      id: r.id,
      title: r.title,
      pct,
      passed,
      pending: runPending > 0,
    })
  }

  const recentRuns = allRunPoints.slice(-8)
  const hasGradedScore = maxSum > 0
  const avgPct = hasGradedScore ? Math.max(0, Math.min(100, Math.round((earnedSum / maxSum) * 100))) : 0
  const passRatePct = gradedRunCount > 0 ? Math.round((passedCount / gradedRunCount) * 100) : null
  const gradedAnswered = correctItems + omissionItems + wrongItems
  const correctRatePct = gradedAnswered > 0 ? Math.round((correctItems / gradedAnswered) * 100) : null
  const avgQuestionsPerRun = sorted.length > 0 ? Math.round((totalAnswered / sorted.length) * 10) / 10 : 0

  return {
    count: sorted.length,
    gradedRunCount,
    pendingRunCount,
    passedCount,
    passRatePct,
    totalAnswered,
    correctItems,
    omissionItems,
    wrongItems,
    pendingAnsweredItems,
    correctRatePct,
    avgQuestionsPerRun,
    hasGradedScore,
    avgPct,
    recentRuns,
  }
}
