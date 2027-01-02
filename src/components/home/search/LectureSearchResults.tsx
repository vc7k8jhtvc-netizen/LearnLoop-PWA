import { getLectureSearchSnippet, type LectureSearchScope } from '../../../lib/search'
import type { ManifestSubject, RunScopeKind } from '../../../types'
import { AlertTriangleIcon, BookOpenIcon, BookmarkIcon, PlayIcon, RefreshIcon } from '../../Icons'
import type { LectureOpenRequest } from '../../LectureDrawer'
import {
  getLectureSearchExamples,
  LECTURE_KIND_LABELS,
  renderSearchHighlighted,
  type CrossSubjectLectureHit,
} from './searchShared'

export function getLectureSearchEmptyCopy(subjectCode: string, lectureCount?: number, tableCount?: number): string {
  const exampleText = getLectureSearchExamples(subjectCode)
    .map((example) => `「${example}」`)
    .join('')
  const scopeText =
    lectureCount !== undefined && lectureCount > 0
      ? tableCount !== undefined && tableCount > 0
        ? `可离线速查 ${lectureCount} 讲 2026 精讲正文与 ${tableCount} 张规范表格`
        : `可离线速查 ${lectureCount} 讲 2026 精讲正文`
      : '可离线速查 2026 精讲正文与规范表格'
  return `输入规范参数或系统关键词（如${exampleText}），${scopeText}，并一键跳至对应页码。`
}

interface Props {
  subjectCode?: string
  lectureCount?: number
  tableCount?: number
  searchTokens: readonly string[]
  activeQuery: string
  lectureScope: LectureSearchScope
  crossSubject: boolean
  canCrossSearch: boolean
  visibleLimit: number
  isLoadingTargetLectures: boolean
  /** Cross-subject question packs are still loading, so kp-practice actions may be incomplete. */
  isCrossLoadIncomplete?: boolean
  hasLoadedTargetLectures: boolean
  targetLectureErrors: ReadonlyArray<{ sub: ManifestSubject; msg: string }>
  lectureMatches: readonly CrossSubjectLectureHit[]
  lectureQuestionsBySubject: ReadonlyMap<string, ReadonlyMap<number, number[]>>
  onRetryLectures: () => void
  onShowMore: () => void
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

export function LectureSearchResults({
  subjectCode = 'fire_technical',
  lectureCount,
  tableCount,
  searchTokens,
  activeQuery,
  lectureScope,
  crossSubject,
  canCrossSearch,
  visibleLimit,
  isLoadingTargetLectures,
  isCrossLoadIncomplete = false,
  hasLoadedTargetLectures,
  targetLectureErrors,
  lectureMatches,
  lectureQuestionsBySubject,
  onRetryLectures,
  onShowMore,
  onOpenLecture,
  onStartRun,
}: Props) {
  if (targetLectureErrors.length > 0 && !hasLoadedTargetLectures) {
    return (
      <div className="emptyState errorStateCard" style={{ marginTop: 14 }} role="alert">
        <p className="errorStateTitle">离线讲义包加载失败</p>
        <p className="errorStateDetail">{targetLectureErrors[0].msg}</p>
        <div className="errorStateActions">
          <button type="button" className="btn sm soft" onClick={onRetryLectures}>
            <RefreshIcon size={14} />
            <span>重新加载讲义</span>
          </button>
        </div>
      </div>
    )
  }

  if (isLoadingTargetLectures && !hasLoadedTargetLectures) {
    return (
      <div className="emptyState" style={{ marginTop: 14 }} role="status">
        正在加载 2026 离线讲义包…
      </div>
    )
  }

  if (searchTokens.length === 0) {
    return (
      <div className="emptyState" style={{ marginTop: 14 }}>
        {getLectureSearchEmptyCopy(subjectCode, lectureCount, tableCount)}
      </div>
    )
  }

  if (lectureMatches.length === 0) {
    return (
      <div className="emptyState" style={{ marginTop: 14 }}>
        {targetLectureErrors.length > 0 ? (
          <div role="alert">
            <p>已加载的科目中无匹配。未加载讲义：{targetLectureErrors.map(({ sub }) => sub.shortName).join('、')}</p>
            <button type="button" className="btn sm soft" onClick={onRetryLectures}>
              重试
            </button>
          </div>
        ) : isLoadingTargetLectures ? (
          '正在加载其余科目离线讲义包…'
        ) : (
          '当前条件下未检索到匹配的讲义内容，可尝试减少关键词或切换「全部内容」。'
        )}
      </div>
    )
  }

  const resultsIncomplete = isLoadingTargetLectures || isCrossLoadIncomplete

  return (
    <>
      {resultsIncomplete && (
        <div className="noticePanel" style={{ marginTop: 12 }} role="status" aria-live="polite">
          <AlertTriangleIcon size={14} />
          <span>仍有科目题库或讲义正在加载，以下结果暂不完整，加载完成后会自动更新。</span>
        </div>
      )}
      {targetLectureErrors.length > 0 && (
        <div className="noticePanel" style={{ marginTop: 12 }} role="alert">
          <AlertTriangleIcon size={14} />
          <span>部分科目讲义未加载（{targetLectureErrors.map((e) => e.sub.shortName).join('、')}），</span>
          <button type="button" className="btn sm ghost" onClick={onRetryLectures}>
            重试
          </button>
        </div>
      )}
      <div className="bankList">
        {lectureMatches.slice(0, visibleLimit).map((match) => {
          const hitKey = `${match.subjectCode}:lec:${match.lecture.kpId}`
          const kpQuestionIds = lectureQuestionsBySubject.get(match.subjectCode)?.get(match.lecture.kpId) ?? []
          const snippet = getLectureSearchSnippet(match, searchTokens)
          const chapterShort = match.lecture.chapter.includes('·')
            ? match.lecture.chapter.split('·').slice(-1)[0].trim()
            : match.lecture.chapter

          return (
            <article key={hitKey} className="bankItem lectureHitCard">
              <div className="bankItemHead">
                <div className="bankHeadLeft">
                  {crossSubject && canCrossSearch && <span className="bankSubjectTag">{match.subjectShortName}</span>}
                  <span className="lecturePageBadge">
                    <BookmarkIcon size={11} />
                    <span>P{match.page}</span>
                  </span>
                  <span className="searchMatchBadges">
                    {match.matchedKinds.slice(0, 3).map((kind) => (
                      <span key={kind} className="searchFieldBadge">
                        命中{LECTURE_KIND_LABELS[kind]}
                      </span>
                    ))}
                  </span>
                </div>
                <span className="bankStatText">本讲命中 {match.hitCount} 处</span>
              </div>

              <div className="lectureHitHeading">
                <div className="bankStem lectureHitTitle">
                  {renderSearchHighlighted(match.lecture.title, searchTokens)}
                </div>
                {(chapterShort || match.sectionTitle) && (
                  <div className="lectureHitMeta">
                    {chapterShort && <span>{chapterShort}</span>}
                    {chapterShort && match.sectionTitle && <span> · </span>}
                    {match.sectionTitle && <span>{renderSearchHighlighted(match.sectionTitle, searchTokens)}</span>}
                  </div>
                )}
              </div>

              {snippet && (
                <div className="searchSnippet">
                  <strong>{LECTURE_KIND_LABELS[match.snippetKind]}：</strong>
                  {renderSearchHighlighted(snippet, searchTokens)}
                </div>
              )}

              <div className="searchCardActions">
                {onOpenLecture && (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={(e) =>
                      onOpenLecture({
                        subjectCode: match.subjectCode,
                        kpId: match.lecture.kpId,
                        targetPage: match.page,
                        targetSectionId: match.sectionId,
                        initialSearchQuery: activeQuery,
                        initialSearchScope: lectureScope,
                        triggerEl: e.currentTarget,
                      })
                    }
                  >
                    <BookOpenIcon size={13} />
                    <span>翻看讲义 P{match.page}</span>
                  </button>
                )}
                {kpQuestionIds.length > 0 && (
                  <button
                    type="button"
                    className="btn sm soft"
                    disabled={resultsIncomplete}
                    title={resultsIncomplete ? '等待其余科目加载完成后再开始练习' : undefined}
                    onClick={() =>
                      onStartRun({
                        subjectCode: match.subjectCode,
                        title: match.lecture.title,
                        subtitle: `${match.subjectShortName} · 讲义专项 · ${kpQuestionIds.length} 题`,
                        scopeKind: 'kp',
                        questionIds: kpQuestionIds,
                      })
                    }
                  >
                    <PlayIcon size={12} />
                    <span>刷本讲真题 ({kpQuestionIds.length})</span>
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {lectureMatches.length > visibleLimit && (
        <div className="loadMoreWrap">
          <button type="button" className="btn sm soft" onClick={onShowMore}>
            加载更多（还有 {lectureMatches.length - visibleLimit} 讲）
          </button>
        </div>
      )}
    </>
  )
}
