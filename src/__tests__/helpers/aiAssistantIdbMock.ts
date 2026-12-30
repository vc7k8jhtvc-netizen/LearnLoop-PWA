import { vi } from 'vitest'

const mocks = vi.hoisted(() => ({ fakeIdb: new Map<string, unknown>() }))

vi.mock('../../lib/idbClient', async () => {
  const actual = await vi.importActual<typeof import('../../lib/idbClient')>('../../lib/idbClient')
  return {
    ...actual,
    hasIndexedDb: () => true,
    idbGetRaw: async (key: string) => mocks.fakeIdb.get(key),
    idbPutRaw: async (key: string, value: unknown) => {
      mocks.fakeIdb.set(key, value)
    },
    idbUpdateRaw: async (key: string, update: (current: unknown) => unknown) => {
      const current = mocks.fakeIdb.get(key)
      const next = update(current)
      if (next === current) return
      if (next === undefined) mocks.fakeIdb.delete(key)
      else mocks.fakeIdb.set(key, next)
    },
    idbDeleteRaw: async (key: string) => {
      mocks.fakeIdb.delete(key)
    },
  }
})

export const fakeIdb = mocks.fakeIdb
