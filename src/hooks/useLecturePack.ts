import { useEffect, useState } from 'preact/hooks'
import { loadSubjectLecturePack } from '../lib/lecturePackLoader'
import type { SubjectLecturePack } from '../types'

export interface LecturePackSubject {
  code: string
  shortName: string
  lectureFile?: string
  lectureSha?: string
}

export interface UseLecturePackOptions {
  missingFileMessage: string
  errorFallbackMessage: string
}

/**
 * Loads a subject's offline lecture pack with SHA verification and cancellation on
 * subject change / unmount. Bump `reloadNonce` to retry after clearing the pack cache.
 */
export function useLecturePack(
  subject: LecturePackSubject | null | undefined,
  reloadNonce: number,
  { missingFileMessage, errorFallbackMessage }: UseLecturePackOptions,
): { lecturePack: SubjectLecturePack | null; loading: boolean; error: string | null } {
  const [lecturePack, setLecturePack] = useState<SubjectLecturePack | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const code = subject?.code
  const lectureFile = subject?.lectureFile
  const lectureSha = subject?.lectureSha
  const shortName = subject?.shortName

  useEffect(() => {
    let cancelled = false
    if (!code || !lectureFile || !shortName) {
      setLecturePack(null)
      setLoading(false)
      setError(missingFileMessage)
      return
    }
    setLecturePack(null)
    setLoading(true)
    setError(null)
    void loadSubjectLecturePack(lectureFile, { sha: lectureSha, subjectCode: code, shortName })
      .then((loaded) => {
        if (cancelled) return
        setLecturePack(loaded)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : errorFallbackMessage)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [code, lectureFile, lectureSha, shortName, reloadNonce, missingFileMessage, errorFallbackMessage])

  return { lecturePack, loading, error }
}
