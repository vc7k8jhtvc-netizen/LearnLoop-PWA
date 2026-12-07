import { describe, expect, it, vi } from 'vitest'
import { persistProgressSnapshot } from '../hooks/useProgressPersistence'
import { createEmptyProgress } from '../lib/merge'
import type { SaveProgressResult } from '../lib/storage'
import type { SyncableProgress } from '../types'

function withNote(progress: SyncableProgress, id: number): SyncableProgress {
  return {
    ...progress,
    questionNotes: { ...progress.questionNotes, [id]: { canonicalId: id, text: String(id), updatedAt: id } },
  }
}

describe('persistProgressSnapshot', () => {
  it('keeps new edits when an in-flight save returns records from another tab', async () => {
    const initial = withNote(createEmptyProgress(), 1)
    const fromAnotherTab = withNote(initial, 2)
    let current = withNote(initial, 3)
    const save = vi
      .fn<(progress: SyncableProgress) => Promise<SaveProgressResult>>()
      .mockResolvedValueOnce({
        revision: 1,
        idbSaved: true,
        localSaved: true,
        mergedExternal: true,
        data: fromAnotherTab,
      })
      .mockResolvedValueOnce({ revision: 2, idbSaved: true, localSaved: true })
    const onReconciled = vi.fn()
    const onError = vi.fn()

    await persistProgressSnapshot(initial, {
      save,
      isCurrent: () => true,
      getProgress: () => current,
      adoptProgress: (next) => {
        current = next
      },
      onReconciled,
      onError,
    })

    expect(Object.keys(current.questionNotes)).toEqual(['1', '2', '3'])
    expect(save).toHaveBeenNthCalledWith(2, current)
    expect(onReconciled).toHaveBeenCalledWith(current)
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports a failed write while current and discards a late result after reset', async () => {
    const initial = withNote(createEmptyProgress(), 1)
    const error = new Error('storage unavailable')
    let currentEpoch = true
    const callbacks = {
      isCurrent: () => currentEpoch,
      getProgress: () => initial,
      adoptProgress: vi.fn(),
      onReconciled: vi.fn(),
      onError: vi.fn(),
      acknowledge: vi.fn(),
    }

    await persistProgressSnapshot(initial, {
      ...callbacks,
      save: async () => {
        throw error
      },
    })
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(error)

    await persistProgressSnapshot(initial, {
      ...callbacks,
      save: async () => {
        currentEpoch = false
        return { revision: 1, idbSaved: true, localSaved: true, mergedExternal: true, data: initial }
      },
    })
    expect(callbacks.adoptProgress).not.toHaveBeenCalled()
    expect(callbacks.acknowledge).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledTimes(1)
  })

  it('acknowledges revision without re-saving when external snapshot already subsumes local state', async () => {
    const initial = withNote(createEmptyProgress(), 1)
    const externalSubsuming = withNote(initial, 2)
    let adopted = initial
    const acknowledge = vi.fn()
    const onReconciled = vi.fn()
    const onError = vi.fn()
    const save = vi.fn<() => Promise<SaveProgressResult>>().mockResolvedValueOnce({
      revision: 7,
      idbSaved: true,
      localSaved: true,
      mergedExternal: true,
      data: externalSubsuming,
    })

    const saved = await persistProgressSnapshot(initial, {
      isCurrent: () => true,
      getProgress: () => adopted,
      adoptProgress: (next) => {
        adopted = next
      },
      onReconciled,
      onError,
      save,
      acknowledge,
    })

    expect(saved).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(7)
    expect(onReconciled).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(Object.keys(adopted.questionNotes)).toEqual(['1', '2'])
  })
})
