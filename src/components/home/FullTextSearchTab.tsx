import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { loadSubjectLecturePack } from '../../lib/lecturePackLoader'
import { clearPackCache } from '../../lib/packLoader'
import {
  searchLectures,
  searchQuestions,
  tokenizeSearchQuery,
  type LectureSearchScope,
  type SearchFieldScope,
  type SearchTypeFilter,
} from '../../lib/search'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  ManifestSubject,
  QuestionNoteRecord,
  RunScopeKind,
  StarredQuestionRecord,
  SubjectLecturePack,
  SubjectPack,
} from '../../types'
import { ActionDialog } from '../ActionDialog'
import type { LectureOpenRequest } from '../LectureDrawer'
import { LectureSearchResults } from './search/LectureSearchResults'
import { QuestionSearchResults } from './search/QuestionSearchResults'
import { SearchControlsPanel } from './search/SearchControlsPanel'
import type { CrossSubjectLectureHit, CrossSubjectSearchHit, SearchTargetMode } from './search/searchShared'
import { getSearchTabState, setSearchTabState } from './homeTabStateCache'
import '../../styles/shared-content.css'
import '../../styles/home-bank.css'
import '../../styles/home-search.css'

interface Props {
  pack: SubjectPack
  packs?: Record<string, SubjectPack>
  subjects?: ManifestSubject[]
  questionNotes: Record<string, QuestionNoteRecord>
  starredQuestions?: Record<string, StarredQuestionRecord>
  stats: Map<number, CanonicalQuestionStat>
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  onToggleStar?: (canonicalId: number) => void
  onEnsureAllSubjectsLoaded?: () => void
  onStartRun: (opts: {
    subjectCode?: string
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
}

export function FullTextSearchTab({
  pack,
  packs,
  subjects = [],
  questionNotes,
  starredQuestions,
  stats,
  statsBySubject,
  onToggleStar,
  onEnsureAllSubjectsLoaded,
  onStartRun,
  onOpenLecture,
}: Props) {
  const initialCache = getSearchTabState(pack.subject.code)
  const [searchQuery, setSearchQuery] = useState(initialCache?.query ?? '')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(initialCache?.query ?? '')
  const [searchTarget, setSearchTarget] = useState<SearchTargetMode>(initialCache?.target ?? 'questions')
  const [searchScope, setSearchScope] = useState<SearchFieldScope>(initialCache?.scope ?? 'all')
  const [lectureScope, setLectureScope] = useState<LectureSearchScope>(initialCache?.lectureScope ?? 'all')
  const [searchType, setSearchType] = useState<SearchTypeFilter>(initialCache?.type ?? 'all')
  const [searchYear, setSearchYear] = useState<string>(initialCache?.year ?? 'all')
  const [crossSubject, setCrossSubject] = useState(initialCache?.crossSubject ?? false)
  const [visibleLimit, setVisibleLimit] = useState(initialCache?.visibleLimit ?? 60)
  const [searchExpandedIds, setSearchExpandedIds] = useState<Record<string, boolean>>(initialCache?.expandedIds ?? {})
  const skipNextLimitResetRef = useRef(true)

  const [lecturePacks, setLecturePacks] = useState<Record<string, SubjectLecturePack>>({})
  const lecturePacksRef = useRef(lecturePacks)
  lecturePacksRef.current = lecturePacks
  const [loadingLectures, setLoadingLectures] = useState<Record<string, boolean>>({})
  const loadingLecturesRef = useRef(loadingLectures)
  loadingLecturesRef.current = loadingLectures
  const [lectureErrors, setLectureErrors] = useState<Record<string, string>>({})
  const [lectureReloadNonce, setLectureReloadNonce] = useState(0)

  const loadedCrossPacks = useMemo(() => {
    if (!packs) return [pack]
    const list: SubjectPack[] = []
    for (const sub of subjects) {
      if (packs[sub.code]) list.push(packs[sub.code])
    }
    if (!list.some((p) => p.subject.code === pack.subject.code)) {
      list.unshift(pack)
    }
    return list
  }, [packs, subjects, pack])

  const kpMapBySubject = useMemo(() => {
    const outer = new Map<string, Map<number, KnowledgePoint>>()
    for (const p of loadedCrossPacks) {
      outer.set(p.subject.code, new Map(p.knowledgePoints.map((kp) => [kp.id, kp])))
    }
    return outer
  }, [loadedCrossPacks])

  const canCrossSearch = subjects.length > 1 || loadedCrossPacks.length > 1

  useEffect(() => {
    if (crossSubject && canCrossSearch && loadedCrossPacks.length < subjects.length) {
      onEnsureAllSubjectsLoaded?.()
    }
  }, [crossSubject, canCrossSearch, loadedCrossPacks.length, subjects.length, onEnsureAllSubjectsLoaded])

  const crossSubjectLabel = useMemo(() => {
    if (subjects.length >= 3) return `全科联查（${subjects.length}科）`
    if (subjects.length === 2) return `两科联查（${subjects.map((s) => s.shortName).join('+')}）`
    return `全科联查（${loadedCrossPacks.length}科）`
  }, [subjects, loadedCrossPacks.length])
  const lectureQuestionsBySubject = useMemo(() => {
    const subjects = new Map<string, Map<number, number[]>>()
    for (const subjectPack of loadedCrossPacks) {
      const byKp = new Map<number, number[]>()
      for (const question of subjectPack.questions) {
        if (question.isolated) continue
        for (const kpId of new Set(question.kpIds)) {
          const ids = byKp.get(kpId) ?? []
          ids.push(question.id)
          byKp.set(kpId, ids)
        }
      }
      subjects.set(subjectPack.subject.code, byKp)
    }
    return subjects
  }, [loadedCrossPacks])

  const lectureCapableSubjects = useMemo(() => subjects.filter((s) => Boolean(s.lectureFile)), [subjects])
  const currentSubjectMeta = useMemo(
    () => subjects.find((s) => s.code === pack.subject.code),
    [subjects, pack.subject.code],
  )
  const canSearchLectures = Boolean(currentSubjectMeta?.lectureFile || lectureCapableSubjects.length > 0)

  const targetLectureSubjects = useMemo(() => {
    if (crossSubject && canCrossSearch) {
      return lectureCapableSubjects
    }
    if (currentSubjectMeta?.lectureFile) {
      return [currentSubjectMeta]
    }
    return []
  }, [crossSubject, canCrossSearch, lectureCapableSubjects, currentSubjectMeta])

  useEffect(() => {
    if (searchTarget !== 'lectures') return
    let cancelled = false

    for (const sub of targetLectureSubjects) {
      const file = sub.lectureFile
      if (!file || lecturePacksRef.current[sub.code]) continue
      setLoadingLectures((prev) => (prev[sub.code] ? prev : { ...prev, [sub.code]: true }))
      setLectureErrors((prev) => {
        if (!prev[sub.code]) return prev
        const next = { ...prev }
        delete next[sub.code]
        return next
      })
      void loadSubjectLecturePack(file, {
        sha: sub.lectureSha,
        subjectCode: sub.code,
        shortName: sub.shortName,
      })
        .then((loaded) => {
          if (cancelled) return
          setLecturePacks((prev) => ({ ...prev, [sub.code]: loaded }))
          setLoadingLectures((prev) => ({ ...prev, [sub.code]: false }))
        })
        .catch((err) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : '离线讲义加载失败'
          setLectureErrors((prev) => ({ ...prev, [sub.code]: msg }))
          setLoadingLectures((prev) => ({ ...prev, [sub.code]: false }))
        })
    }

    return () => {
      cancelled = true
      const pending = Object.keys(loadingLecturesRef.current).filter((code) => loadingLecturesRef.current[code])
      if (pending.length > 0) {
        setLoadingLectures((prev) => {
          const next = { ...prev }
          for (const code of pending) next[code] = false
          return next
        })
      }
    }
  }, [searchTarget, targetLectureSubjects, lectureReloadNonce])

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 160)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  useEffect(() => {
    if (skipNextLimitResetRef.current) {
      skipNextLimitResetRef.current = false
      return
    }
    setVisibleLimit(60)
  }, [debouncedSearchQuery, searchTarget, searchScope, lectureScope, searchType, searchYear, crossSubject])

  useEffect(() => {
    setSearchTabState(pack.subject.code, {
      query: searchQuery,
      target: searchTarget,
      scope: searchScope,
      lectureScope,
      type: searchType,
      year: searchYear,
      crossSubject,
      visibleLimit,
      expandedIds: searchExpandedIds,
    })
  }, [
    pack.subject.code,
    searchQuery,
    searchTarget,
    searchScope,
    lectureScope,
    searchType,
    searchYear,
    crossSubject,
    visibleLimit,
    searchExpandedIds,
  ])

  const availableYears = useMemo(() => {
    if (!crossSubject || !canCrossSearch) return pack.years
    const set = new Set<string>()
    for (const p of loadedCrossPacks) {
      for (const y of p.years) set.add(y)
    }
    return Array.from(set).sort((a, b) => (Number(b) || 0) - (Number(a) || 0))
  }, [crossSubject, canCrossSearch, pack.years, loadedCrossPacks])

  const searchTokens = useMemo(() => tokenizeSearchQuery(debouncedSearchQuery), [debouncedSearchQuery])
  const isQueryPending = searchQuery.trim() !== debouncedSearchQuery.trim()

  const searchMatches: CrossSubjectSearchHit[] = useMemo(() => {
    if (searchTarget !== 'questions' || searchTokens.length === 0) return []
    const targetPacks = crossSubject && canCrossSearch ? loadedCrossPacks : [pack]
    const combined: CrossSubjectSearchHit[] = []

    for (const targetPack of targetPacks) {
      const hits = searchQuestions({
        questions: targetPack.questions,
        caseMaterials: targetPack.caseMaterials,
        questionNotes,
        query: debouncedSearchQuery,
        scope: searchScope,
        typeFilter: searchType,
        yearFilter: searchYear,
        deferSnippets: true,
      })
      for (const hit of hits) {
        combined.push({
          ...hit,
          subjectCode: targetPack.subject.code,
          subjectShortName: targetPack.subject.shortName,
          pack: targetPack,
        })
      }
    }

    if (targetPacks.length > 1) {
      combined.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        const yDiff = (Number(b.question.year) || 0) - (Number(a.question.year) || 0)
        if (yDiff !== 0) return yDiff
        return a.question.questionNo - b.question.questionNo
      })
    }

    return combined
  }, [
    crossSubject,
    canCrossSearch,
    loadedCrossPacks,
    pack,
    questionNotes,
    debouncedSearchQuery,
    searchScope,
    searchType,
    searchYear,
    searchTokens.length,
    searchTarget,
  ])

  const lectureMatches: CrossSubjectLectureHit[] = useMemo(() => {
    if (searchTarget !== 'lectures' || searchTokens.length === 0 || targetLectureSubjects.length === 0) return []
    const combined: CrossSubjectLectureHit[] = []

    for (const sub of targetLectureSubjects) {
      const lecPack = lecturePacks[sub.code]
      if (!lecPack) continue
      const hits = searchLectures({
        lectures: lecPack.lectures,
        query: debouncedSearchQuery,
        scope: lectureScope,
        deferSnippets: true,
      })
      for (const hit of hits) {
        combined.push({
          ...hit,
          subjectCode: sub.code,
          subjectShortName: sub.shortName,
        })
      }
    }

    if (targetLectureSubjects.length > 1) {
      combined.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount
        return a.lecture.lessonNo - b.lecture.lessonNo || a.lecture.kpId - b.lecture.kpId
      })
    }

    return combined
  }, [searchTarget, searchTokens.length, targetLectureSubjects, lecturePacks, debouncedSearchQuery, lectureScope])

  const isLoadingTargetLectures = targetLectureSubjects.some((s) => Boolean(loadingLectures[s.code]))
  const targetLectureErrors = targetLectureSubjects
    .map((s) => ({ sub: s, msg: lectureErrors[s.code] }))
    .filter((entry): entry is { sub: ManifestSubject; msg: string } => Boolean(entry.msg))
  const hasLoadedTargetLectures = targetLectureSubjects.some((s) => Boolean(lecturePacks[s.code]))
  const targetLectureStats = useMemo(() => {
    let lectureCount = 0
    let tableCount = 0
    let loadedCount = 0
    for (const sub of targetLectureSubjects) {
      const loadedPack = lecturePacks[sub.code]
      if (!loadedPack) continue
      loadedCount += 1
      lectureCount += loadedPack.lectures.length
      for (const lecture of loadedPack.lectures) {
        for (const section of lecture.sections ?? []) {
          for (const block of section.blocks ?? []) {
            if (block.kind === 'table') tableCount += 1
          }
        }
      }
    }
    const allLoaded = targetLectureSubjects.length > 0 && loadedCount === targetLectureSubjects.length
    return {
      lectureCount: allLoaded ? lectureCount : undefined,
      tableCount: allLoaded ? tableCount : undefined,
    }
  }, [targetLectureSubjects, lecturePacks])

  function handleRetryLectures() {
    for (const { sub } of targetLectureErrors) {
      if (sub.lectureFile) clearPackCache(sub.lectureFile)
    }
    setLectureErrors({})
    setLectureReloadNonce((n) => n + 1)
  }

  const matchesBySubject = useMemo(() => {
    const map = new Map<string, { shortName: string; hits: CrossSubjectSearchHit[] }>()
    for (const hit of searchMatches) {
      let bucket = map.get(hit.subjectCode)
      if (!bucket) {
        bucket = { shortName: hit.subjectShortName, hits: [] }
        map.set(hit.subjectCode, bucket)
      }
      bucket.hits.push(hit)
    }
    return Array.from(map.entries())
  }, [searchMatches])

  const [pendingLargeRun, setPendingLargeRun] = useState<{
    subjectCode: string
    subjectShortName: string
    title: string
    questionIds: number[]
    triggerEl: HTMLElement | null
  } | null>(null)

  function launchSearchPractice(subjectCode: string, subjectShortName: string, title: string, questionIds: number[]) {
    onStartRun({
      subjectCode,
      title,
      subtitle: `${subjectShortName} · 共 ${questionIds.length} 题`,
      scopeKind: 'search',
      questionIds,
    })
  }

  function startSearchPracticeForHits(
    targetHits: readonly CrossSubjectSearchHit[],
    subjectCode: string,
    subjectShortName: string,
    limit?: number,
  ) {
    if (isQueryPending || targetHits.length === 0) return
    const chosen = limit ? targetHits.slice(0, limit) : targetHits
    const currentQuery = debouncedSearchQuery.trim() || searchQuery.trim()
    const label = currentQuery.slice(0, 18)
    const title = `检索「${label}」${limit && targetHits.length > limit ? `（前 ${limit} 题）` : ''}`
    const questionIds = chosen.map((m) => m.question.id)
    if (!limit && chosen.length > 150) {
      setPendingLargeRun({
        subjectCode,
        subjectShortName,
        title,
        questionIds,
        triggerEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      })
      return
    }
    launchSearchPractice(subjectCode, subjectShortName, title, questionIds)
  }

  const availableQuestionTypes = useMemo(() => {
    const targetPacks = crossSubject && canCrossSearch ? loadedCrossPacks : [pack]
    const set = new Set<string>()
    for (const tp of targetPacks) {
      for (const q of tp.questions) {
        if (!q.isolated) set.add(q.type)
      }
    }
    return set
  }, [crossSubject, canCrossSearch, loadedCrossPacks, pack])

  useEffect(() => {
    if (searchType !== 'all' && !availableQuestionTypes.has(searchType)) {
      setSearchType('all')
    }
  }, [availableQuestionTypes, searchType])

  const hasCaseMaterials = useMemo(() => {
    const targetPacks = crossSubject && canCrossSearch ? loadedCrossPacks : [pack]
    return targetPacks.some((tp) => Boolean(tp.caseMaterials && tp.caseMaterials.length > 0))
  }, [crossSubject, canCrossSearch, loadedCrossPacks, pack])

  const isMultiSubjectResult = crossSubject && canCrossSearch && matchesBySubject.length > 1
  const activeQuery = debouncedSearchQuery.trim() || searchQuery.trim()

  return (
    <section>
      <SearchControlsPanel
        subjectCode={pack.subject.code}
        subjectShortName={pack.subject.shortName}
        searchQuery={searchQuery}
        searchTarget={searchTarget}
        searchScope={searchScope}
        lectureScope={lectureScope}
        searchType={searchType}
        searchYear={searchYear}
        crossSubject={crossSubject}
        canSearchLectures={canSearchLectures}
        canCrossSearch={canCrossSearch}
        crossSubjectCount={loadedCrossPacks.length}
        crossSubjectLabel={crossSubjectLabel}
        hasCaseMaterials={hasCaseMaterials}
        availableQuestionTypes={availableQuestionTypes}
        hasLoadedTargetLectures={hasLoadedTargetLectures}
        searchTokens={searchTokens}
        isQueryPending={isQueryPending}
        availableYears={availableYears}
        searchMatches={searchMatches}
        lectureMatchesCount={lectureMatches.length}
        matchesBySubject={matchesBySubject}
        isMultiSubjectResult={isMultiSubjectResult}
        onQueryInput={(val) => {
          setSearchQuery(val)
          setSearchExpandedIds({})
        }}
        onClearQuery={() => {
          setSearchQuery('')
          setDebouncedSearchQuery('')
          setSearchExpandedIds({})
        }}
        onSelectHotKeyword={(kw) => {
          setSearchQuery(kw)
          setDebouncedSearchQuery(kw)
          setSearchExpandedIds({})
        }}
        onChangeTarget={setSearchTarget}
        onChangeCrossSubject={(cross) => {
          setCrossSubject(cross)
          setSearchExpandedIds({})
        }}
        onChangeSearchScope={(scope) => {
          setSearchScope(scope)
          setSearchExpandedIds({})
        }}
        onChangeSearchType={(type) => {
          setSearchType(type)
          setSearchExpandedIds({})
        }}
        onChangeSearchYear={(yr) => {
          setSearchYear(yr)
          setSearchExpandedIds({})
        }}
        onChangeLectureScope={setLectureScope}
        onStartSearchPractice={startSearchPracticeForHits}
      />

      {isQueryPending ? (
        <div className="emptyState" style={{ marginTop: 14 }} role="status">
          正在检索…
        </div>
      ) : searchTarget === 'lectures' ? (
        <LectureSearchResults
          subjectCode={pack.subject.code}
          lectureCount={targetLectureStats.lectureCount}
          tableCount={targetLectureStats.tableCount}
          searchTokens={searchTokens}
          activeQuery={activeQuery}
          lectureScope={lectureScope}
          crossSubject={crossSubject}
          canCrossSearch={canCrossSearch}
          visibleLimit={visibleLimit}
          isLoadingTargetLectures={isLoadingTargetLectures}
          hasLoadedTargetLectures={hasLoadedTargetLectures}
          targetLectureErrors={targetLectureErrors}
          lectureMatches={lectureMatches}
          lectureQuestionsBySubject={lectureQuestionsBySubject}
          onRetryLectures={handleRetryLectures}
          onShowMore={() => setVisibleLimit((v) => v + 60)}
          onOpenLecture={onOpenLecture}
          onStartRun={onStartRun}
        />
      ) : (
        <QuestionSearchResults
          searchTokens={searchTokens}
          searchMatches={searchMatches}
          visibleLimit={visibleLimit}
          crossSubject={crossSubject}
          canCrossSearch={canCrossSearch}
          searchExpandedIds={searchExpandedIds}
          stats={stats}
          statsBySubject={statsBySubject}
          starredQuestions={starredQuestions}
          kpMapBySubject={kpMapBySubject}
          onToggleExpand={(expandKey) => setSearchExpandedIds((prev) => ({ ...prev, [expandKey]: !prev[expandKey] }))}
          onShowMore={() => setVisibleLimit((v) => v + 60)}
          onToggleStar={onToggleStar}
          onOpenLecture={onOpenLecture}
          onStartRun={onStartRun}
        />
      )}

      {pendingLargeRun && (
        <ActionDialog
          title="题量较大确认"
          description={`当前检索命中 ${pendingLargeRun.questionIds.length} 题，直接全部组卷题量较大，是否确认开始？如需轻量练习可取消后选择「刷前 20 题」。`}
          triggerEl={pendingLargeRun.triggerEl}
          onClose={() => setPendingLargeRun(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setPendingLargeRun(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const payload = pendingLargeRun
                setPendingLargeRun(null)
                launchSearchPractice(payload.subjectCode, payload.subjectShortName, payload.title, payload.questionIds)
              }}
            >
              确认开始（{pendingLargeRun.questionIds.length} 题）
            </button>
          </div>
        </ActionDialog>
      )}
    </section>
  )
}
