interface FocusTarget {
  focus?: (options?: FocusOptions) => void
  isConnected?: boolean
}

function getRestorableActiveElement(): FocusTarget | null {
  if (typeof document === 'undefined' || !document) return null
  const active = (document as Document).activeElement as unknown as FocusTarget | null
  if (!active || active === document.body || active === document.documentElement) return null
  if (typeof active.focus !== 'function') return null
  if (active.isConnected === false) return null
  return active
}

function restoreFocus(target: FocusTarget | null): void {
  if (!target || typeof target.focus !== 'function') return
  if (target.isConnected === false) return
  try {
    target.focus({ preventScroll: true })
  } catch {
    try {
      target.focus()
    } catch {
      // Focus restoration is best-effort only.
    }
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to legacy execCommand fallback for iOS Safari edge cases
  }

  let textarea: HTMLTextAreaElement | null = null
  const previousActive = getRestorableActiveElement()
  try {
    textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    if (textarea) {
      try {
        if (typeof textarea.remove === 'function') textarea.remove()
        else textarea.parentNode?.removeChild(textarea)
      } catch {
        // Ignore DOM cleanup failures.
      }
    }
    restoreFocus(previousActive)
  }
}
