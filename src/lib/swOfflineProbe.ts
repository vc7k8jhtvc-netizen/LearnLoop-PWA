import { dataCacheName, isShellCacheName } from './cacheNames'
import { selectVisibleSubjects, type HiddenSubjectCodes } from './examFocus'
import { getManifestDataStamp, loadManifest } from './packLoader'

export async function hasOfflineData(hiddenSubjectCodes?: HiddenSubjectCodes): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof document === 'undefined') return false
  try {
    const manifest = await loadManifest()
    const stamp = getManifestDataStamp()
    if (!stamp) return false
    const cacheName = dataCacheName(stamp)
    if (!(await caches.has(cacheName))) return false
    const shellName = (await caches.keys())
      .slice()
      .reverse()
      .find((name) => isShellCacheName(name, stamp))
    if (!shellName) return false
    const shell = await caches.open(shellName)
    if (!(await shell.match(new URL('index.html', document.baseURI).href, { ignoreVary: true }))) return false
    const cache = await caches.open(cacheName)
    const paths = [
      'data/manifest.json',
      ...selectVisibleSubjects(manifest.subjects, hiddenSubjectCodes).flatMap(({ file, lectureFile }) =>
        lectureFile ? [file, lectureFile] : [file],
      ),
    ]
    const hits = await Promise.all(
      paths.map((path) => cache.match(new URL(path, document.baseURI).href, { ignoreVary: true })),
    )
    return hits.every(Boolean)
  } catch {
    return false
  }
}
