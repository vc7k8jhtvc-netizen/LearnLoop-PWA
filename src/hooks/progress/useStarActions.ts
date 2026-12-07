import { useCallback } from 'preact/hooks'
import { type UseProgressActionsOptions, getOwnRecord } from './shared'

type StarActionDeps = Pick<UseProgressActionsOptions, 'commitProgress' | 'notify'>

/**
 * Handlers for starring/unstarring canonical questions and lecture norm tables
 * with monotonic LWW timestamps for CRDT cloud sync.
 */
export function useStarActions({ commitProgress, notify }: StarActionDeps) {
  const handleToggleStar = useCallback(
    (canonicalId: number) => {
      const now = Date.now()
      let nextStarred = true
      commitProgress((prev) => {
        const key = String(canonicalId)
        const current = getOwnRecord(prev.starredQuestions, key)
        const editedAt = Math.max(now, (current?.updatedAt ?? 0) + 1)
        nextStarred = !current?.starred
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          starredQuestions: {
            ...(prev.starredQuestions ?? {}),
            [key]: { canonicalId, starred: nextStarred, updatedAt: editedAt },
          },
        }
      })
      notify(nextStarred ? '已收藏到题库收藏夹' : '已取消收藏', 'info')
    },
    [commitProgress, notify],
  )

  const handleToggleStarTable = useCallback(
    (tableId: string) => {
      const trimmed = tableId.trim()
      if (!trimmed) return
      const now = Date.now()
      let nextStarred = true
      commitProgress((prev) => {
        const current = getOwnRecord(prev.starredTables, trimmed)
        const editedAt = Math.max(now, (current?.updatedAt ?? 0) + 1)
        nextStarred = !current?.starred
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          starredTables: {
            ...(prev.starredTables ?? {}),
            [trimmed]: { tableId: trimmed, starred: nextStarred, updatedAt: editedAt },
          },
        }
      })
      notify(nextStarred ? '已收藏规范条文表' : '已取消收藏规范条文表', 'info')
    },
    [commitProgress, notify],
  )

  return {
    handleToggleStar,
    handleToggleStarTable,
  }
}
