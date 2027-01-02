import type { SettledItem, SettledRun, SubjectPack } from '../types'
import { isSettledItemPending } from './scoring'

export interface SettledRunAvailability {
  packLoaded: boolean
  items: readonly SettledItem[]
  pendingItems: readonly SettledItem[]
  pendingCount: number
  pendingScore: number
}

type SettledRunPack = Pick<SubjectPack, 'questions'>

/**
 * Resolves which persisted settled-run items are still actionable against the loaded question pack.
 * When the pack is unavailable, callers keep the stored pending fallback so offline/loading views stay stable.
 */
export function getSettledRunAvailability(
  run: Pick<SettledRun, 'questionIds' | 'items' | 'pendingCount'>,
  pack?: SettledRunPack | null,
): SettledRunAvailability {
  const packQuestions = pack && Array.isArray(pack.questions) ? pack.questions : null
  if (!packQuestions) {
    const pendingItems = run.items.filter((item) => isSettledItemPending(item))
    return {
      packLoaded: false,
      items: run.items,
      pendingItems,
      pendingCount: run.pendingCount ?? pendingItems.length,
      pendingScore: pendingItems.reduce((sum, item) => sum + item.maxScore, 0),
    }
  }

  const packQuestionIds = new Set(packQuestions.map((question) => question.id))
  const resolvableQuestionIds = new Set(run.questionIds.filter((id) => packQuestionIds.has(id)))
  const items = run.items.filter((item) => resolvableQuestionIds.has(item.questionId))
  const pendingItems = items.filter((item) => isSettledItemPending(item))
  return {
    packLoaded: true,
    items,
    pendingItems,
    pendingCount: pendingItems.length,
    pendingScore: pendingItems.reduce((sum, item) => sum + item.maxScore, 0),
  }
}
