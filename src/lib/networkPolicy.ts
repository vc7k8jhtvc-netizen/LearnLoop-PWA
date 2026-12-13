/**
 * Determines whether background bulk precaching (unused subject packs, lecture packs,
 * and offline question media) should run automatically on the current connection.
 */
export function shouldAutoPrecacheBulkAssets(): boolean {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          connection?: { saveData?: boolean; type?: string; effectiveType?: string }
        })
      : undefined
  const connection = nav?.connection
  const mobileUserAgent = typeof nav?.userAgent === 'string' && /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)

  if (!connection) return !mobileUserAgent
  if (connection.saveData) return false
  if (connection.type === 'cellular' || connection.type === 'none') return false
  if (
    connection.effectiveType === 'slow-2g' ||
    connection.effectiveType === '2g' ||
    connection.effectiveType === '3g'
  ) {
    return false
  }
  return true
}
