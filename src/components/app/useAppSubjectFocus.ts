import { useCallback, useEffect, useMemo, useRef } from 'preact/hooks'
import type { LocalSettings, ManifestSubject } from '../../types'
import { resolveFocusSubjectCode, selectVisibleSubjects, type HiddenSubjectCodes } from '../../lib/examFocus'

interface UseAppSubjectFocusParams {
  subjects: ManifestSubject[]
  hiddenSubjectCodes: HiddenSubjectCodes
  currentSubjectCode: string
  currentSubjectCodeRef: { current: string }
  setCurrentSubjectCode: (code: string) => void
  hydrated: boolean
  lastSubjectCode?: string
  commitSettings: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
}

/**
 * Resolves visible/focused subjects, restores the last subject after hydration, and persists user switches.
 */
export function useAppSubjectFocus({
  subjects,
  hiddenSubjectCodes,
  currentSubjectCode,
  currentSubjectCodeRef,
  setCurrentSubjectCode,
  hydrated,
  lastSubjectCode,
  commitSettings,
}: UseAppSubjectFocusParams) {
  const visibleSubjects = useMemo(
    () => selectVisibleSubjects(subjects, hiddenSubjectCodes),
    [subjects, hiddenSubjectCodes],
  )
  const focusedSubjectCode = useMemo(
    () => resolveFocusSubjectCode(subjects, currentSubjectCode, hiddenSubjectCodes),
    [subjects, currentSubjectCode, hiddenSubjectCodes],
  )
  const userSelectedSubjectRef = useRef(false)
  const restoredLastSubjectRef = useRef(false)

  useEffect(() => {
    if (!hydrated || restoredLastSubjectRef.current || userSelectedSubjectRef.current) return
    if (subjects.length === 0) return
    restoredLastSubjectRef.current = true
    const nextCode = resolveFocusSubjectCode(
      subjects,
      lastSubjectCode ?? currentSubjectCodeRef.current,
      hiddenSubjectCodes,
    )
    if (nextCode !== currentSubjectCodeRef.current) {
      currentSubjectCodeRef.current = nextCode
      setCurrentSubjectCode(nextCode)
    }
  }, [hydrated, lastSubjectCode, subjects, hiddenSubjectCodes, currentSubjectCodeRef, setCurrentSubjectCode])

  useEffect(() => {
    if (subjects.length === 0 || focusedSubjectCode === currentSubjectCode) return
    currentSubjectCodeRef.current = focusedSubjectCode
    setCurrentSubjectCode(focusedSubjectCode)
  }, [focusedSubjectCode, currentSubjectCode, subjects.length, currentSubjectCodeRef, setCurrentSubjectCode])

  const handleSelectSubject = useCallback(
    (code: string) => {
      userSelectedSubjectRef.current = true
      setCurrentSubjectCode(code)
      void commitSettings((prev) => (prev.lastSubjectCode === code ? prev : { ...prev, lastSubjectCode: code }))
    },
    [commitSettings, setCurrentSubjectCode],
  )

  return { visibleSubjects, focusedSubjectCode, handleSelectSubject }
}
