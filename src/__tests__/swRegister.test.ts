import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getSwStatus,
  registerAppServiceWorker,
  resetSwStatusForTests,
  subscribeSwStatus,
  type SwStatus,
  type SwWorkerLike,
} from '../lib/swRegister'

describe('swRegister status and failure reporting', () => {
  beforeEach(() => {
    resetSwStatusForTests()
  })

  afterEach(() => {
    resetSwStatusForTests()
    vi.restoreAllMocks()
  })

  it('marks status as failed with reason and notifies listeners when register() rejects', async () => {
    const events: SwStatus[] = []
    const unsub = subscribeSwStatus((s) => events.push(s))

    const status = await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => {
          throw new Error('Blocked by browser policy')
        }),
      },
    })

    unsub()
    expect(status).toEqual({ state: 'failed', reason: 'Blocked by browser policy' })
    expect(getSwStatus()).toEqual(status)
    expect(events).toEqual([{ state: 'failed', reason: 'Blocked by browser policy' }])
  })

  it('marks status as failed if installing worker becomes redundant without an active worker', async () => {
    const listeners = new Map<string, () => void>()
    const installingWorker: SwWorkerLike = {
      state: 'installing',
      addEventListener: (type: string, fn: () => void) => {
        listeners.set(type, fn)
      },
    }

    const events: SwStatus[] = []
    const unsub = subscribeSwStatus((s) => events.push(s))

    const initial = await registerAppServiceWorker({
      container: {
        controller: null,
        register: vi.fn(async () => ({
          installing: installingWorker,
          active: null,
        })),
      },
    })

    expect(initial).toEqual({ state: 'registered' })

    installingWorker.state = 'redundant'
    listeners.get('statechange')?.()

    unsub()
    expect(getSwStatus().state).toBe('failed')
    expect(events.map((e) => e.state)).toEqual(['registered', 'failed'])
  })

  it('marks status as registered cleanly on success and unsupported when API is missing', async () => {
    const unsupported = await registerAppServiceWorker({ container: null })
    expect(unsupported.state).toBe('unsupported')

    resetSwStatusForTests()
    const registered = await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: {} })),
      },
    })
    expect(registered).toEqual({ state: 'registered' })
  })
})
