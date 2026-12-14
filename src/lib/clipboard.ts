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
    textarea?.remove()
  }
}

/**
 * Initiates a ClipboardItem write synchronously inside user activation while resolving
 * the text asynchronously (iOS Safari preserves gesture activation across dynamic imports),
 * falling back to `copyTextToClipboard` where promise-backed ClipboardItem is unsupported.
 */
export async function copyAsyncTextToClipboard(textPromise: Promise<string>): Promise<boolean> {
  try {
    if (
      typeof ClipboardItem === 'function' &&
      typeof Blob === 'function' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function'
    ) {
      const blobPromise = textPromise.then((text) => new Blob([text], { type: 'text/plain' }))
      void blobPromise.catch(() => {})
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })])
      return true
    }
  } catch {
    // Fall through cleanly if promise-backed ClipboardItem is rejected or textPromise threw
  }

  try {
    const text = await textPromise
    return await copyTextToClipboard(text)
  } catch {
    return false
  }
}
