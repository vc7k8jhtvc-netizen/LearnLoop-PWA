import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  confirmUnsavedFormLeave,
  hasUnsavedFormGuard,
  installUnsavedClickGuard,
  resetUnsavedFormGuardsForTests,
} from '../lib/unsavedFormGuard'

describe('installUnsavedClickGuard', () => {
  const originalDocument = (globalThis as { document?: unknown }).document
  const originalWindow = (globalThis as { window?: unknown }).window
  const originalElement = (globalThis as { Element?: unknown }).Element

  afterEach(() => {
    resetUnsavedFormGuardsForTests()
    ;(globalThis as { document?: unknown }).document = originalDocument
    ;(globalThis as { window?: unknown }).window = originalWindow
    ;(globalThis as { Element?: unknown }).Element = originalElement
  })

  function setup(confirmResult: boolean) {
    class FakeElement {
      dialog = false
      navGuard = false
      anchor = false
      download = false
      targetBlank = false
      insideRoot = false
      closest(selector: string) {
        if (selector.includes('dialog')) return this.dialog ? this : null
        if (selector.includes('data-nav-guard')) {
          if (this.navGuard) return this
          if (this.anchor && !this.download && !this.targetBlank) return this
          return null
        }
        return null
      }
    }
    const listeners = new Map<string, (event: unknown) => void>()
    const root = {
      contains: (target: unknown) => (target as { insideRoot?: boolean }).insideRoot === true,
    } as unknown as Element
    ;(globalThis as { Element?: unknown }).Element = FakeElement
    ;(globalThis as { document?: unknown }).document = {
      addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
      removeEventListener: (type: string) => listeners.delete(type),
    }
    const confirm = vi.fn(() => confirmResult)
    ;(globalThis as { window?: unknown }).window = { confirm }
    const cleanup = installUnsavedClickGuard(
      () => true,
      () => root,
    )
    const click = (target: FakeElement, opts?: { isTrusted?: boolean }) => {
      const event = {
        target,
        isTrusted: opts?.isTrusted ?? true,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }
      listeners.get('click')?.(event)
      return event
    }
    return { cleanup, confirm, click, FakeElement }
  }

  it('is a no-op without document', () => {
    ;(globalThis as { document?: unknown }).document = undefined
    expect(() =>
      installUnsavedClickGuard(
        () => true,
        () => null,
      )(),
    ).not.toThrow()
  })

  it('asks before leaving when dirty and cancels navigation on decline', () => {
    const { click, confirm, cleanup, FakeElement } = setup(false)
    const target = new FakeElement()
    target.navGuard = true
    const event = click(target)
    expect(confirm).toHaveBeenCalledWith('当前有未保存的修改，确定离开吗？')
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
    cleanup()
  })

  it('allows navigation when the user confirms', () => {
    const { click, confirm, cleanup, FakeElement } = setup(true)
    const target = new FakeElement()
    target.anchor = true
    const event = click(target)
    expect(confirm).toHaveBeenCalled()
    expect(event.preventDefault).not.toHaveBeenCalled()
    cleanup()
  })

  it('ignores clicks inside the owning card, non-navigation controls and dialogs', () => {
    const { click, confirm, cleanup, FakeElement } = setup(false)
    const inside = new FakeElement()
    inside.navGuard = true
    inside.insideRoot = true
    click(inside)

    // Same-page actions such as the theme toggle are plain buttons without nav markers.
    const samePage = new FakeElement()
    click(samePage)

    const inDialog = new FakeElement()
    inDialog.navGuard = true
    inDialog.dialog = true
    click(inDialog)

    expect(confirm).not.toHaveBeenCalled()
    cleanup()
  })

  it('ignores download links, programmatic clicks and new-tab links', () => {
    const { click, confirm, cleanup, FakeElement } = setup(false)
    const downloadLink = new FakeElement()
    downloadLink.anchor = true
    downloadLink.download = true
    click(downloadLink)

    const programmatic = new FakeElement()
    programmatic.navGuard = true
    click(programmatic, { isTrusted: false })

    const newTab = new FakeElement()
    newTab.anchor = true
    newTab.targetBlank = true
    click(newTab)

    expect(confirm).not.toHaveBeenCalled()
    cleanup()
  })

  it('registers dirty forms globally for history back confirmation and cleans up on unmount', () => {
    const { cleanup, confirm } = setup(false)
    expect(hasUnsavedFormGuard()).toBe(true)
    expect(confirmUnsavedFormLeave()).toBe(false)
    expect(confirm).toHaveBeenCalledWith('当前有未保存的修改，确定离开吗？')
    cleanup()
    expect(hasUnsavedFormGuard()).toBe(false)
    expect(confirmUnsavedFormLeave()).toBe(true)
  })
})
