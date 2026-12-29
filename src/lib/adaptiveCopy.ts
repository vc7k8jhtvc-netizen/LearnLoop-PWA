import type { KnowledgePointAdaptiveStat } from '../types'
import { SAME_QUESTION_COOLDOWN_MS, type AdaptiveReviewSelection } from './adaptiveCore'

function formatCooldownRemaining(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000))
  if (totalMinutes < 60) return `约 ${totalMinutes} 分钟后`
  const hours = Math.ceil(ms / (60 * 60 * 1000))
  return `约 ${hours} 小时后`
}

export function adaptiveReviewEmptyHint(review: AdaptiveReviewSelection): string | undefined {
  if (review.questions.length > 0) return undefined
  if (review.weakKpCount + review.dueKpCount > 0) {
    if (review.cooldownRemainingMs !== undefined) {
      const waitLabel = formatCooldownRemaining(review.cooldownRemainingMs)
      if (review.cooldownSameBeijingDay === false) {
        return `今日温故暂无任务：待修复/到期考点仍在 24 小时冷却期内，${waitLabel}可再次巩固`
      }
      return `今日温故暂无任务：待修复/到期考点冷却结束后可再次巩固（${waitLabel}）`
    }
    return '今日温故暂无任务：待修复/到期考点今日已练过，冷却结束后明日再来巩固'
  }
  if (review.insufficientData) return '今日温故暂无任务：先完成一组练习，薄弱和到期考点会在这里安排复习'
  return '今日温故暂无任务：目前没有待修复或到期的考点'
}

export function adaptiveStatLabel(stat: KnowledgePointAdaptiveStat | undefined): string {
  if (!stat || stat.attemptCount === 0) return '未练'
  if (stat.status === 'weak') return '待修复'
  if (stat.status === 'due') return '待复习'
  if (stat.status === 'insufficient') return '证据不足'
  return '维护中'
}

/**
 * Returns the earliest future timestamp at which a KP becomes due for review
 * or a question exits the cooldown window, or null if none are scheduled.
 */
export function findNextAdaptiveRefreshAt(
  stats: Map<number, KnowledgePointAdaptiveStat>,
  nowMs: number,
): number | null {
  let earliest: number | null = null
  const consider = (ts: number | undefined) => {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= nowMs) return
    if (earliest === null || ts < earliest) earliest = ts
  }
  for (const stat of stats.values()) {
    consider(stat.nextReviewAt)
    if (stat.status !== 'weak' && !stat.isDue) continue
    for (const seenAt of Object.values(stat.lastSeenAtByQuestion)) {
      if (typeof seenAt === 'number' && Number.isFinite(seenAt) && seenAt >= 0) {
        consider(seenAt + SAME_QUESTION_COOLDOWN_MS)
      }
    }
  }
  return earliest
}
