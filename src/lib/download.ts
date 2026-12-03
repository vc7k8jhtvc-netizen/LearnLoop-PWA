/**
 * Triggers a text or JSON file download with Safari/iOS-safe DOM attachment
 * and deferred Blob URL revocation so asynchronous reads are never aborted.
 */
export function downloadTextFile(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  downloadBlobFile(filename, new Blob([content], { type: mimeType }))
}

export function downloadBlobFile(filename: string, blob: Blob): void {
  const safeName =
    filename
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/^\.+/, '') || 'learnloop-export.txt'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = safeName
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  try {
    a.click()
  } finally {
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

export function downloadJsonFile(filename: string, content: string): void {
  downloadTextFile(filename, content, 'application/json;charset=utf-8')
}
