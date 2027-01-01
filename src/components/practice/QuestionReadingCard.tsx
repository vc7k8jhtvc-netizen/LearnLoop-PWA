import { lazy, memo, Suspense } from 'preact/compat'
import { getQuestionMaxScore, getQuestionTypeLabel, isSubjectiveQuestion } from '../../lib/scoring'
import { getQuestionNoticeTone } from '../../lib/questionNotice'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FastForwardIcon,
  FlagIcon,
  StarIcon,
} from '../Icons'
import { QuestionStem } from '../QuestionStem'
import {
  usePracticeActionsContext,
  usePracticeChromeContext,
  usePracticeDraftContext,
  usePracticeSessionContext,
} from './PracticeContext'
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
    currentSettledItem,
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
    flagged,
    starred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    autoAdvanceOnCorrect,
    instantCheckSingleChoice,
    hasPrevQuestion,
    hasNextQuestion,
    canQuickSubmit,
    otherPendingCount,
  } = usePracticeSessionContext()
  const { hasToggleFlag, hasToggleStar, hasToggleAutoAdvance, hasToggleInstantCheck } = usePracticeChromeContext()
  const {
    onToggleFlag,
    onToggleStar,
    onToggleOption,
    onToggleExclude,
    onCheckCurrentInStudyMode,
    onToggleAutoAdvance,
    onToggleInstantCheckSingleChoice,
    onGoPrev,
    onGoNext,
    onJumpNextPending,
    onScrollToSettledReport,
    onSubmitClick,
    onQuickSubmit,
    onCancelAutoAdvance,
    onLightboxOpenChange,
  } = usePracticeActionsContext()
  const { textAnswer, onChangeTextAnswer, onBlurTextAnswer } = usePracticeDraftContext()
  const questionsLength = questions.length
  const shuffleOptions = Boolean(run.shuffleOptions)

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
              <span
                className={`chip ${getQuestionNoticeTone(question.notice.level)}`}
                data-notice-level={question.notice.level}
                title={isRevealed ? question.notice.label : '核对答案或交卷后将在解析区显示详细说明'}
              >
                <AlertTriangleIcon size={12} />
                <span>{isRevealed ? question.notice.label : `${question.notice.label}（核对后看详情）`}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {question.type === 'indefinite_choice' && !isRevealed && (
        <div className="indefiniteRuleHint">
          不定项选择：每题 1–4 个符合题意，全对得 2 分；少选每个正确项得 0.5 分（最高 1.5 分）；错选得 0 分。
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
            onBlur={onBlurTextAnswer}
            onRevealStudyAnswer={onCheckCurrentInStudyMode}
          />
          {isSettled &&
            currentSettledItem?.otherAnswers?.map((answer, index) => (
              <details key={answer} className="noticePanel">
                <summary>其他设备的不同作答 {index + 1}（未计入本题评分）</summary>
                <p className="subjectiveReadonlyText">{answer || '（未填写文字作答）'}</p>
              </details>
            ))}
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
            instantCheckSingleChoice={Boolean(!isSettled && activeRun?.mode === 'study' && instantCheckSingleChoice)}
            isTimedRun={Boolean(run.timerLimitSec && run.timerLimitSec > 0)}
            effectiveCorrectOptionIds={effectiveCorrectOptionIds}
            effectiveAcceptedAnswerSets={effectiveAcceptedAnswerSets}
            resetTapToken={resetTapToken}
            onToggleOption={onToggleOption}
            onToggleExclude={onToggleExclude}
            onCancelAutoAdvance={onCancelAutoAdvance}
            onLightboxOpenChange={onLightboxOpenChange}
          />

          {!isSettled && activeRun?.mode === 'study' && (
            <div className="studyCheckWrap">
              {!isRevealed && (
                <button
                  type="button"
                  className="btn lg primary full"
                  disabled={selected.length === 0}
                  onClick={onCheckCurrentInStudyMode}
                >
                  <CheckCircleIcon size={17} />
                  <span>核对本题答案</span>
                </button>
              )}
              {(hasToggleInstantCheck || hasToggleAutoAdvance) && (
                <div className="studyAutoAdvanceBar">
                  {hasToggleInstantCheck && onToggleInstantCheckSingleChoice && (
                    <button
                      type="button"
                      className={`shuffleToggleChip${instantCheckSingleChoice ? ' active' : ''}`}
                      aria-pressed={instantCheckSingleChoice}
                      onClick={onToggleInstantCheckSingleChoice}
                    >
                      <CheckCircleIcon size={13} />
                      <span>单选即核</span>
                    </button>
                  )}
                  {hasToggleAutoAdvance && onToggleAutoAdvance && (
                    <button
                      type="button"
                      className={`shuffleToggleChip${autoAdvanceOnCorrect ? ' active' : ''}`}
                      aria-pressed={autoAdvanceOnCorrect}
                      onClick={onToggleAutoAdvance}
                    >
                      <FastForwardIcon size={13} />
                      <span>答对自动跳题</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <div className="desktopCardNav">
        <button type="button" className="btn soft" disabled={!hasPrevQuestion} onClick={onGoPrev}>
          <ChevronLeftIcon size={16} />
          <span>上一题</span>
        </button>

        <span className="desktopNavHint">
          {isSubjective ? '← / → 切题 · Ctrl/Cmd+Enter 查看答案' : '← / → 切题 · Enter 核对/下题'}
        </span>

        {hasNextQuestion ? (
          <button type="button" className="btn primary desktopNextBtn" onClick={onGoNext}>
            <span>下一题</span>
            <ChevronRightIcon size={16} />
          </button>
        ) : !isSettled ? (
          canQuickSubmit ? (
            <button type="button" className="btn primary desktopNextBtn" onClick={onQuickSubmit}>
              完成交卷
            </button>
          ) : (
            <button type="button" className="btn primary desktopNextBtn" onClick={onSubmitClick}>
              查看交卷摘要
            </button>
          )
        ) : otherPendingCount > 0 ? (
          <button type="button" className="btn primary desktopNextBtn" onClick={onJumpNextPending}>
            下一道待评题（剩 {otherPendingCount} 题）
          </button>
        ) : (
          <button type="button" className="btn soft desktopNextBtn" onClick={onScrollToSettledReport}>
            回到成绩报告
          </button>
        )}
      </div>
    </article>
  )
})
