import { isSafeDataImagePath } from '../../lib/dataContract.mjs'
import type { QuestionLectureLink } from '../../lib/lectureLink'
import { formatCorrectAnswer } from '../../lib/scoring'
import type { CaseMaterial, Question } from '../../types'
import { ExplanationText } from '../ExplanationText'
import { AlertTriangleIcon, BookOpenIcon, BookmarkIcon, EditNoteIcon } from '../Icons'
import type { LectureOpenRequest } from '../LectureDrawer'
import { OfflineSafeImage } from '../OfflineSafeImage'
import { renderSearchHighlighted } from './search/searchShared'

interface QuestionInlineDetailProps {
  question: Question
  subjectCode: string
  caseMaterial?: CaseMaterial
  lectureLink?: QuestionLectureLink | null
  noteText?: string
  highlightTokens?: readonly string[]
  onZoomImage: (src: string, alt: string, triggerEl: HTMLElement | null) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
}

/**
 * Shared inline answer/explanation disclosure panel reused by FullTextSearchTab
 * and WrongBankTab so learners can review questions without creating throwaway runs.
 */
export function QuestionInlineDetail({
  question: q,
  subjectCode,
  caseMaterial,
  lectureLink,
  noteText,
  highlightTokens = [],
  onZoomImage,
  onOpenLecture,
}: QuestionInlineDetailProps) {
  const hasTokens = highlightTokens.length > 0
  return (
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
                onZoom={onZoomImage}
              />
            ))}
        </div>
      )}
      {caseMaterial && (
        <div className="searchCaseMaterialTag">
          <strong>所属案例：</strong>
          <span>
            {caseMaterial.year}年 · {caseMaterial.title}
          </span>
        </div>
      )}
      {q.type === 'short_answer' ? (
        q.referenceAnswer?.trim() && (
          <div className="searchExpandExp searchExpandRefAns">
            <div className="searchExpandAns">参考答案（{q.maxScore ?? 4} 分）：</div>
            <ExplanationText
              text={q.referenceAnswer.trim()}
              highlightTokens={hasTokens ? highlightTokens : undefined}
            />
          </div>
        )
      ) : (
        <>
          <div className="searchExpandOptions">
            {q.options.map((opt) => (
              <div key={opt.id} className="searchExpandOpt">
                <div>
                  <b>{opt.id}.</b> {hasTokens ? renderSearchHighlighted(opt.text, highlightTokens) : opt.text}
                </div>
                {opt.imagePath && isSafeDataImagePath(opt.imagePath) && (
                  <OfflineSafeImage
                    src={opt.imagePath}
                    alt={opt.imageAltText?.trim() || `选项 ${opt.id} 配图`}
                    buttonClassName="stemImageBtn"
                    imgClassName="optImage"
                    onZoom={onZoomImage}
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
            highlightTokens={hasTokens ? highlightTokens : undefined}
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
                subjectCode,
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
      {noteText && (
        <div className="bankNotePreview">
          <EditNoteIcon size={13} className="bankNoteIcon" />
          <span>{hasTokens ? renderSearchHighlighted(noteText, highlightTokens) : noteText}</span>
        </div>
      )}
    </div>
  )
}
