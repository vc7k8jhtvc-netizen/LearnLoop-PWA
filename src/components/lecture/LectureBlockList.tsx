import { useEffect, useState } from 'preact/hooks'
import { isSafeDataImagePath } from '../../lib/dataContract.mjs'
import { splitLectureExampleContent } from '../../lib/lectureLink'
import type { CanonicalQuestionStat, LectureBlock, LectureEntry, LectureSection, QuestionNotice } from '../../types'
import { ExplanationText } from '../ExplanationText'
import { ChevronDownIcon, EyeIcon, PlayIcon, SearchIcon } from '../Icons'
import { ImageLightbox } from '../ImageLightbox'
import { OfflineSafeImage } from '../OfflineSafeImage'
import { QuestionNoticeBadge } from '../QuestionNoticeBadge'
import {
  renderLectureHighlighted,
  resolveExampleAnswerVisible,
  resolveExampleExpanded,
  type FilteredLectureBlock,
} from './lectureDrawerHelpers'

export interface LectureQuestionMeta {
  canonicalId: number
  year: string
  questionNo: number
  isolated: boolean
  notice?: QuestionNotice
}

export interface RenderedLectureSection {
  sec: LectureSection
  sectionTitleHit: boolean
  visibleBlocks: FilteredLectureBlock[]
}

interface Props {
  lecture: LectureEntry
  subjectCode: string
  isTargetLecture: boolean
  targetPage?: number
  targetSectionId?: string
  highlightQuestionId?: number
  searchTokens: readonly string[]
  searchHitCount: number
  lectureMetaMatched: boolean
  filteredSections: readonly RenderedLectureSection[]
  maskTableNumbers: boolean
  maskableTableCellCount: number
  expandAllExamples: boolean
  expandedExamples: Readonly<Record<string, boolean>>
  revealedAnswers: Readonly<Record<string, boolean>>
  questionMetaById: ReadonlyMap<number, LectureQuestionMeta>
  stats?: ReadonlyMap<number, CanonicalQuestionStat>
  onToggleExample: (key: string, currentlyExpanded: boolean) => void
  onToggleExampleAnswer: (key: string, currentlyVisible: boolean) => void
  onDisableTableMask: () => void
  onClearSearch: () => void
  onClose: () => void
  onStartQuestionPractice?: (subjectCode: string, questionId: number) => void
}

function LectureBlockImages({ imagePaths, imageAltTexts }: { imagePaths?: string[]; imageAltTexts?: string[] }) {
  const [zoom, setZoom] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(null)

  useEffect(() => {
    setZoom(null)
  }, [imagePaths])

  const validImages = (imagePaths ?? [])
    .map((src, idx) => ({ src, idx }))
    .filter((item) => isSafeDataImagePath(item.src))
  if (validImages.length === 0) return null

  return (
    <>
      <div className={`explanationImages lectureBlockImages${validImages.length > 1 ? ' multi' : ''}`}>
        {validImages.map(({ src, idx }) => {
          const altText = imageAltTexts?.[idx]?.trim() || `讲义配图 ${idx + 1}`
          return (
            <OfflineSafeImage
              key={`${src}-${idx}`}
              src={src}
              alt={altText}
              buttonClassName="explanationImageBtn"
              imgClassName="explanationImage"
              onZoom={(zoomSrc, zoomAlt, triggerEl) => setZoom({ src: zoomSrc, alt: zoomAlt, triggerEl })}
              buttonChildren={
                <span className="lectureImageZoomHint" aria-hidden="true">
                  <SearchIcon size={11} />
                </span>
              }
            />
          )
        })}
      </div>
      {zoom && <ImageLightbox src={zoom.src} alt={zoom.alt} triggerEl={zoom.triggerEl} onClose={() => setZoom(null)} />}
    </>
  )
}

export function LectureBlockList({
  lecture,
  subjectCode,
  isTargetLecture,
  targetPage,
  targetSectionId,
  highlightQuestionId,
  searchTokens,
  searchHitCount,
  lectureMetaMatched,
  filteredSections,
  maskTableNumbers,
  maskableTableCellCount,
  expandAllExamples,
  expandedExamples,
  revealedAnswers,
  questionMetaById,
  stats,
  onToggleExample,
  onToggleExampleAnswer,
  onDisableTableMask,
  onClearSearch,
  onClose,
  onStartQuestionPractice,
}: Props) {
  function renderBlock(blk: LectureBlock, secId: string, bIdx: number, showPageBadge: boolean, isSearchMatch: boolean) {
    const blkKey = `${secId}-${bIdx}`
    const isLinkedMatch = Boolean(
      isTargetLecture && highlightQuestionId && blk.linkedQuestionId === highlightQuestionId,
    )
    const isTargetPageHit = Boolean(isTargetLecture && targetPage && blk.page === targetPage && showPageBadge)

    if (blk.kind === 'heading') {
      const hasImages = Boolean(blk.imagePaths && blk.imagePaths.length > 0)
      return (
        <div
          key={blkKey}
          className="lectureHeadingWrap"
          data-linked-qid={blk.linkedQuestionId}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          <h4 className="lectureSubHeading">{renderLectureHighlighted(blk.text, searchTokens)}</h4>
          {hasImages && <LectureBlockImages imagePaths={blk.imagePaths} imageAltTexts={blk.imageAltTexts} />}
        </div>
      )
    }

    if (blk.kind === 'note') {
      return (
        <div
          key={blkKey}
          className={`lectureNoteCallout${isTargetPageHit ? ' targeted' : ''}`}
          data-linked-qid={blk.linkedQuestionId}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          {renderLectureHighlighted(blk.text, searchTokens)}
          <LectureBlockImages imagePaths={blk.imagePaths} imageAltTexts={blk.imageAltTexts} />
        </div>
      )
    }

    if (blk.kind === 'table') {
      return (
        <div
          key={blkKey}
          className={`lectureTableBlock${isTargetPageHit ? ' targeted' : ''}`}
          data-linked-qid={blk.linkedQuestionId}
          data-lecture-page={showPageBadge ? blk.page : undefined}
        >
          {showPageBadge && <span className="lecturePageMarker">P{blk.page}</span>}
          <ExplanationText
            text={blk.text}
            structuredTable={blk.table}
            highlightTokens={searchTokens}
            maskTableNumbers={maskTableNumbers}
          />
          <LectureBlockImages imagePaths={blk.imagePaths} imageAltTexts={blk.imageAltTexts} />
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
        blk.linkedQuestionId && qMeta && !qMeta.isolated && onStartQuestionPractice && !isLinkedMatch,
      )
      const answerSearchHit = Boolean(
        answer && searchTokens.length > 0 && searchTokens.some((tok) => answer.toLowerCase().includes(tok)),
      )
      const answerVisible = resolveExampleAnswerVisible({
        key: blkKey,
        overrides: revealedAnswers,
        isLinkedMatch,
        answerSearchHit,
      })
      const hasBlockImages = Boolean(blk.imagePaths && blk.imagePaths.length > 0)
      const hasBodyContent = Boolean(
        body || answer || canPracticeLinked || hasBlockImages || (qMeta?.notice && answerVisible),
      )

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
            onClick={() => onToggleExample(blkKey, expanded)}
          >
            <span className="lectureExampleHead">
              <span className={`lectureExampleTag${isLinkedMatch ? ' exact' : ''}`}>
                {isLinkedMatch ? '本题原题' : qMeta ? `题库 ${qMeta.year} #${qMeta.questionNo}` : '随堂例题'}
              </span>
              {linkedStatusLabel && (
                <span className={`lectureExampleStatus ${linkedStatusTone}`}>{linkedStatusLabel}</span>
              )}
              {qMeta?.notice && (
                <QuestionNoticeBadge
                  notice={qMeta.notice}
                  hint={answerVisible ? '展开查看详细说明' : '查看答案后显示详细说明'}
                  className="lectureExampleNotice"
                />
              )}
              <span className="lectureExamplePage">P{blk.page}</span>
              <span className="lectureExampleStem">{renderLectureHighlighted(stem, searchTokens)}</span>
            </span>
            <ChevronDownIcon size={15} className={`lectureExampleChevron${expanded ? ' open' : ''}`} />
          </button>
          {expanded && hasBodyContent && (
            <div className="lectureExampleBody">
              {body && <p className="lectureExampleText">{renderLectureHighlighted(body, searchTokens)}</p>}
              <LectureBlockImages imagePaths={blk.imagePaths} imageAltTexts={blk.imageAltTexts} />
              {qMeta?.notice && answerVisible && (
                <div className="noticePanel lectureExampleNoticePanel">
                  <strong>{qMeta.notice.label}：</strong>
                  {qMeta.notice.detail}
                </div>
              )}
              {answer && answerVisible && (
                <div className="lectureExampleAnswerBox">{renderLectureHighlighted(answer, searchTokens)}</div>
              )}
              {(answer || canPracticeLinked) && (
                <div className="lectureExampleBodyFoot">
                  {answer && (
                    <button
                      type="button"
                      className={`btn sm ghost lectureExampleAnsBtn${answerVisible ? ' active' : ''}`}
                      aria-expanded={answerVisible}
                      onClick={() => onToggleExampleAnswer(blkKey, answerVisible)}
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
                        onStartQuestionPractice(subjectCode, blk.linkedQuestionId!)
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
      <div
        key={blkKey}
        className={`lecturePara${isTargetPageHit ? ' targeted' : ''}${isLinkedMatch ? ' exactMatch' : ''}`}
        data-linked-qid={blk.linkedQuestionId}
        data-lecture-page={showPageBadge ? blk.page : undefined}
      >
        {showPageBadge && <span className="lecturePageMarker">P{blk.page}</span>}
        {renderLectureHighlighted(blk.text, searchTokens)}
        <LectureBlockImages imagePaths={blk.imagePaths} imageAltTexts={blk.imageAltTexts} />
      </div>
    )
  }

  const sectionsToRender: readonly RenderedLectureSection[] =
    searchTokens.length > 0 && searchHitCount === 0 && lectureMetaMatched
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

  return (
    <>
      {maskTableNumbers && maskableTableCellCount > 0 && (
        <div className="lectureClozeBanner" role="status">
          <span>数字挖空背诵已开启：点击表格中的「···」逐个揭晓规范数值</span>
          <button type="button" className="lectureSearchShowAllBtn" onClick={onDisableTableMask}>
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
          <button type="button" className="lectureSearchShowAllBtn" onClick={onClearSearch}>
            显示本讲全文
          </button>
        </div>
      )}
      {sectionsToRender.map(({ sec, sectionTitleHit, visibleBlocks }) => {
        if (searchTokens.length > 0 && searchHitCount > 0 && visibleBlocks.length === 0 && !sectionTitleHit) {
          return null
        }
        const isTargetedSec = isTargetLecture && targetSectionId === sec.id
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
              <h3 className="lectureSectionTitle">{renderLectureHighlighted(sec.title, searchTokens)}</h3>
              <span className="lectureSectionPages">
                {sec.pageEnd !== sec.pageStart ? `P${sec.pageStart}–P${sec.pageEnd}` : `P${sec.pageStart}`}
              </span>
            </div>
            <div className="lectureSectionContent">{renderedBlocks}</div>
          </section>
        )
      })}
    </>
  )
}
