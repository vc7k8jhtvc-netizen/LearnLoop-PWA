import type { KnowledgePoint, KnowledgePointAdaptiveStat } from '../../types'
import { adaptiveStatLabel } from '../../lib/adaptive'
import type { KpSummary } from '../../lib/stats'
import { BookOpenIcon, BookmarkIcon, CheckIcon, ChevronRightIcon } from '../Icons'

interface Props {
  kp: KnowledgePoint
  summary?: KpSummary
  adaptive?: KnowledgePointAdaptiveStat
  isSelected: boolean
  onToggleSelection: (kpId: number) => void
  onOpenLecture?: (kp: KnowledgePoint, triggerEl?: HTMLElement | null) => void
  onStartKp: (kpId: number, kpTitle: string) => void
}

export function KnowledgePointRow({
  kp,
  summary,
  adaptive,
  isSelected,
  onToggleSelection,
  onOpenLecture,
  onStartKp,
}: Props) {
  const totalCount = summary?.totalCount ?? 0
  const unseenCount = summary?.unseenCount ?? 0
  const wrongCount = summary?.wrongCount ?? 0
  const hasQuestions = totalCount > 0
  const doneCount = totalCount - unseenCount
  const donePct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0
  const pages =
    kp.pageStart !== null
      ? kp.pageEnd && kp.pageEnd !== kp.pageStart
        ? 'P' + kp.pageStart + '–P' + kp.pageEnd
        : 'P' + kp.pageStart
      : ''
  const chapterShort = kp.chapter
    ? kp.chapter.includes('·')
      ? kp.chapter.split('·').slice(-1)[0].trim()
      : kp.chapter
    : ''
  const outlinePreview = kp.outline && kp.outline.length > 0 ? kp.outline.slice(0, 3).join(' · ') : ''

  const mainContent = (
    <span className="kpMain">
      {chapterShort && <span className="kpChapterLabel">{chapterShort}</span>}
      <span className="kpTitle">{kp.title}</span>
      {outlinePreview && <span className="kpOutlineHint">{outlinePreview}</span>}
      <span className="kpSub">
        {hasQuestions ? (
          <>
            <span className="kpMetaChip">{totalCount} 题</span>
            <span className="kpMetaChip">未做 {unseenCount}</span>
            {wrongCount > 0 && <span className="kpMetaChip wrong">错题 {wrongCount}</span>}
            {adaptive && adaptive.attemptCount > 0 && (
              <span className={'kpMetaChip adaptive ' + adaptive.status}>{adaptiveStatLabel(adaptive)}</span>
            )}
          </>
        ) : (
          <span className="kpMetaChip lectureOnly">纯讲义 · 暂无近6年真题</span>
        )}
        {pages && (
          <span className="kpMetaChip page">
            <BookmarkIcon size={11} />
            {pages}
          </span>
        )}
      </span>
      {hasQuestions && (
        <span className="miniTrack kpMiniTrack" aria-hidden="true">
          <span className="miniFill" style={{ width: donePct + '%' }} />
        </span>
      )}
    </span>
  )

  return (
    <div className={'kpRow' + (isSelected ? ' selected' : '') + (!hasQuestions ? ' lectureOnlyRow' : '')}>
      {hasQuestions ? (
        <button
          type="button"
          className="kpSelectBtn"
          aria-pressed={isSelected}
          title={
            isSelected
              ? `取消选择${kp.pageStart !== null ? '本讲' : '本考点'}`
              : `选择${kp.pageStart !== null ? '本讲' : '本考点'}，加入合并开练`
          }
          onClick={() => onToggleSelection(kp.id)}
        >
          <span className="srOnly">选择{kp.pageStart !== null ? '本讲' : '本考点'}：</span>
          <span className="kpCheck" aria-hidden="true">
            <CheckIcon size={13} strokeWidth={2.6} />
          </span>
          {mainContent}
        </button>
      ) : (
        <button
          type="button"
          className="kpSelectBtn lectureOnly"
          title={'阅读 ' + kp.title + ' 离线讲义'}
          onClick={(e) => onOpenLecture?.(kp, e.currentTarget)}
        >
          <span className="kpCheck lectureOnlyIcon" aria-hidden="true">
            <BookOpenIcon size={13} />
          </span>
          {mainContent}
        </button>
      )}
      <div className="kpRowActions">
        {kp.pageStart !== null && onOpenLecture && (
          <button
            type="button"
            className={'btn sm ' + (hasQuestions ? 'ghost' : 'soft') + ' kpLectureBtn'}
            aria-label={hasQuestions ? '查看 ' + kp.title + ' 讲义' : '阅读讲义：' + kp.title}
            onClick={(e) => onOpenLecture(kp, e.currentTarget)}
          >
            <BookOpenIcon size={13} />
            <span>{hasQuestions ? '讲义' : '阅读讲义'}</span>
          </button>
        )}
        {hasQuestions && (
          <button type="button" className="btn sm soft kpStartBtn" onClick={() => onStartKp(kp.id, kp.title)}>
            <span>{kp.pageStart !== null ? '刷本讲' : '刷本考点'}</span>
            <ChevronRightIcon size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
