/**
 * Triggers a JSON file download with Safari/iOS-safe DOM attachment
 * and deferred Blob URL revocation so asynchronous reads are never aborted.
 */
export function downloadJsonFile(filename: string, content: string): void {
  const safeName =
    filename
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/^\.+/, '') || 'learnloop-export.json'
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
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
