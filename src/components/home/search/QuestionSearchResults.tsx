import { useEffect, useState } from 'preact/hooks'
import { isSafeDataImagePath } from '../../../lib/dataContract.mjs'
import { resolveQuestionLectureLink } from '../../../lib/lectureLink'
import { formatCorrectAnswer, getQuestionTypeLabel } from '../../../lib/scoring'
import { getQuestionSearchSnippet } from '../../../lib/search'
import type { CanonicalQuestionStat, KnowledgePoint, RunScopeKind, StarredQuestionRecord } from '../../../types'
import { ExplanationText } from '../../ExplanationText'
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BookmarkIcon,
  ChevronDownIcon,
  EditNoteIcon,
  PlayIcon,
  StarIcon,
} from '../../Icons'
import { ImageLightbox } from '../../ImageLightbox'
import type { LectureOpenRequest } from '../../LectureDrawer'
import { OfflineSafeImage } from '../../OfflineSafeImage'
import { MATCH_FIELD_LABELS, renderSearchHighlighted, type CrossSubjectSearchHit } from './searchShared'

interface Props {
  searchTokens: readonly string[]
  searchMatches: readonly CrossSubjectSearchHit[]
  visibleLimit: number
  crossSubject: boolean
  canCrossSearch: boolean
  searchExpandedIds: Readonly<Record<string, boolean>>
  stats: Map<number, CanonicalQuestionStat>
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  starredQuestions?: Record<string, StarredQuestionRecord>
  kpMapBySubject: ReadonlyMap<string, Map<number, KnowledgePoint>>
  onToggleExpand: (expandKey: string) => void
  onShowMore: () => void
  onToggleStar?: (canonicalId: number) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onStartRun: (opts: {
    subjectCode: string
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
    paperYear?: string
    isFullPaper?: boolean
    timerLimitSec?: number
  }) => void
}

export function QuestionSearchResults({
  searchTokens,
  searchMatches,
  visibleLimit,
  crossSubject,
  canCrossSearch,
  searchExpandedIds,
  stats,
  statsBySubject,
  starredQuestions,
  kpMapBySubject,
  onToggleExpand,
  onShowMore,
  onToggleStar,
  onOpenLecture,
  onStartRun,
}: Props) {
  const [zoomImage, setZoomImage] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(null)
  const searchTokenKey = searchTokens.join('\0')

  useEffect(() => {
    setZoomImage(null)
  }, [searchTokenKey])

  if (searchTokens.length === 0) {
    return (
      <div className="emptyState" style={{ marginTop: 14 }}>
        输入规范数字或考点词（如「防火间距」「高位消防水箱」「200mm」），可跨年份离线检索全科真题并一键组卷对比。
      </div>
    )
  }

  if (searchMatches.length === 0) {
    return (
      <div className="emptyState" style={{ marginTop: 14 }}>
        当前筛选条件下未检索到匹配题目，可尝试减少关键词或切换「全部字段」。
      </div>
    )
  }

  return (
    <>
      <div className="bankList">
        {searchMatches.slice(0, visibleLimit).map((match) => {
          const q = match.question
          const snippet = getQuestionSearchSnippet(match, searchTokens)
          const expandKey = `${match.subjectCode}:${q.id}`
          const subjectStats = statsBySubject?.[match.subjectCode] ?? stats
          const st = subjectStats.get(q.canonicalId)
          const expanded = Boolean(searchExpandedIds[expandKey])
          const isStarred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
          const subjectKpMap = kpMapBySubject.get(match.subjectCode)
          const lectureLink = onOpenLecture && subjectKpMap ? resolveQuestionLectureLink(q, subjectKpMap) : null

          return (
            <article key={expandKey} className="bankItem">
              <div className="bankItemHead">
                <div className="bankHeadLeft">
                  <span
                    className={`typeBadge ${
                      q.type === 'short_answer'
                        ? 'subjective'
                        : q.type === 'indefinite_choice'
                          ? 'indefinite'
                          : q.type === 'multiple_choice'
                            ? 'multi'
                            : 'single'
                    }`}
                  >
                    {getQuestionTypeLabel(q.type, true)}
                  </span>
                  {crossSubject && canCrossSearch && <span className="bankSubjectTag">{match.subjectShortName}</span>}
                  <span className="bankSource">{q.sourceLabel}</span>
                  <span className="searchMatchBadges">
                    {match.matchedFields.map((field) => (
                      <span key={field} className="searchFieldBadge">
                        命中{MATCH_FIELD_LABELS[field]}
                      </span>
                    ))}
                  </span>
                </div>
                {st && st.attemptCount > 0 && (
                  <span className="bankStatText">
                    作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                  </span>
                )}
              </div>

              <div className="bankStem">{renderSearchHighlighted(q.stem, searchTokens)}</div>

              {snippet && match.snippetField && (
                <div className="searchSnippet">
                  <strong>{MATCH_FIELD_LABELS[match.snippetField]}：</strong>
                  {renderSearchHighlighted(snippet, searchTokens)}
                </div>
              )}

              <div className="searchCardActions">
                <button
                  type="button"
                  className="btn sm soft"
                  aria-expanded={expanded}
                  onClick={() => onToggleExpand(expandKey)}
                >
                  <span>{expanded ? '收起解析' : '查看答案与解析'}</span>
                  <ChevronDownIcon size={14} className={expanded ? 'rotated' : undefined} />
                </button>
                {onToggleStar && (
                  <button
                    type="button"
                    className={`qActionBtn${isStarred ? ' starred' : ''}`}
                    aria-pressed={isStarred}
                    onClick={() => onToggleStar(q.canonicalId)}
                  >
                    <StarIcon size={12} filled={isStarred} />
                    <span>{isStarred ? '已收藏' : '收藏'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() =>
                    onStartRun({
                      subjectCode: match.subjectCode,
                      title: `检索单题 · ${q.sourceLabel}`,
                      subtitle: `${match.subjectShortName} · 1 题`,
                      scopeKind: 'search',
                      questionIds: [q.id],
                    })
                  }
                >
                  <PlayIcon size={12} />
                  <span>单题开练</span>
                </button>
              </div>

              {expanded && (
                <div className="searchExpandPanel">
                  {q.notice && (
                    <div className="noticePanel searchNoticePanel">
                      <AlertTriangleIcon size={13} />
                      <span>
                        <strong>{q.notice.label}：</strong>
                        {q.notice.detail}
                      </span>
                    </div>
                  )}
                  {q.imagePaths && q.imagePaths.length > 0 && (
                    <div className="stemImages">
                      {q.imagePaths
                        .map((src, idx) => ({ src, idx }))
                        .filter((item) => isSafeDataImagePath(item.src))
                        .map(({ src, idx }) => (
                          <OfflineSafeImage
                            key={idx}
                            src={src}
                            alt={q.imageAltTexts?.[idx] || `题图 ${idx + 1}`}
                            buttonClassName="stemImageBtn"
                            imgClassName="stemImage"
                            onZoom={(imgSrc, alt, triggerEl) => setZoomImage({ src: imgSrc, alt, triggerEl })}
                          />
                        ))}
                    </div>
                  )}
                  {match.caseMaterial && (
                    <div className="searchCaseMaterialTag">
                      <strong>所属案例：</strong>
                      <span>
                        {match.caseMaterial.year}年 · {match.caseMaterial.title}
                      </span>
                    </div>
                  )}
                  {q.type === 'short_answer' ? (
                    q.referenceAnswer?.trim() && (
                      <div className="searchExpandExp searchExpandRefAns">
                        <div className="searchExpandAns">参考答案（{q.maxScore ?? 4} 分）：</div>
                        <ExplanationText text={q.referenceAnswer.trim()} highlightTokens={searchTokens} />
                      </div>
                    )
                  ) : (
                    <>
                      <div className="searchExpandOptions">
                        {q.options.map((opt) => (
                          <div key={opt.id} className="searchExpandOpt">
                            <div>
                              <b>{opt.id}.</b> {renderSearchHighlighted(opt.text, searchTokens)}
                            </div>
                            {opt.imagePath && isSafeDataImagePath(opt.imagePath) && (
                              <OfflineSafeImage
                                src={opt.imagePath}
                                alt={`选项 ${opt.id} 配图`}
                                buttonClassName="stemImageBtn"
                                imgClassName="optImage"
                                onZoom={(imgSrc, alt, triggerEl) => setZoomImage({ src: imgSrc, alt, triggerEl })}
                              />
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="searchExpandAns">
                        参考答案：
                        <b>{formatCorrectAnswer(q.correctOptionIds, q.acceptedAnswerSets)}</b>
                      </div>
                    </>
                  )}
                  {(q.explanation.trim() || (q.explanationImagePaths && q.explanationImagePaths.length > 0)) && (
                    <div className="searchExpandExp">
                      <ExplanationText
                        text={q.explanation.trim()}
                        highlightTokens={searchTokens}
                        imagePaths={q.explanationImagePaths}
                        imageAltTexts={q.explanationImageAltTexts}
                      />
                    </div>
                  )}
                  {lectureLink && onOpenLecture && (
                    <div className="searchExpandLectureRow">
                      <span className="kpTagChip">
                        <BookmarkIcon size={12} />
                        <span>{lectureLink.kp.title}</span>
                        <em>{lectureLink.pageLabel}</em>
                      </span>
                      <button
                        type="button"
                        className="kpLectureQuickBtn"
                        onClick={(e) =>
                          onOpenLecture({
                            subjectCode: match.subjectCode,
                            kpId: lectureLink.kp.id,
                            targetPage: lectureLink.page,
                            targetSectionId: lectureLink.sectionId,
                            highlightQuestionId: lectureLink.highlightQuestionId,
                            matchType: lectureLink.matchType,
                            triggerEl: e.currentTarget,
                          })
                        }
                      >
                        <BookOpenIcon size={12} />
                        <span>翻看讲义 {lectureLink.pageLabel}</span>
                      </button>
                    </div>
                  )}
                  {match.noteText && (
                    <div className="bankNotePreview">
                      <EditNoteIcon size={13} className="bankNoteIcon" />
                      <span>{renderSearchHighlighted(match.noteText, searchTokens)}</span>
                    </div>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>
      {searchMatches.length > visibleLimit && (
        <div className="loadMoreWrap">
          <button type="button" className="btn sm soft" onClick={onShowMore}>
            加载更多（还有 {searchMatches.length - visibleLimit} 题）
          </button>
        </div>
      )}
      {zoomImage && (
        <ImageLightbox
          src={zoomImage.src}
          alt={zoomImage.alt}
          triggerEl={zoomImage.triggerEl}
          onClose={() => setZoomImage(null)}
        />
      )}
    </>
  )
}
