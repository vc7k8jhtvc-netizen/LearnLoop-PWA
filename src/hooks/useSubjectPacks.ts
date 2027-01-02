import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { type HiddenSubjectCodes, isSubjectEntryVisible, selectVisibleSubjects } from '../lib/examFocus'
import { clearPackCache, loadManifest, loadSubjectPack } from '../lib/packLoader'
import { shouldAutoPrecacheBulkAssets } from '../lib/networkPolicy'
import {
  getSwStatus,
  hasInstallingServiceWorker,
  registerAppServiceWorker,
  setSwHiddenSubjectCodes,
  subscribeSwStatus,
} from '../lib/swRegister'
import type { ManifestSubject, PackManifest, SubjectPack } from '../types'

export interface SubjectPackDirectoryState {
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  loadingSubjects: Record<string, boolean>
  packErrors: Record<string, string>
  loadingManifest: boolean
  initError: string | null
  loadSubjects: (codes: readonly string[]) => void
  retrySubjects: (codes: readonly string[]) => void
}

const EMPTY_SUBJECT_PACK_DIRECTORY: SubjectPackDirectoryState = {
  subjects: [],
  packs: {},
  loadingSubjects: {},
  packErrors: {},
  loadingManifest: false,
  initError: null,
  loadSubjects: () => {},
  retrySubjects: () => {},
}

let subjectPackDirectory: SubjectPackDirectoryState = EMPTY_SUBJECT_PACK_DIRECTORY
const subjectPackDirectoryListeners = new Set<() => void>()

function publishSubjectPackDirectory(next: SubjectPackDirectoryState): void {
  const prev = subjectPackDirectory
  if (
    prev.subjects === next.subjects &&
    prev.packs === next.packs &&
    prev.loadingSubjects === next.loadingSubjects &&
    prev.packErrors === next.packErrors &&
    prev.loadingManifest === next.loadingManifest &&
    prev.initError === next.initError &&
    prev.loadSubjects === next.loadSubjects &&
    prev.retrySubjects === next.retrySubjects
  ) {
    return
  }
  subjectPackDirectory = next
  for (const listener of Array.from(subjectPackDirectoryListeners)) listener()
}

export function getSubjectPackDirectoryState(): SubjectPackDirectoryState {
  return subjectPackDirectory
}

export function subscribeSubjectPackDirectory(listener: () => void): () => void {
  subjectPackDirectoryListeners.add(listener)
  return () => {
    subjectPackDirectoryListeners.delete(listener)
  }
}

/** Lightweight view of App-level subject pack loading shared with search/export surfaces. */
export function useSubjectPackDirectoryState(): SubjectPackDirectoryState {
  const [state, setState] = useState(() => subjectPackDirectory)
  useEffect(() => {
    setState(subjectPackDirectory)
    return subscribeSubjectPackDirectory(() => setState(subjectPackDirectory))
  }, [])
  return state
}

export function resetSubjectPackDirectoryForTests(): void {
  subjectPackDirectory = EMPTY_SUBJECT_PACK_DIRECTORY
  for (const listener of Array.from(subjectPackDirectoryListeners)) listener()
}

export interface UseSubjectPacksOptions {
  currentSubjectCodeRef: MutableRef<string>
  setCurrentSubjectCode: (code: string) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
  hiddenSubjectCodes?: HiddenSubjectCodes
  /** Wait for local settings hydration so restored subject/hidden preferences are authoritative. */
  hydrationReady?: boolean
}

/**
 * Manages subject manifest loading, active-subject-first pack hydration,
 * Service Worker precache coordination, idle background loading, and deadlock-safe retries.
 */
export function useSubjectPacks({
  currentSubjectCodeRef,
  setCurrentSubjectCode,
  notify,
  hiddenSubjectCodes,
  hydrationReady = true,
}: UseSubjectPacksOptions) {
  const [subjects, setSubjects] = useState<ManifestSubject[]>([])
  const [packs, setPacks] = useState<Record<string, SubjectPack>>({})
  const [loadingManifest, setLoadingManifest] = useState(true)
  const [loadingSubjects, setLoadingSubjects] = useState<Record<string, boolean>>({})
  const [initError, setInitError] = useState<string | null>(null)
  const [packErrors, setPackErrors] = useState<Record<string, string>>({})
  const [retryNonce, setRetryNonce] = useState(0)

  const swTriggeredRef = useRef(false)
  const nextTokenRef = useRef(0)
  const loadTokenRef = useRef<Record<string, number>>({})
  const packsRef = useRef(packs)
  packsRef.current = packs
  const loadingSubjectsRef = useRef(loadingSubjects)
  loadingSubjectsRef.current = loadingSubjects
  const hiddenSubjectCodesRef = useRef<HiddenSubjectCodes | undefined>(hiddenSubjectCodes)
  hiddenSubjectCodesRef.current = hiddenSubjectCodes

  const loadSingleSubject = useCallback(
    async (
      subject: ManifestSubject,
      opts?: { silentError?: boolean; isMounted?: () => boolean },
    ): Promise<SubjectPack | null> => {
      const existing = packsRef.current[subject.code]
      if (existing) return existing
      if (loadingSubjectsRef.current[subject.code]) return null

      const token = ++nextTokenRef.current
      loadTokenRef.current[subject.code] = token
      loadingSubjectsRef.current = { ...loadingSubjectsRef.current, [subject.code]: true }
      setLoadingSubjects(loadingSubjectsRef.current)
      setPackErrors((prev) => {
        if (!(subject.code in prev)) return prev
        const next = { ...prev }
        delete next[subject.code]
        return next
      })

      try {
        const pack = await loadSubjectPack(subject.file, subject)
        if (loadTokenRef.current[subject.code] !== token || (opts?.isMounted && !opts.isMounted())) {
          return null
        }
        packsRef.current = { ...packsRef.current, [subject.code]: pack }
        setPacks((prev) => ({ ...prev, [subject.code]: pack }))
        return pack
      } catch (err) {
        if (loadTokenRef.current[subject.code] !== token || (opts?.isMounted && !opts.isMounted())) {
          return null
        }
        const msg = err instanceof Error ? err.message : `离线题库（${subject.shortName}）加载失败`

        setPackErrors((prev) => ({ ...prev, [subject.code]: msg }))
        if (!opts?.silentError && currentSubjectCodeRef.current === subject.code) {
          notify(msg, 'error')
        }
        return null
      } finally {
        if (loadTokenRef.current[subject.code] === token) {
          const next = { ...loadingSubjectsRef.current }
          delete next[subject.code]
          loadingSubjectsRef.current = next
          setLoadingSubjects(next)
        }
      }
    },
    [currentSubjectCodeRef, notify],
  )

  useEffect(() => {
    if (!hydrationReady) return
    let cancelled = false
    let idleKind: 'idle' | 'timeout' | null = null
    let idleId: number | null = null
    let extraDelayId: number | null = null
    let cancelSwWait: (() => void) | null = null

    const waitForSwReadyOrFail = async (): Promise<void> => {
      if (!import.meta.env.PROD) return
      if (!swTriggeredRef.current) {
        swTriggeredRef.current = true
        await registerAppServiceWorker()
      }
      const status = getSwStatus()
      if (status.state !== 'registered' && status.state !== 'preparing') return
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
      if (navigator.serviceWorker.controller) return
      await new Promise<void>((resolve) => {
        let done = false
        const sw = navigator.serviceWorker
        const finish = () => {
          if (done) return
          done = true
          if (cancelSwWait === finish) cancelSwWait = null
          window.clearTimeout(timer)
          sw.removeEventListener('controllerchange', onControllerChange)
          unsub()
          resolve()
        }
        cancelSwWait = finish
        if (cancelled) {
          finish()
          return
        }
        const onControllerChange = () => {
          if (sw.controller) finish()
        }
        const timer = window.setTimeout(finish, 4000)
        const unsub = subscribeSwStatus((s) => {
          if (s.state === 'failed' || s.state === 'unsupported') finish()
        })
        sw.addEventListener('controllerchange', onControllerChange)
        sw.ready.then(() => {
          if (sw.controller) finish()
        }, finish)
      })
    }

    const scheduleIdle = (task: () => void) => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      }
      if (typeof win.requestIdleCallback === 'function') {
        idleKind = 'idle'
        idleId = win.requestIdleCallback(task, { timeout: 2500 })
      } else {
        idleKind = 'timeout'
        idleId = window.setTimeout(task, 1200)
      }
    }

    async function loadPacks() {
      let manifest: PackManifest
      let primarySubject: ManifestSubject | undefined

      try {
        setInitError(null)
        setPackErrors({})
        setLoadingManifest(true)
        manifest = await loadManifest()
        if (cancelled) return
        setSubjects(manifest.subjects)
        const activeCode = currentSubjectCodeRef.current
        const firstCode = manifest.subjects[0]?.code ?? 'fire_technical'
        const resolvedCode = manifest.subjects.some((s) => s.code === activeCode) ? activeCode : firstCode
        currentSubjectCodeRef.current = resolvedCode
        setCurrentSubjectCode(resolvedCode)
        primarySubject = manifest.subjects.find((s) => s.code === resolvedCode) ?? manifest.subjects[0]
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '题库索引加载失败'
          setInitError(msg)
          setLoadingManifest(false)
          notify(msg, 'error')
        }
        await waitForSwReadyOrFail()
        return
      }

      if (primarySubject) {
        const primaryPromise = loadSingleSubject(primarySubject, { isMounted: () => !cancelled })
        setLoadingManifest(false)
        await primaryPromise
      } else {
        setLoadingManifest(false)
      }

      if (cancelled) return

      await waitForSwReadyOrFail()
      if (cancelled || !manifest) return

      // Warm remaining visible subjects in the background; subjects hidden in settings
      // stay available for on-demand history/practice loading without being prefetched.
      const remaining = manifest.subjects.filter((s) => s.code !== primarySubject?.code)
      if (remaining.length === 0 || !shouldAutoPrecacheBulkAssets()) return

      let shouldDelayForInstallingSw = false
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !navigator.serviceWorker.controller) {
        if (hasInstallingServiceWorker()) {
          shouldDelayForInstallingSw = true
        } else if (typeof navigator.serviceWorker.getRegistration === 'function') {
          try {
            const reg = await navigator.serviceWorker.getRegistration()
            shouldDelayForInstallingSw = Boolean(reg?.installing)
          } catch {
            shouldDelayForInstallingSw = false
          }
        }
      }
      if (cancelled) return

      const startIdleLoad = () => {
        if (cancelled) return
        scheduleIdle(() => {
          if (cancelled) return
          // Read the latest hidden-subject setting: hydration may complete after manifest load.
          const visibleRemaining = remaining.filter((s) => isSubjectEntryVisible(s.code, hiddenSubjectCodesRef.current))
          if (visibleRemaining.length === 0) return
          void Promise.all(
            visibleRemaining.map((s) => loadSingleSubject(s, { silentError: true, isMounted: () => !cancelled })),
          )
        })
      }

      if (shouldDelayForInstallingSw) {
        extraDelayId = window.setTimeout(startIdleLoad, 2500)
      } else {
        startIdleLoad()
      }
    }

    void loadPacks()
    return () => {
      cancelled = true
      cancelSwWait?.()
      if (extraDelayId !== null) {
        window.clearTimeout(extraDelayId)
      }
      if (idleId !== null) {
        const win = window as Window & { cancelIdleCallback?: (id: number) => void }
        if (idleKind === 'idle' && typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleId)
        } else {
          window.clearTimeout(idleId)
        }
      }
    }
  }, [retryNonce, hydrationReady, notify, loadSingleSubject, currentSubjectCodeRef, setCurrentSubjectCode])

  const handleRetryBootstrap = useCallback(() => {
    clearPackCache()
    loadTokenRef.current = {}
    loadingSubjectsRef.current = {}
    setLoadingSubjects({})
    packsRef.current = {}
    setPacks({})
    setInitError(null)
    setPackErrors({})
    setLoadingManifest(true)
    setRetryNonce((n) => n + 1)
  }, [])

  const handleRetrySubject = useCallback(
    (subjectCode: string) => {
      const sub = subjects.find((s) => s.code === subjectCode)
      if (!sub) {
        handleRetryBootstrap()
        return
      }
      clearPackCache(sub.file)
      void loadSingleSubject(sub)
    },
    [subjects, handleRetryBootstrap, loadSingleSubject],
  )

  const ensureAllSubjectsLoaded = useCallback(() => {
    for (const sub of selectVisibleSubjects(subjects, hiddenSubjectCodesRef.current)) {
      if (!packsRef.current[sub.code] && !loadingSubjectsRef.current[sub.code]) {
        void loadSingleSubject(sub, { silentError: true })
      }
    }
  }, [subjects, loadSingleSubject])

  const loadSubjectsByCodes = useCallback(
    (codes: readonly string[]) => {
      for (const code of codes) {
        if (packsRef.current[code] || loadingSubjectsRef.current[code]) continue
        const target = subjects.find((sub) => sub.code === code)
        if (target) void loadSingleSubject(target, { silentError: true })
      }
    },
    [subjects, loadSingleSubject],
  )

  const retrySubjectsByCodes = useCallback(
    (codes: readonly string[]) => {
      for (const code of codes) {
        if (loadingSubjectsRef.current[code]) continue
        const target = subjects.find((sub) => sub.code === code)
        if (!target) continue
        clearPackCache(target.file)
        void loadSingleSubject(target, { silentError: true })
      }
    },
    [subjects, loadSingleSubject],
  )

  const hiddenSubjectCodesKey = hiddenSubjectCodes ? Array.from(hiddenSubjectCodes).sort().join('\u0000') : ''

  useEffect(() => {
    if (!hydrationReady) return
    setSwHiddenSubjectCodes(hiddenSubjectCodesKey ? hiddenSubjectCodesKey.split('\u0000') : [])
  }, [hiddenSubjectCodesKey, hydrationReady])

  useEffect(() => {
    publishSubjectPackDirectory({
      subjects,
      packs,
      loadingSubjects,
      packErrors,
      loadingManifest,
      initError,
      loadSubjects: loadSubjectsByCodes,
      retrySubjects: retrySubjectsByCodes,
    })
  }, [
    subjects,
    packs,
    loadingSubjects,
    packErrors,
    loadingManifest,
    initError,
    loadSubjectsByCodes,
    retrySubjectsByCodes,
  ])

  return {
    subjects,
    packs,
    packsRef,
    loadingManifest,
    loadingSubjects,
    initError,
    packErrors,
    loadSingleSubject,
    ensureAllSubjectsLoaded,
    handleRetryBootstrap,
    handleRetrySubject,
  }
}
