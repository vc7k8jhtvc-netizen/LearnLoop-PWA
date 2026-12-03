import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { splitLectureExampleContent } from '../lib/lectureLink'
import { clearPackCache, loadSubjectLecturePack } from '../lib/packLoader'
import {
  splitHighlightSegments,
  tokenizeSearchQuery,
  type LectureSearchScope,
} from '../lib/search'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  LectureBlock,
  LectureEntry,
  LectureSection,
  ManifestSubject,
  SubjectLecturePack,
  SubjectPack,
} from '../types'
import { ExplanationText } from './ExplanationText'
import {
  BookOpenIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from './Icons'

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
  onClose: () => void
  onStartKpPractice?: (subjectCode: string, kp: KnowledgePoint) => void
  onStartQuestionPractice?: (subjectCode: string, questionId: number) => void
}

function renderHighlighted(text: string, tokens: readonly string[]) {
  if (tokens.length === 0 || !text) return text
  return splitHighlightSegments(text, tokens).map((seg, idx) =>
    seg.hit ? (
      <mark key={idx} className="searchHitMark">
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  )
}

export function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

export function resolveExampleExpanded(opts: {
  key: string
  overrides: Readonly<Record<string, boolean>>
  expandAll: boolean
  isLinkedMatch: boolean
  isSearchMatch: boolean
}): boolean {
  if (Object.prototype.hasOwnProperty.call(opts.overrides, opts.key)) {
    return Boolean(opts.overrides[opts.key])
  }
  return Boolean(opts.expandAll || opts.isLinkedMatch || opts.isSearchMatch)
}

export function resolveExampleAnswerVisible(opts: {
  key: string
  overrides: Readonly<Record<string, boolean>>
  isLinkedMatch: boolean
  answerSearchHit: boolean
}): boolean {
  if (Object.prototype.hasOwnProperty.call(opts.overrides, opts.key)) {
    return Boolean(opts.overrides[opts.key])
  }
  return Boolean(opts.isLinkedMatch || opts.answerSearchHit)
}

export interface FilteredLectureBlock {
  blk: LectureBlock
  origIndex: number
  isSearchMatch: boolean
}

export interface FilteredLectureSection {
  sectionTitleHit: boolean
  visibleBlocks: FilteredLectureBlock[]
  hitCount: number
}

function blockAllowedForScope(kind: LectureBlock['kind'], scope: LectureSearchScope): boolean {
  if (scope === 'all') return true
  if (scope === 'tables') return kind === 'table'
  if (scope === 'examples') return kind === 'example'
  return kind === 'heading' || kind === 'text' || kind === 'note'
}

export function filterSectionBlocksForSearch(
  sec: LectureSection,
  searchTokens: readonly string[],
  lectureContextLower = '',
  scope: LectureSearchScope = 'all',
): FilteredLectureSection {
  if (searchTokens.length === 0) {
    return {
      sectionTitleHit: false,
      visibleBlocks: sec.blocks.map((blk, origIndex) => ({
        blk,
        origIndex,
        isSearchMatch: false,
      })),
      hitCount: 0,
    }
  }

  const lowerTitle = sec.title.toLowerCase()
  const hasContext = lectureContextLower.length > 0
  const sectionTitleHit = hasContext
    ? searchTokens.some((t) => lowerTitle.includes(t)) &&
      searchTokens.every((t) => lowerTitle.includes(t) || lectureContextLower.includes(t))
    : searchTokens.every((t) => lowerTitle.includes(t))

  const blockMatches = sec.blocks.map((blk) => {
    if (!blockAllowedForScope(blk.kind, scope)) return false
    const lower = blk.text.toLowerCase()
    if (!hasContext) {
      return searchTokens.every((t) => lower.includes(t))
    }
    return (
      searchTokens.some((t) => lower.includes(t)) &&
      searchTokens.every(
        (t) => lower.includes(t) || lowerTitle.includes(t) || lectureContextLower.includes(t),
      )
    )
  })
  const matchedBlockCount = blockMatches.filter(Boolean).length
  const hitCount = (sectionTitleHit ? 1 : 0) + matchedBlockCount

  if (sectionTitleHit && matchedBlockCount === 0) {
    return {
      sectionTitleHit: true,
      visibleBlocks: sec.blocks
        .map((blk, origIndex) => ({ blk, origIndex, isSearchMatch: false }))
        .filter(({ blk }) => blockAllowedForScope(blk.kind, scope)),
      hitCount,
    }
  }

  const visibleBlocks: FilteredLectureBlock[] = []
  for (let i = 0; i < sec.blocks.length; i += 1) {
    const blk = sec.blocks[i]
    const isMatch = blockMatches[i]
    if (blk.kind === 'heading') {
      let hasMatchingChild = false
      for (let j = i + 1; j < sec.blocks.length; j += 1) {
        if (sec.blocks[j].kind === 'heading') break
        if (blockMatches[j]) {
          hasMatchingChild = true
          break
        }
      }
      if (isMatch || hasMatchingChild) {
        visibleBlocks.push({ blk, origIndex: i, isSearchMatch: isMatch })
      }
    } else if (isMatch) {
      visibleBlocks.push({ blk, origIndex: i, isSearchMatch: true })
    }
  }

  return { sectionTitleHit, visibleBlocks, hitCount }
}

export function LectureDrawer({
  request,
  subject,
  pack,
  stats,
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
  const [expandAllExamples, setExpandAllExamples] = useState(false)
  const [expandedExamples, setExpandedExamples] = useState<Record<string, boolean>>({})
  const [revealedAnswers, setRevealedAnswers] = useState<Record<string, boolean>>({})
  const [maskTableNumbers, setMaskTableNumbers] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrolledKeyRef = useRef<string | null>(null)

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl: request.triggerEl,
    onEscape: onClose,
  })

  // Sync activeKpId when opening a new request
  useEffect(() => {
    setActiveKpId(request.kpId)
    setSearchQuery(request.initialSearchQuery ?? '')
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

  const lecture: LectureEntry | null =
    lecturePack && lectureIndex >= 0 ? lecturePack.lectures[lectureIndex] : null

  const prevLecture =
    lecturePack && lectureIndex > 0 ? lecturePack.lectures[lectureIndex - 1] : null
  const nextLecture =
    lecturePack && lectureIndex >= 0 && lectureIndex < lecturePack.lectures.length - 1
      ? lecturePack.lectures[lectureIndex + 1]
      : null

  const currentKp = useMemo(
    () => pack?.knowledgePoints.find((kp) => kp.id === activeKpId) ?? null,
    [pack, activeKpId],
  )

  const kpQuestionCount = useMemo(() => {
    if (!pack) return 0
    return pack.questions.filter((q) => !q.isolated && q.kpIds.includes(activeKpId)).length
  }, [pack, activeKpId])

  const questionMetaById = useMemo(() => {
    const map = new Map<
      number,
      { canonicalId: number; year: string; questionNo: number; isolated: boolean }
    >()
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

  const isTargetLecture = activeKpId === request.kpId
  const searchTokens = useMemo(() => tokenizeSearchQuery(searchQuery), [searchQuery])

  const lectureContextLower = useMemo(() => {
    if (!lecture) return ''
    return `${lecture.title}\n${lecture.chapter}\n${lecture.outline.join('\n')}`.toLowerCase()
  }, [lecture])

  const lectureMetaMatched = useMemo(() => {
    if (searchTokens.length === 0 || !lectureContextLower) return false
    return searchTokens.every((tok) => lectureContextLower.includes(tok))
  }, [searchTokens, lectureContextLower])

  const { exampleCount, tableCount } = useMemo(() => {
    if (!lecture) return { exampleCount: 0, tableCount: 0 }
    let examples = 0
    let tables = 0
    for (const sec of lecture.sections) {
      for (const blk of sec.blocks) {
        if (blk.kind === 'example') examples += 1
        else if (blk.kind === 'table') tables += 1
      }
    }
    return { exampleCount: examples, tableCount: tables }
  }, [lecture])

  const filteredSections = useMemo(() => {
    if (!lecture) return []
    return lecture.sections.map((sec) => ({
      sec,
      ...filterSectionBlocksForSearch(
        sec,
        searchTokens,
        lectureContextLower,
        request.initialSearchScope,
      ),
    }))
  }, [lecture, searchTokens, lectureContextLower, request.initialSearchScope])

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
      ? container.querySelector<HTMLElement>(
          `[data-lecture-sec="${escapeAttrValue(request.targetSectionId)}"]`,
        ) ?? null
      : null
    const targetEl =
      (request.highlightQuestionId
        ? container.querySelector<HTMLElement>(`[data-linked-qid="${request.highlightQuestionId}"]`)
        : null) ??
      (request.targetPage
        ? (targetedSection?.querySelector<HTMLElement>(
            `[data-lecture-page="${request.targetPage}"]`,
          ) ??
          container.querySelector<HTMLElement>(`[data-lecture-page="${request.targetPage}"]`))
        : null) ??
      targetedSection

    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ block: 'start', behavior: 'auto' })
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

  function handleSwitchLecture(targetKpId: number) {
    setActiveKpId(targetKpId)
    setSearchQuery('')
    setExpandAllExamples(false)
    setExpandedExamples({})
    setRevealedAnswers({})
    setMaskTableNumbers(false)
    scrolledKeyRef.current = null
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }

  function scrollToSection(sectionId: string) {
    const findSection = () =>
      bodyRef.current?.querySelector<HTMLElement>(
        `[data-lecture-sec="${escapeAttrValue(sectionId)}"]`,
      ) ?? null
    let el = findSection()
    if (!el && searchTokens.length > 0) {
      setSearchQuery('')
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

  function renderBlock(
    blk: LectureBlock,
    secId: string,
    bIdx: number,
    showPageBadge: boolean,
    isSearchMatch: boolean,
  ) {
    const blkKey = `${secId}-${bIdx}`
    const isLinkedMatch = Boolean(
      isTargetLecture && request.highlightQuestionId && blk.linkedQuestionId === request.highlightQuestionId,
    )
    const isTargetPageHit = Boolean(
      isTargetLecture && request.targetPage && blk.page === request.targetPage && showPageBadge,
    )

    if (blk.kind === 'heading') {
      return (
        <h4
          key={blkKey}
          className="lectureSubHeading"
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          {renderHighlighted(blk.text, searchTokens)}
        </h4>
      )
    }

    if (blk.kind === 'note') {
      return (
        <div
          key={blkKey}
          className={`lectureNoteCallout${isTargetPageHit ? ' targeted' : ''}`}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          {renderHighlighted(blk.text, searchTokens)}
        </div>
      )
    }

    if (blk.kind === 'table') {
      return (
        <div
          key={blkKey}
          className={`lectureTableBlock${isTargetPageHit ? ' targeted' : ''}`}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          {showPageBadge && <span className="lecturePageMarker">P{blk.page}</span>}
          <ExplanationText
            text={blk.text}
            highlightTokens={searchTokens}
            maskTableNumbers={maskTableNumbers}
          />
        </div>
      )
    }

    if (blk.kind === 'example') {
      const expanded = resolveExampleExpanded({
        key: blkKey,
        overrides: expandedExamples,
        expandAll: expandAllExamples,
        isLinkedMatch,
        isSearchMatch,
      })
      const { stem, body, answer } = splitLectureExampleContent(blk.text)
      const qMeta = blk.linkedQuestionId ? questionMetaById.get(blk.linkedQuestionId) : undefined
      const qStat = qMeta ? stats?.get(qMeta.canonicalId) : undefined
      const canPracticeLinked = Boolean(
        blk.linkedQuestionId &&
          qMeta &&
          !qMeta.isolated &&
          onStartQuestionPractice &&
          !isLinkedMatch,
      )
      const answerSearchHit = Boolean(
        answer &&
          searchTokens.length > 0 &&
          searchTokens.some((tok) => answer.toLowerCase().includes(tok)),
      )
      const answerVisible = resolveExampleAnswerVisible({
        key: blkKey,
        overrides: revealedAnswers,
        isLinkedMatch,
        answerSearchHit,
      })
      const hasBodyContent = Boolean(body || answer || canPracticeLinked)

      let linkedStatusLabel: string | null = null
      let linkedStatusTone = 'unseen'
      if (qMeta && stats) {
        if (qStat && (qStat.latestOutcome === 'wrong' || qStat.latestOutcome === 'omission')) {
          linkedStatusLabel = '待修错题'
          linkedStatusTone = 'wrong'
        } else if (qStat && qStat.latestOutcome === 'correct') {
          linkedStatusLabel = '已答对'
          linkedStatusTone = 'correct'
        } else {
          linkedStatusLabel = '未做'
          linkedStatusTone = 'unseen'
        }
      }

      return (
        <div
          key={blkKey}
          className={`lectureExampleCard${isLinkedMatch ? ' exactMatch' : ''}`}
          data-linked-qid={blk.linkedQuestionId}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          <button
            type="button"
            className="lectureExampleToggle"
            aria-expanded={expanded}
            onClick={() => toggleExample(blkKey, expanded)}
          >
            <span className="lectureExampleHead">
              <span className={`lectureExampleTag${isLinkedMatch ? ' exact' : ''}`}>
                {isLinkedMatch ? '本题原题' : qMeta ? `题库 ${qMeta.year} #${qMeta.questionNo}` : '随堂例题'}
              </span>
              {linkedStatusLabel && (
                <span className={`lectureExampleStatus ${linkedStatusTone}`}>
                  {linkedStatusLabel}
                </span>
              )}
              <span className="lectureExamplePage">P{blk.page}</span>
              <span className="lectureExampleStem">
                {renderHighlighted(stem, searchTokens)}
              </span>
            </span>
            <ChevronDownIcon size={15} className={`lectureExampleChevron${expanded ? ' open' : ''}`} />
          </button>
          {expanded && hasBodyContent && (
            <div className="lectureExampleBody">
              {body && <p className="lectureExampleText">{renderHighlighted(body, searchTokens)}</p>}
              {answer && answerVisible && (
                <div className="lectureExampleAnswerBox">
                  {renderHighlighted(answer, searchTokens)}
                </div>
              )}
              {(answer || canPracticeLinked) && (
                <div className="lectureExampleBodyFoot">
                  {answer && (
                    <button
                      type="button"
                      className={`btn sm ghost lectureExampleAnsBtn${answerVisible ? ' active' : ''}`}
                      aria-expanded={answerVisible}
                      onClick={() => toggleExampleAnswer(blkKey, answerVisible)}
                    >
                      <EyeIcon size={12} />
                      <span>{answerVisible ? '隐藏答案' : '查看答案'}</span>
                    </button>
                  )}
                  {canPracticeLinked && blk.linkedQuestionId && onStartQuestionPractice && (
                    <button
                      type="button"
                      className="btn sm soft lectureExamplePracticeBtn"
                      onClick={() => {
                        onClose()
                        onStartQuestionPractice(request.subjectCode, blk.linkedQuestionId!)
                      }}
                    >
                      <PlayIcon size={11} />
                      <span>单题去刷</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )
    }

    return (
      <p
        key={blkKey}
        className={`lecturePara${isTargetPageHit ? ' targeted' : ''}`}
        data-lecture-page={showPageBadge ? blk.page : undefined}
      >
        {showPageBadge && <span className="lecturePageMarker">P{blk.page}</span>}
        {renderHighlighted(blk.text, searchTokens)}
      </p>
    )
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

  return (
    <div
      className="lectureOverlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="lectureSheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lecture-drawer-title"
      >
        <header className="lectureSheetHeader">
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
          <button
            ref={closeBtnRef}
            type="button"
            className="iconToolBtn sm lectureCloseBtn"
            aria-label="关闭讲义面板"
            onClick={onClose}
          >
            <XIcon size={18} />
          </button>
        </header>

        {lecture && (
          <div className="lectureToolsBar">
            <div className="lectureSearchWrap">
              <SearchIcon size={14} className="lectureSearchIcon" />
              <input
                type="search"
                className="lectureSearchInput"
                aria-label="在当前讲义中搜索关键词"
                value={searchQuery}
                onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                placeholder="在本讲义中检索关键词…"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="lectureSearchClear"
                  aria-label="清空讲义内搜索"
                  onClick={() => setSearchQuery('')}
                >
                  <XIcon size={13} />
                </button>
              )}
            </div>
            <div className="lectureToolsActions">
              {tableCount > 0 && (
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
          <nav className="lectureSecNav" aria-label="本讲小节导航">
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
            <div className="lectureEmptyState">正在加载离线讲义内容…</div>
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
                onClick={() => setSearchQuery('')}
              >
                查看本讲全文
              </button>
            </div>
          ) : (
            <>
              {maskTableNumbers && tableCount > 0 && (
                <div className="lectureClozeBanner" role="status">
                  <span>数字挖空背诵已开启：点击表格中的「···」逐个揭晓规范数值</span>
                  <button
                    type="button"
                    className="lectureSearchShowAllBtn"
                    onClick={() => setMaskTableNumbers(false)}
                  >
                    显示全部数字
                  </button>
                </div>
              )}
              {searchTokens.length > 0 && (
                <div className="lectureSearchSummary" role="status">
                  <span>
                    {searchHitCount > 0 ? (
                      <>
                        本讲匹配 <b>{searchHitCount}</b> 处内容
                      </>
                    ) : (
                      <>本讲标题/大纲命中关键词，已展示全文</>
                    )}
                  </span>
                  <button
                    type="button"
                    className="lectureSearchShowAllBtn"
                    onClick={() => setSearchQuery('')}
                  >
                    显示本讲全文
                  </button>
                </div>
              )}
              {(searchTokens.length > 0 && searchHitCount === 0 && lectureMetaMatched
                ? lecture.sections.map((sec) => ({
                    sec,
                    sectionTitleHit: false,
                    visibleBlocks: sec.blocks.map((blk, origIndex) => ({
                      blk,
                      origIndex,
                      isSearchMatch: false,
                    })),
                  }))
                : filteredSections
              ).map(({ sec, sectionTitleHit, visibleBlocks }) => {
                if (
                  searchTokens.length > 0 &&
                  searchHitCount > 0 &&
                  visibleBlocks.length === 0 &&
                  !sectionTitleHit
                ) {
                  return null
                }
                const isTargetedSec = isTargetLecture && request.targetSectionId === sec.id
                let lastMarkedPage = -1
                const renderedBlocks = visibleBlocks.map(({ blk, origIndex, isSearchMatch }) => {
                  const showPage = blk.page !== lastMarkedPage
                  if (showPage) lastMarkedPage = blk.page
                  return renderBlock(blk, sec.id, origIndex, showPage, isSearchMatch)
                })

                return (
                  <section
                    key={sec.id}
                    className={`lectureSection${isTargetedSec ? ' targeted' : ''}`}
                    data-lecture-sec={sec.id}
                  >
                    <div className="lectureSectionHead">
                      <h3 className="lectureSectionTitle">
                        {renderHighlighted(sec.title, searchTokens)}
                      </h3>
                      <span className="lectureSectionPages">
                        {sec.pageEnd !== sec.pageStart
                          ? `P${sec.pageStart}–P${sec.pageEnd}`
                          : `P${sec.pageStart}`}
                      </span>
                    </div>
                    <div className="lectureSectionContent">{renderedBlocks}</div>
                  </section>
                )
              })}
            </>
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
          {currentKp && kpQuestionCount > 0 && onStartKpPractice && (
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
    </div>
  )
}
