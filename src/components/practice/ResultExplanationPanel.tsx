import { lazy, Suspense } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import type { SubjectiveGradeUpdate } from '../../hooks/useProgressActions'
import {
  formatCorrectAnswer,
  isSubjectiveQuestion,
  normalizeOptionIds,
  stripDuplicateReferenceAnswer,
} from '../../lib/scoring'
import { formatDisplayedAnswerIds, formatDisplayedCorrectAnswer, type DisplayedOption } from '../../lib/shuffle'
import type {
  CanonicalQuestionStat,
  DraftItem,
  GradingStatus,
  KnowledgePoint,
  Question,
  QuestionOutcome,
  SettledItem,
  SubjectPack,
} from '../../types'
import { ExplanationText } from '../ExplanationText'
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BookmarkIcon,
  CheckCircleIcon,
  PlayIcon,
  SparklesIcon,
  XCircleIcon,
} from '../Icons'
const SubjectiveRubricPanel = lazy(() =>
  import('./SubjectiveRubricPanel').then((m) => ({ default: m.SubjectiveRubricPanel })),
)

interface Props {
  pack: SubjectPack
  stats: Map<number, CanonicalQuestionStat>
  currentQuestion: Question
  currentDraft?: DraftItem
  currentSettledItem?: SettledItem
  isSettled: boolean
  shuffleOptions: boolean
  displayedOptions: DisplayedOption[]
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  currentSelected: string[]
  currentScore: {
    outcome: QuestionOutcome
    earnedScore: number
    maxScore: number
    label: string
    gradingStatus?: GradingStatus
  }
  linkedKps: KnowledgePoint[]
  autoAdvancePending: boolean
  onCancelAutoAdvance: () => void
  onOpenAiAssistant?: (mode: 'explain' | 'mistake', triggerEl: HTMLElement | null) => void
  onUpdateSubjectiveGrade?: (update: SubjectiveGradeUpdate) => void
  onOpenAiImport?: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  hasAnsweredSubjective?: boolean
  otherPendingCount?: number
  onJumpNextPending?: () => void
  onStartKpPractice?: (kp: KnowledgePoint, mode: 'all' | 'unseen' | 'wrong') => void
  onOpenLecture?: (kp: KnowledgePoint, triggerEl?: HTMLElement | null) => void
}

export function ResultExplanationPanel({
  pack,
  stats,
  currentQuestion,
  currentDraft,
  currentSettledItem,
  isSettled,
  shuffleOptions,
  displayedOptions,
  effectiveCorrectOptionIds,
  effectiveAcceptedAnswerSets,
  currentSelected,
  currentScore,
  linkedKps,
  autoAdvancePending,
  onCancelAutoAdvance,
  onOpenAiAssistant,
  onUpdateSubjectiveGrade,
  onOpenAiImport,
  hasAnsweredSubjective = true,
  otherPendingCount = 0,
  onJumpNextPending,
  onStartKpPractice,
  onOpenLecture,
}: Props) {
  const [selectedKpId, setSelectedKpId] = useState<number | null>(null)

  useEffect(() => {
    setSelectedKpId(null)
  }, [currentQuestion.id])

  const selectedKp = useMemo(() => linkedKps.find((kp) => kp.id === selectedKpId) ?? null, [linkedKps, selectedKpId])

  const primaryLectureKp = useMemo(() => {
    const refId = currentQuestion.lectureRef?.kpId
    if (refId !== undefined) {
      const matched = linkedKps.find((kp) => kp.id === refId && kp.pageStart !== null)
      if (matched) return matched
    }
    return linkedKps.find((kp) => kp.pageStart !== null) ?? null
  }, [currentQuestion.lectureRef, linkedKps])

  const selectedKpSummary = useMemo(() => {
    if (!selectedKp) return null
    let totalCount = 0
    let unseenCount = 0
    let wrongCount = 0
    for (const q of pack.questions) {
      if (q.isolated || !q.kpIds.includes(selectedKp.id)) continue
      totalCount += 1
      const st = stats.get(q.canonicalId)
      if (!st || st.attemptCount === 0) {
        unseenCount += 1
      } else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') {
        wrongCount += 1
      }
    }
    return { totalCount, unseenCount, wrongCount }
  }, [pack.questions, selectedKp, stats])

  const isSubjective = isSubjectiveQuestion(currentQuestion)
  const settledCorrectLabel = formatCorrectAnswer(effectiveCorrectOptionIds, effectiveAcceptedAnswerSets)
  const packCorrectLabel = formatCorrectAnswer(currentQuestion.correctOptionIds, currentQuestion.acceptedAnswerSets)
  const hasErrataDiff = Boolean(
    !isSubjective && isSettled && currentSettledItem && packCorrectLabel !== settledCorrectLabel,
  )
  const lectureRef = currentQuestion.lectureRef

  const subjRubricScores = isSettled ? currentSettledItem?.rubricScores : currentDraft?.rubricScores
  const subjOverride = isSettled ? currentSettledItem?.manualScoreOverride : currentDraft?.manualScoreOverride
  const subjStatus = isSettled ? currentSettledItem?.gradingStatus : currentDraft?.gradingStatus
  const subjAiComment = isSettled ? currentSettledItem?.aiComment : currentDraft?.aiComment
  const isSubjPending = isSubjective && (subjStatus === 'pending' || subjStatus === undefined)

  const bannerTone = isSubjPending ? 'pending' : currentScore.outcome

  return (
    <section className="resultPanel" aria-label={isSubjective ? '评分要点与参考答案' : '解析与关联讲义'}>
      <div className={`resultBanner ${bannerTone}`}>
        <div className="resultVerdict" role="status" aria-live="polite" aria-atomic="true" tabIndex={-1}>
          <span className="resultVerdictIcon">
            {isSubjPending ? (
              <AlertTriangleIcon size={20} />
            ) : currentScore.outcome === 'correct' ? (
              <CheckCircleIcon size={20} />
            ) : currentScore.outcome === 'wrong' ? (
              <XCircleIcon size={20} />
            ) : (
              <AlertTriangleIcon size={20} />
            )}
          </span>
          <div>
            <strong>{currentScore.label}</strong>
            {isSubjective ? (
              <div className="answerCompareRow">
                <span>
                  满分 <b className="ansPill correct">{currentScore.maxScore} 分</b>
                </span>
                <span>
                  状态{' '}
                  <b className={`ansPill ${isSubjPending ? 'skipped' : currentScore.outcome}`}>
                    {subjStatus === 'ai_assisted' ? 'AI 辅助已评' : subjStatus === 'self' ? '已自评' : '待自评'}
                  </b>
                </span>
              </div>
            ) : (
              <div className="answerCompareRow">
                <span>
                  参考答案
                  <b className="ansPill correct">
                    {shuffleOptions
                      ? formatDisplayedCorrectAnswer(
                          effectiveCorrectOptionIds,
                          effectiveAcceptedAnswerSets,
                          displayedOptions,
                        )
                      : settledCorrectLabel}
                  </b>
                  {shuffleOptions && <small className="origAnsHint">（原卷 {settledCorrectLabel}）</small>}
                  {hasErrataDiff && (
                    <small className="origAnsHint">
                      （题库勘误：
                      {shuffleOptions
                        ? `${formatDisplayedCorrectAnswer(
                            currentQuestion.correctOptionIds,
                            currentQuestion.acceptedAnswerSets,
                            displayedOptions,
                          )} / 原卷 ${packCorrectLabel}`
                        : packCorrectLabel}
                      ）
                    </small>
                  )}
                </span>
                <span>
                  你的作答
                  <b className={`ansPill ${currentScore.outcome}`}>
                    {currentSelected.length > 0
                      ? shuffleOptions
                        ? formatDisplayedAnswerIds(currentSelected, displayedOptions)
                        : normalizeOptionIds(currentSelected).join('')
                      : '未作答'}
                  </b>
                  {shuffleOptions && currentSelected.length > 0 && (
                    <small className="origAnsHint">（原卷 {normalizeOptionIds(currentSelected).join('')}）</small>
                  )}
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="resultBannerActions">
          {autoAdvancePending && (
            <div className="autoAdvanceNotice" role="status">
              <span>答对了，即将跳转下一题…</span>
              <button type="button" className="btn sm ghost" onClick={onCancelAutoAdvance}>
                留在本题
              </button>
            </div>
          )}
          {onOpenAiAssistant && (
            <>
              <button
                type="button"
                className="btn sm ai"
                aria-haspopup="dialog"
                onClick={(e) => onOpenAiAssistant('explain', e.currentTarget)}
              >
                <SparklesIcon size={14} />
                <span>AI 讲解</span>
              </button>
              <button
                type="button"
                className="btn sm soft"
                aria-haspopup="dialog"
                onClick={(e) => onOpenAiAssistant('mistake', e.currentTarget)}
              >
                <span>错因归纳</span>
              </button>
            </>
          )}
        </div>
      </div>

      {isSubjective && onUpdateSubjectiveGrade && (
        <div className="explanationBody rubricBodyWrap">
          <Suspense fallback={null}>
            <SubjectiveRubricPanel
              question={currentQuestion}
              rubricScores={subjRubricScores}
              manualScoreOverride={subjOverride}
              gradingStatus={subjStatus}
              aiComment={subjAiComment}
              onUpdateGrade={onUpdateSubjectiveGrade}
              onOpenAiImport={onOpenAiImport}
              hasAnsweredSubjective={hasAnsweredSubjective}
              otherPendingCount={otherPendingCount}
              onJumpNextPending={onJumpNextPending}
            />
          </Suspense>
        </div>
      )}

      <div className="explanationBody">
        {currentQuestion.notice && (
          <div className="noticePanel">
            <strong>{currentQuestion.notice.label}：</strong>
            {currentQuestion.notice.detail}
          </div>
        )}

        {isSubjective && currentQuestion.referenceAnswer?.trim() && (
          <div className="referenceAnswerBlock">
            <div className="explanationHeading">参考答案</div>
            <ExplanationText text={currentQuestion.referenceAnswer.trim()} />
          </div>
        )}

        {(() => {
          const cleanExplanation = isSubjective
            ? stripDuplicateReferenceAnswer(currentQuestion.referenceAnswer, currentQuestion.explanation)
            : currentQuestion.explanation.trim()
          const hasExplImages = (currentQuestion.explanationImagePaths?.length ?? 0) > 0
          if (isSubjective && !cleanExplanation && !hasExplImages) return null
          return (
            <>
              <div className="explanationHeading">{isSubjective ? '规范依据与拓展解析' : '参考解析'}</div>
              <ExplanationText
                text={cleanExplanation || '题源暂未提供解析，可点击上方 AI 讲解深度拆解本题。'}
                imagePaths={currentQuestion.explanationImagePaths}
                imageAltTexts={currentQuestion.explanationImageAltTexts}
                onImageZoom={onCancelAutoAdvance}
              />
            </>
          )
        })()}

        {linkedKps.length > 0 && (
          <>
            <div className="kpChipsBlock" role="group" aria-label="关联讲义考点">
              {linkedKps.map((kp) => {
                const isExactRef = lectureRef && lectureRef.kpId === kp.id
                const pages = isExactRef
                  ? `P${lectureRef.page}`
                  : kp.pageStart !== null
                    ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                      ? `P${kp.pageStart}–P${kp.pageEnd}`
                      : `P${kp.pageStart}`
                    : ''
                const active = selectedKpId === kp.id
                if (!onStartKpPractice) {
                  return (
                    <span key={kp.id} className="kpTagChip">
                      <BookmarkIcon size={12} />
                      <span>{kp.title}</span>
                      {pages && <em>{pages}</em>}
                    </span>
                  )
                }
                return (
                  <button
                    key={kp.id}
                    type="button"
                    className={`kpTagChip interactive${active ? ' active' : ''}`}
                    aria-expanded={active}
                    onClick={() => setSelectedKpId((prev) => (prev === kp.id ? null : kp.id))}
                  >
                    <BookmarkIcon size={12} />
                    <span>{kp.title}</span>
                    {pages && <em>{pages}</em>}
                  </button>
                )
              })}

              {primaryLectureKp && onOpenLecture && (
                <button
                  type="button"
                  className="kpLectureQuickBtn"
                  onClick={(e) => onOpenLecture(primaryLectureKp, e.currentTarget)}
                >
                  <BookOpenIcon size={12} />
                  <span>
                    翻看讲义
                    {lectureRef && lectureRef.kpId === primaryLectureKp.id
                      ? ` P${lectureRef.page}`
                      : primaryLectureKp.pageStart !== null
                        ? ` P${primaryLectureKp.pageStart}`
                        : ''}
                  </span>
                </button>
              )}
            </div>

            {selectedKp && selectedKpSummary && onStartKpPractice && (
              <div className="kpQuickPanel">
                <div className="kpQuickPanelHead">
                  <div className="kpQuickPanelHeadingWrap">
                    <span className="kpQuickPanelTitle">{selectedKp.title}</span>
                    {selectedKp.chapter && <span className="kpQuickPanelChapter">{selectedKp.chapter}</span>}
                  </div>
                  <span className="kpQuickPanelMeta">
                    共 {selectedKpSummary.totalCount} 题 · 未做 {selectedKpSummary.unseenCount} 题
                    {selectedKpSummary.wrongCount > 0 ? ` · 错题 ${selectedKpSummary.wrongCount} 题` : ''}
                  </span>
                </div>
                {selectedKp.outline && selectedKp.outline.length > 0 && (
                  <div className="kpQuickOutlineRow">
                    {selectedKp.outline.slice(0, 4).map((item, idx) => (
                      <span key={idx} className="kpQuickOutlineChip">
                        {item}
                      </span>
                    ))}
                  </div>
                )}
                <div className="kpQuickPanelActions">
                  {selectedKp.pageStart !== null && onOpenLecture && (
                    <button
                      type="button"
                      className="btn sm soft"
                      onClick={(e) => onOpenLecture(selectedKp, e.currentTarget)}
                    >
                      <BookOpenIcon size={13} />
                      <span>
                        查看讲义内容
                        {lectureRef && lectureRef.kpId === selectedKp.id ? ` (P${lectureRef.page})` : ''}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={selectedKpSummary.totalCount === 0}
                    onClick={() => onStartKpPractice(selectedKp, 'all')}
                  >
                    <PlayIcon size={12} />
                    <span>刷本讲全部 ({selectedKpSummary.totalCount})</span>
                  </button>
                  {selectedKpSummary.unseenCount > 0 && (
                    <button
                      type="button"
                      className="btn sm soft"
                      onClick={() => onStartKpPractice(selectedKp, 'unseen')}
                    >
                      仅刷未做 ({selectedKpSummary.unseenCount})
                    </button>
                  )}
                  {selectedKpSummary.wrongCount > 0 && (
                    <button
                      type="button"
                      className="btn sm soft"
                      onClick={() => onStartKpPractice(selectedKp, 'wrong')}
                    >
                      仅刷错题 ({selectedKpSummary.wrongCount})
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}
