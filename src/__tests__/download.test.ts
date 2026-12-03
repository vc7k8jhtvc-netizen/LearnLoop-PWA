import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadJsonFile, downloadTextFile } from '../lib/download'

describe('download helpers', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sanitizes filenames, triggers anchor click, cleans up DOM, and revokes Blob URL after 30s', () => {
    vi.useFakeTimers()
    const click = vi.fn()
    const remove = vi.fn()
    const anchor = {
      href: '',
      download: '',
      rel: '',
      style: { display: '' },
      click,
      remove,
    }
    const appendChild = vi.fn()
    const createObjectURL = vi.fn(() => 'blob:learnloop-test')
    const revokeObjectURL = vi.fn()

    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
      body: { appendChild },
    })
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL)

    downloadTextFile('  ..bad/name:*?.txt  ', 'hello world')

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(anchor.href).toBe('blob:learnloop-test')
    expect(anchor.download).toBe('bad_name___.txt')
    expect(anchor.rel).toBe('noopener')
    expect(appendChild).toHaveBeenCalledWith(anchor)
    expect(click).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()

    vi.advanceTimersByTime(30_000)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:learnloop-test')
  })

  it('falls back to default filename when sanitized name is empty and supports JSON MIME', () => {
    vi.useFakeTimers()
    const anchor = {
      href: '',
      download: '',
      rel: '',
      style: { display: '' },
      click: vi.fn(),
      remove: vi.fn(),
    }
    let capturedBlob: Blob | null = null
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
      body: { appendChild: vi.fn() },
    })
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      capturedBlob = blob as Blob
      return 'blob:json-test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    downloadJsonFile('...', '{"ok":true}')

    expect(anchor.download).toBe('learnloop-export.txt')
    expect((capturedBlob as Blob | null)?.type).toBe('application/json;charset=utf-8')
  })
})
