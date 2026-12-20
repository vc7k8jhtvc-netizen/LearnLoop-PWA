import { createPortal } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useExitTransition } from '../hooks/useExitTransition'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { countMaskableLectureTableBlock } from '../lib/tableMask'
import { loadSubjectLecturePack } from '../lib/lecturePackLoader'
import { clearPackCache } from '../lib/packLoader'
import { tokenizeSearchQuery } from '../lib/search/common'
import type { LectureSearchScope } from '../lib/search/lectureSearch'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  LectureEntry,
  ManifestSubject,
  SubjectLecturePack,
  SubjectPack,
} from '../types'
import {
  BookOpenIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from './Icons'
import { LectureBlockList } from './lecture/LectureBlockList'
import { escapeAttrValue, filterSectionBlocksForSearch } from './lecture/lectureDrawerHelpers'
import '../styles/shared-content.css'
import '../styles/lecture.css'

export {
  escapeAttrValue,
  filterSectionBlocksForSearch,
  resolveExampleAnswerVisible,
  resolveExampleExpanded,
  type FilteredLectureBlock,
  type FilteredLectureSection,
} from './lecture/lectureDrawerHelpers'

export interface LectureOpenRequest {
  subjectCode: string
  kpId: number
  targetPage?: number
  targetSectionId?: string
  highlightQuestionId?: number
  matchType?: 'verbatim' | 'topic'
  initialSearchQuery?: string
  initialSearchScope?: LectureSearchScope
  triggerEl?: HTMLElement | null
}

interface Props {
  request: LectureOpenRequest
  subject?: ManifestSubject
  pack?: SubjectPack | null
  stats?: Map<number, CanonicalQuestionStat>
  inPractice?: boolean
  returnLabel?: string
  onReturnToPrevious?: () => void
  onClose: () => void
  onStartKpPractice?: (subjectCode: string, kp: KnowledgePoint) => void
  onStartQuestionPractice?: (subjectCode: string, questionId: number) => void
}

export function LectureDrawer({
  request,
  subject,
  pack,
  stats,
  inPractice = false,
  returnLabel,
  onReturnToPrevious,
  onClose,
  onStartKpPractice,
  onStartQuestionPractice,
}: Props) {
  const [lecturePack, setLecturePack] = useState<SubjectLecturePack | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const [activeKpId, setActiveKpId] = useState(request.kpId)
  const [searchQuery, setSearchQuery] = useState(request.initialSearchQuery ?? '')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(request.initialSearchQuery ?? '')
  const [searchScope, setSearchScope] = useState<LectureSearchScope>(request.initialSearchScope ?? 'all')
  const [expandAllExamples, setExpandAllExamples] = useState(false)
  const [expandedExamples, setExpandedExamples] = useState<Record<string, boolean>>({})
  const [revealedAnswers, setRevealedAnswers] = useState<Record<string, boolean>>({})
  const [maskTableNumbers, setMaskTableNumbers] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const secNavRef = useRef<HTMLElement | null>(null)
  const scrolledKeyRef = useRef<string | null>(null)
  const [secNavEdges, setSecNavEdges] = useState({ left: false, right: false })

  const { closing, requestClose, reset: resetExitTransition } = useExitTransition(onClose)

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl: request.triggerEl,
    onEscape: requestClose,
  })

  // Sync activeKpId when opening a new request
  useEffect(() => {
    resetExitTransition()
    setActiveKpId(request.kpId)
    const initQuery = request.initialSearchQuery ?? ''
    setSearchQuery(initQuery)
    setDebouncedSearchQuery(initQuery)
    setSearchScope(request.initialSearchScope ?? 'all')
    setExpandAllExamples(false)
    setExpandedExamples({})
    setRevealedAnswers({})
    setMaskTableNumbers(false)
    scrolledKeyRef.current = null
  }, [
    request.subjectCode,
    request.kpId,
    request.targetSectionId,
    request.targetPage,
    request.highlightQuestionId,
    request.initialSearchQuery,
    request.initialSearchScope,
    resetExitTransition,
  ])

  // Load lecture pack on demand with SHA verification
  useEffect(() => {
    let cancelled = false
    const file = subject?.lectureFile
    if (!file) {
      setLecturePack(null)
      setLoading(false)
      setError('当前科目暂未配置离线讲义数据包。')
      return
    }
    setLecturePack(null)
    setLoading(true)
    setError(null)
    void loadSubjectLecturePack(file, {
      sha: subject.lectureSha,
      subjectCode: subject.code,
      shortName: subject.shortName,
    })
      .then((loaded) => {
        if (cancelled) return
        setLecturePack(loaded)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '讲义内容加载失败')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [subject?.code, subject?.lectureFile, subject?.lectureSha, subject?.shortName, reloadNonce])

  const lectureIndex = useMemo(() => {
    if (!lecturePack) return -1
    return lecturePack.lectures.findIndex((l) => l.kpId === activeKpId)
  }, [lecturePack, activeKpId])

  const lecture: LectureEntry | null = lecturePack && lectureIndex >= 0 ? lecturePack.lectures[lectureIndex] : null

  const prevLecture = lecturePack && lectureIndex > 0 ? lecturePack.lectures[lectureIndex - 1] : null
  const nextLecture =
    lecturePack && lectureIndex >= 0 && lectureIndex < lecturePack.lectures.length - 1
      ? lecturePack.lectures[lectureIndex + 1]
      : null

  const lectureJumpGroups = useMemo(() => {
    if (!lecturePack || lecturePack.lectures.length <= 1) return []
    const groups = new Map<string, LectureEntry[]>()
    for (const entry of lecturePack.lectures) {
      const key = entry.chapter?.trim() || '全部讲次'
      const arr = groups.get(key)
      if (arr) arr.push(entry)
      else groups.set(key, [entry])
    }
    return Array.from(groups, ([chapter, items]) => ({ chapter, items }))
  }, [lecturePack])

  const currentKp = useMemo(() => pack?.knowledgePoints.find((kp) => kp.id === activeKpId) ?? null, [pack, activeKpId])

  const kpQuestionCount = useMemo(() => {
    if (!pack) return 0
    return pack.questions.filter((q) => !q.isolated && q.kpIds.includes(activeKpId)).length
  }, [pack, activeKpId])

  const questionMetaById = useMemo(() => {
    const map = new Map<number, { canonicalId: number; year: string; questionNo: number; isolated: boolean }>()
    if (!pack) return map
    for (const q of pack.questions) {
      map.set(q.id, {
        canonicalId: q.canonicalId,
        year: q.year,
        questionNo: q.questionNo,
        isolated: Boolean(q.isolated),
      })
    }
    return map
  }, [pack])

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 130)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  const isTargetLecture = activeKpId === request.kpId
  const searchTokens = useMemo(() => tokenizeSearchQuery(debouncedSearchQuery), [debouncedSearchQuery])

  const lectureContextLower = useMemo(() => {
    if (!lecture) return ''
    return `${lecture.title}\n${lecture.chapter}\n${lecture.outline.join('\n')}`.toLowerCase()
  }, [lecture])

  const lectureMetaMatched = useMemo(() => {
    if (searchTokens.length === 0 || !lectureContextLower) return false
    return searchTokens.every((tok) => lectureContextLower.includes(tok))
  }, [searchTokens, lectureContextLower])

  const { exampleCount, maskableTableCellCount } = useMemo(() => {
    if (!lecture) return { exampleCount: 0, maskableTableCellCount: 0 }
    let examples = 0
    let maskableCells = 0
    for (const sec of lecture.sections) {
      for (const blk of sec.blocks) {
        if (blk.kind === 'example') examples += 1
        else if (blk.kind === 'table') maskableCells += countMaskableLectureTableBlock(blk)
      }
    }
    return { exampleCount: examples, maskableTableCellCount: maskableCells }
  }, [lecture])

  const filteredSections = useMemo(() => {
    if (!lecture) return []
    return lecture.sections.map((sec) => ({
      sec,
      ...filterSectionBlocksForSearch(sec, searchTokens, lectureContextLower, searchScope),
    }))
  }, [lecture, searchTokens, lectureContextLower, searchScope])

  const searchHitCount = useMemo(() => {
    if (searchTokens.length === 0) return 0
    return filteredSections.reduce((sum, item) => sum + item.hitCount, 0)
  }, [filteredSections, searchTokens])

  // Auto-scroll to targeted section / page / verbatim example once lecture renders
  useEffect(() => {
    if (!lecture || !bodyRef.current) return
    const key = `${lecture.kpId}:${request.targetSectionId ?? ''}:${request.targetPage ?? ''}:${request.highlightQuestionId ?? ''}:${request.initialSearchQuery ?? ''}:${request.initialSearchScope ?? ''}`
    if (scrolledKeyRef.current === key) return
    scrolledKeyRef.current = key

    if (!isTargetLecture) {
      bodyRef.current.scrollTop = 0
      return
    }

    const container = bodyRef.current
    const targetedSection = request.targetSectionId
      ? (container.querySelector<HTMLElement>(`[data-lecture-sec="${escapeAttrValue(request.targetSectionId)}"]`) ??
        null)
      : null
    const highlightEl = request.highlightQuestionId
      ? container.querySelector<HTMLElement>(`[data-linked-qid="${request.highlightQuestionId}"]`)
      : null
    const pageEl = request.targetPage
      ? (targetedSection?.querySelector<HTMLElement>(`[data-lecture-page="${request.targetPage}"]`) ??
        container.querySelector<HTMLElement>(`[data-lecture-page="${request.targetPage}"]`))
      : null
    const targetEl = highlightEl ?? pageEl ?? targetedSection

    if (targetEl) {
      const containerTop = container.getBoundingClientRect().top
      const scrollTo = (el: HTMLElement) => container.scrollTop + (el.getBoundingClientRect().top - containerTop) - 16
      let nextTop = scrollTo(targetEl)
      // 按页码定位时若所属小节标题就在锚点上方，则连同小节标题一起滚进视野，避免标题被裁成半行
      if (!highlightEl && pageEl) {
        const sec = pageEl.closest<HTMLElement>('[data-lecture-sec]')
        if (sec && sec !== pageEl) {
          const secTop = scrollTo(sec)
          if (secTop <= nextTop && nextTop - secTop <= 120) nextTop = secTop
        }
      }
      container.scrollTop = Math.max(0, nextTop)
    } else {
      container.scrollTop = 0
    }
  }, [
    lecture,
    isTargetLecture,
    request.targetSectionId,
    request.targetPage,
    request.highlightQuestionId,
    request.initialSearchQuery,
    request.initialSearchScope,
  ])

  // 小节导航横向滚动时显示两端渐隐，提示还有更多小节
  useEffect(() => {
    const el = secNavRef.current
    if (!el) {
      setSecNavEdges({ left: false, right: false })
      return
    }
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      const left = el.scrollLeft > 2
      const right = max - el.scrollLeft > 2
      setSecNavEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      ro?.disconnect()
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [lecture, activeKpId])

  function handleSwitchLecture(targetKpId: number) {
    setActiveKpId(targetKpId)
    setSearchQuery('')
    setDebouncedSearchQuery('')
    setSearchScope('all')
    setExpandAllExamples(false)
    setExpandedExamples({})
    setRevealedAnswers({})
    setMaskTableNumbers(false)
    scrolledKeyRef.current = null
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }

  function scrollToSection(sectionId: string) {
    const findSection = () =>
      bodyRef.current?.querySelector<HTMLElement>(`[data-lecture-sec="${escapeAttrValue(sectionId)}"]`) ?? null
    const el = findSection()
    if (!el && searchTokens.length > 0) {
      setSearchQuery('')
      setDebouncedSearchQuery('')
      requestAnimationFrame(() => {
        const revealed = findSection()
        if (revealed && typeof revealed.scrollIntoView === 'function') {
          revealed.scrollIntoView({ block: 'start', behavior: 'smooth' })
        }
      })
      return
    }

    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }

  function toggleExample(key: string, currentlyExpanded: boolean) {
    setExpandedExamples((prev) => ({ ...prev, [key]: !currentlyExpanded }))
  }

  function toggleExampleAnswer(key: string, currentlyVisible: boolean) {
    setRevealedAnswers((prev) => ({ ...prev, [key]: !currentlyVisible }))
  }

  function handleRetryLoad() {
    if (subject?.lectureFile) {
      clearPackCache(subject.lectureFile)
    }
    setReloadNonce((n) => n + 1)
  }

  const displayTitle = lecture?.title ?? currentKp?.title ?? '讲义内容'
  const displayChapter = lecture?.chapter ?? currentKp?.chapter ?? ''
  const displayPages = lecture
    ? lecture.pageEnd !== lecture.pageStart
      ? `P${lecture.pageStart}–P${lecture.pageEnd}`
      : `P${lecture.pageStart}`
    : currentKp && currentKp.pageStart !== null
      ? currentKp.pageEnd && currentKp.pageEnd !== currentKp.pageStart
        ? `P${currentKp.pageStart}–P${currentKp.pageEnd}`
        : `P${currentKp.pageStart}`
      : ''

  return createPortal(
    <div
      className={`lectureOverlay${closing ? ' closing' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={dialogRef}
        className={`lectureSheet${closing ? ' closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lecture-drawer-title"
      >
        <div className="lectureSheetHeader">
          <div className="lectureSheetHeaderMain">
            <div className="lectureBreadcrumbRow">
              <span className="lectureSourceBadge">
                <BookOpenIcon size={12} />
                <span>{subject?.shortName ?? '讲义'} · 2026精讲</span>
              </span>
              {displayPages && (
                <span className="lecturePageBadge">
                  <BookmarkIcon size={11} />
                  <span>{displayPages}</span>
                </span>
              )}
              {isTargetLecture && request.targetPage && (
                <span className="lectureAnchorBadge">
                  {request.matchType === 'verbatim'
                    ? `原题收录 · P${request.targetPage}`
                    : `考点定位 · P${request.targetPage}`}
                </span>
              )}
            </div>
            <h2 id="lecture-drawer-title" className="lectureSheetTitle">
              {displayTitle}
            </h2>
            {displayChapter && <div className="lectureChapterSub">{displayChapter}</div>}
          </div>
          {returnLabel && onReturnToPrevious && (
            <button type="button" className="btn sm ghost lectureReturnBtn" onClick={onReturnToPrevious}>
              <ChevronLeftIcon size={14} />
              <span>{returnLabel}</span>
            </button>
          )}
          <button
            ref={closeBtnRef}
            type="button"
            className="iconToolBtn sm lectureCloseBtn"
            aria-label="关闭讲义面板"
            onClick={requestClose}
          >
            <XIcon size={18} />
          </button>
        </div>

        {lecture && (
          <div className="lectureToolsBar">
            <div className="lectureSearchWrap">
              <SearchIcon size={14} className="lectureSearchIcon" />
              <input
                type="search"
                className="lectureSearchInput"
                aria-label="在当前讲义中搜索关键词"
                value={searchQuery}
                onInput={(e) => {
                  setSearchScope('all')
                  setSearchQuery((e.target as HTMLInputElement).value)
                }}
                placeholder="在本讲义中检索关键词…"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="lectureSearchClear"
                  aria-label="清空讲义内搜索"
                  onClick={() => {
                    setSearchQuery('')
                    setDebouncedSearchQuery('')
                  }}
                >
                  <XIcon size={13} />
                </button>
              )}
            </div>
            <div className="lectureToolsActions">
              {maskableTableCellCount > 0 && (
                <button
                  type="button"
                  className={`btn sm ghost lectureExToggleBtn${maskTableNumbers ? ' active' : ''}`}
                  aria-pressed={maskTableNumbers}
                  title="遮盖规范表格中的数值参数，点击逐个翻开自测背诵"
                  onClick={() => setMaskTableNumbers((v) => !v)}
                >
                  <EyeIcon size={13} />
                  <span>{maskTableNumbers ? '显示数字' : '数字挖空'}</span>
                </button>
              )}
              {exampleCount > 0 && (
                <button
                  type="button"
                  className={`btn sm ghost lectureExToggleBtn${expandAllExamples ? ' active' : ''}`}
                  aria-pressed={expandAllExamples}
                  onClick={() => {
                    setExpandAllExamples((v) => !v)
                    setExpandedExamples({})
                  }}
                >
                  {expandAllExamples ? `收起例题 (${exampleCount})` : `展开例题 (${exampleCount})`}
                </button>
              )}
            </div>
          </div>
        )}

        {lecture && lecture.sections.length > 1 && (
          <nav
            ref={secNavRef}
            className={`lectureSecNav${secNavEdges.left ? ' fadeLeft' : ''}${secNavEdges.right ? ' fadeRight' : ''}`}
            aria-label="本讲小节导航"
          >
            {lecture.sections.map((sec) => {
              const isTargetedSec = isTargetLecture && request.targetSectionId === sec.id
              return (
                <button
                  key={sec.id}
                  type="button"
                  className={`lectureSecPill${isTargetedSec ? ' active' : ''}`}
                  onClick={() => scrollToSection(sec.id)}
                >
                  <span>{sec.title}</span>
                  <em>P{sec.pageStart}</em>
                </button>
              )
            })}
          </nav>
        )}

        <div ref={bodyRef} className="lectureSheetBody">
          {loading ? (
            <div className="skeletonCard" role="status" aria-live="polite">
              <span className="srOnly">正在加载离线讲义内容…</span>
              <span className="skeletonLine title" aria-hidden="true" />
              <span className="skeletonLine wide" aria-hidden="true" />
              <span className="skeletonLine wide" aria-hidden="true" />
              <span className="skeletonLine mid" aria-hidden="true" />
            </div>
          ) : error ? (
            <div className="lectureEmptyState error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn sm soft" onClick={handleRetryLoad}>
                <RefreshIcon size={14} />
                <span>重新加载讲义</span>
              </button>
            </div>
          ) : !lecture ? (
            <div className="lectureEmptyState">
              <p>该考点属于「真题补充考点」，2026 教材精讲班讲义中未单独收录对应讲次。</p>
            </div>
          ) : searchTokens.length > 0 && searchHitCount === 0 && !lectureMetaMatched ? (
            <div className="lectureEmptyState">
              <p>本讲内未找到包含「{searchQuery.trim()}」的段落，请尝试其他关键词。</p>
              <button
                type="button"
                className="btn sm soft"
                onClick={() => {
                  setSearchQuery('')
                  setDebouncedSearchQuery('')
                }}
              >
                查看本讲全文
              </button>
            </div>
          ) : (
            <LectureBlockList
              lecture={lecture}
              subjectCode={request.subjectCode}
              isTargetLecture={isTargetLecture}
              targetPage={request.targetPage}
              targetSectionId={request.targetSectionId}
              highlightQuestionId={request.highlightQuestionId}
              searchTokens={searchTokens}
              searchHitCount={searchHitCount}
              lectureMetaMatched={lectureMetaMatched}
              filteredSections={filteredSections}
              maskTableNumbers={maskTableNumbers}
              maskableTableCellCount={maskableTableCellCount}
              expandAllExamples={expandAllExamples}
              expandedExamples={expandedExamples}
              revealedAnswers={revealedAnswers}
              questionMetaById={questionMetaById}
              stats={stats}
              onToggleExample={toggleExample}
              onToggleExampleAnswer={toggleExampleAnswer}
              onDisableTableMask={() => setMaskTableNumbers(false)}
              onClearSearch={() => {
                setSearchQuery('')
                setDebouncedSearchQuery('')
              }}
              onClose={onClose}
              onStartQuestionPractice={inPractice ? undefined : onStartQuestionPractice}
            />
          )}
        </div>

        <footer className="lectureSheetFooter">
          <div className="lectureNavBtns">
            <button
              type="button"
              className="btn sm ghost"
              disabled={!prevLecture}
              onClick={() => prevLecture && handleSwitchLecture(prevLecture.kpId)}
            >
              <ChevronLeftIcon size={14} />
              <span>上一讲</span>
            </button>
            {lectureJumpGroups.length > 0 && (
              <select
                className="lectureJumpSelect"
                aria-label="快速跳转讲次"
                value={String(activeKpId)}
                onChange={(e) => handleSwitchLecture(Number((e.target as HTMLSelectElement).value))}
              >
                {lectureJumpGroups.map((group) => (
                  <optgroup key={group.chapter} label={group.chapter}>
                    {group.items.map((entry) => (
                      <option key={entry.kpId} value={String(entry.kpId)}>
                        {entry.lessonNo ? `第${entry.lessonNo}讲 · ` : ''}
                        {entry.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn sm ghost"
              disabled={!nextLecture}
              onClick={() => nextLecture && handleSwitchLecture(nextLecture.kpId)}
            >
              <span>下一讲</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
          {!inPractice && currentKp && kpQuestionCount > 0 && onStartKpPractice && (
            <button
              type="button"
              className="btn sm primary"
              onClick={() => {
                onClose()
                onStartKpPractice(request.subjectCode, currentKp)
              }}
            >
              <PlayIcon size={12} />
              <span>刷本讲真题 ({kpQuestionCount})</span>
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  )
}
