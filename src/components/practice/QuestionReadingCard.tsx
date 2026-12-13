import { lazy, memo, Suspense } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { getQuestionMaxScore, getQuestionTypeLabel, isSubjectiveQuestion } from '../../lib/scoring'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FastForwardIcon,
  FlagIcon,
  SparklesIcon,
  StarIcon,
} from '../Icons'
import { QuestionStem } from '../QuestionStem'
import { usePracticeContext } from './PracticeContext'
import { QuestionOptionList } from './QuestionOptionList'

const SubjectiveAnswerCard = lazy(() =>
  import('./SubjectiveAnswerCard').then((m) => ({ default: m.SubjectiveAnswerCard })),
)

/**
 * Paper-like reading card displaying question metadata, notices, stem,
 * interactive options or subjective answer box, study-mode check button,
 * and desktop navigation footer.
 */
export const QuestionReadingCard = memo(function QuestionReadingCard() {
  const {
    run,
    currentQuestion: question,
    currentIndex,
    questionTransitionDir,
    questions,
    qStat,
    activeRun,
    isSettled,
    isRevealed,
    displayedOptions,
    selected,
    excluded,
    textAnswer,
    flagged,
    starred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    autoAdvanceOnCorrect,
    hasToggleFlag,
    hasToggleStar,
    hasToggleAutoAdvance,
    onToggleFlag,
    onToggleStar,
    onToggleOption,
    onToggleExclude,
    onChangeTextAnswer,
    onCheckCurrentInStudyMode,
    onToggleAutoAdvance,
    onGoToIndex,
    onSubmitClick,
    onCopyDockSettledReview: onCopyReview,
    onCancelAutoAdvance,
    onLightboxOpenChange,
  } = usePracticeContext()
  const questionsLength = questions.length
  const shuffleOptions = Boolean(run.shuffleOptions)
  const [noticeOpen, setNoticeOpen] = useState(false)

  useEffect(() => {
    setNoticeOpen(false)
  }, [question.id])

  const isSubjective = isSubjectiveQuestion(question)
  const maxScore = getQuestionMaxScore(question)
  const typeLabel = getQuestionTypeLabel(question.type, true)

  const cardClass = questionTransitionDir ? `questionCard questionCardSlide ${questionTransitionDir}` : 'questionCard'

  return (
    <article key={question.id} className={cardClass} tabIndex={-1} aria-label={`第 ${currentIndex + 1} 题`}>
      <div className="qMetaRow">
        <div className="qMetaPrimaryRow">
          <div className="qMetaQuietSummary">
            <span className="qOrdinalBadge">
              <b>{currentIndex + 1}</b>
              <small> / {questionsLength}</small>
            </span>
            <span
              className={`qMetaType${isSubjective ? ' subjective' : question.type === 'indefinite_choice' ? ' indefinite' : ''}`}
            >
              {typeLabel} {Number.isInteger(maxScore) ? maxScore : maxScore.toFixed(1)}分
            </span>
            {isSubjective && question.scoreSource === 'estimated' && (
              <span className="qScoreSourceChip" title="原卷未公布该小问细分分值，按整道案例满分分配">
                估算分
              </span>
            )}
          </div>

          <div className="qActionGroup">
            {!isSettled && activeRun && hasToggleFlag && (
              <button
                type="button"
                className={`qActionBtn${flagged ? ' flagged' : ''}`}
                aria-pressed={flagged}
                title="标记存疑以便交卷前复查（快捷键 F）"
                onClick={onToggleFlag}
              >
                <FlagIcon size={13} filled={flagged} />
                <span>{flagged ? '已标疑' : '存疑'}</span>
              </button>
            )}
            {isSettled && flagged && (
              <span className="qFlagStaticBadge">
                <FlagIcon size={12} filled />
                <span>曾标疑</span>
              </span>
            )}
            {hasToggleStar && (
              <button
                type="button"
                className={`qActionBtn${starred ? ' starred' : ''}`}
                aria-pressed={starred}
                title={starred ? '取消收藏' : '加入收藏夹'}
                onClick={onToggleStar}
              >
                <StarIcon size={13} filled={starred} />
                <span>{starred ? '已收藏' : '收藏'}</span>
              </button>
            )}
          </div>
        </div>

        {(question.sourceLabel || (qStat && qStat.attemptCount > 0) || question.notice) && (
          <div className="qMetaSecondaryRow">
            {question.sourceLabel && <span className="qSourceLabel">{question.sourceLabel}</span>}
            {qStat && qStat.attemptCount > 0 && (
              <span className={qStat.latestOutcome === 'wrong' ? 'qMetaWrong' : undefined}>
                做过 {qStat.attemptCount} 次 ·{' '}
                {isSubjective ? `未满 ${qStat.wrongCount + qStat.omissionCount}` : `错 ${qStat.wrongCount}`}
                {!isSubjective && qStat.omissionCount > 0 ? ` · 少选 ${qStat.omissionCount}` : ''}
              </span>
            )}
            {question.notice && (
              <button
                type="button"
                className="chip warn interactive"
                aria-expanded={noticeOpen}
                onClick={() => {
                  onCancelAutoAdvance()
                  setNoticeOpen((v) => !v)
                }}
              >
                <AlertTriangleIcon size={12} />
                <span>{question.notice.label}</span>
                <ChevronDownIcon size={12} className={noticeOpen ? 'rotated' : undefined} />
              </button>
            )}
          </div>
        )}
      </div>

      {question.type === 'indefinite_choice' && !isRevealed && (
        <div className="indefiniteRuleHint">
          不定项选择：每题 1–4 个符合题意，全对得 2 分；少选每个正确项得 0.5 分（最高 1.5 分）；错选得 0 分。
        </div>
      )}

      {question.notice && noticeOpen && (
        <div className="noticePanel">
          <strong>{question.notice.label}：</strong>
          {question.notice.detail}
        </div>
      )}

      <QuestionStem
        key={question.id}
        stem={question.stem}
        imagePaths={question.imagePaths}
        imageAltTexts={question.imageAltTexts}
        highlightDirection={!isSubjective}
        onOpenImage={onCancelAutoAdvance}
      />

      {isSubjective ? (
        <Suspense fallback={null}>
          <SubjectiveAnswerCard
            questionId={question.id}
            value={textAnswer}
            maxScore={maxScore}
            isSettled={isSettled}
            isStudyMode={activeRun?.mode === 'study'}
            isRevealed={isRevealed}
            rubric={question.rubric}
            onChange={onChangeTextAnswer}
            onRevealStudyAnswer={onCheckCurrentInStudyMode}
          />
        </Suspense>
      ) : (
        <>
          <QuestionOptionList
            questionId={question.id}
            questionType={question.type}
            displayedOptions={displayedOptions}
            selected={selected}
            excluded={excluded}
            isRevealed={isRevealed}
            shuffleOptions={shuffleOptions}
            effectiveCorrectOptionIds={effectiveCorrectOptionIds}
            effectiveAcceptedAnswerSets={effectiveAcceptedAnswerSets}
            resetTapToken={resetTapToken}
            onToggleOption={onToggleOption}
            onToggleExclude={onToggleExclude}
            onCancelAutoAdvance={onCancelAutoAdvance}
            onLightboxOpenChange={onLightboxOpenChange}
          />

          {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
            <div className="studyCheckWrap">
              <button
                type="button"
                className="btn lg primary full"
                disabled={selected.length === 0}
                onClick={onCheckCurrentInStudyMode}
              >
                <CheckCircleIcon size={17} />
                <span>核对本题答案</span>
              </button>
              {hasToggleAutoAdvance && onToggleAutoAdvance && (
                <div className="studyAutoAdvanceBar">
                  <button
                    type="button"
                    className={`shuffleToggleChip${autoAdvanceOnCorrect ? ' active' : ''}`}
                    aria-pressed={autoAdvanceOnCorrect}
                    onClick={onToggleAutoAdvance}
                  >
                    <FastForwardIcon size={13} />
                    <span>答对自动跳题</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <div className="desktopCardNav">
        <button
          type="button"
          className="btn soft"
          disabled={currentIndex === 0}
          onClick={() => onGoToIndex(currentIndex - 1)}
        >
          <ChevronLeftIcon size={16} />
          <span>上一题</span>
        </button>

        <span className="desktopNavHint">
          {isSubjective ? '← / → 切题 · Ctrl/Cmd+Enter 查看答案' : '← / → 切题 · Enter 核对/下题'}
        </span>

        {currentIndex < questionsLength - 1 ? (
          <button type="button" className="btn primary desktopNextBtn" onClick={() => onGoToIndex(currentIndex + 1)}>
            <span>下一题</span>
            <ChevronRightIcon size={16} />
          </button>
        ) : !isSettled ? (
          <button type="button" className="btn primary desktopNextBtn" onClick={onSubmitClick}>
            查看交卷摘要
          </button>
        ) : (
          <button type="button" className="btn ai desktopNextBtn" onClick={onCopyReview}>
            <SparklesIcon size={15} />
            <span>复制 AI 复盘</span>
          </button>
        )}
      </div>
    </article>
  )
})
