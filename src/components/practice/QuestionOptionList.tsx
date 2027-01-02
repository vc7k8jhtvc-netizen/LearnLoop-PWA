import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { OptionTap } from '../../hooks/progress/shared'
import type { DisplayedOption } from '../../lib/shuffle'
import type { Question } from '../../types'
import { isSafeDataImagePath } from '../../lib/dataContract.mjs'
import { isMultiSelectQuestionType, selectAnswerSetForReview } from '../../lib/scoring'
import { ImageLightbox } from '../ImageLightbox'
import { CheckIcon, XIcon } from '../Icons'

interface Props {
  questionId: number
  questionType: Question['type']
  displayedOptions: DisplayedOption[]
  selected: string[]
  excluded: string[]
  isRevealed: boolean
  shuffleOptions: boolean
  instantCheckSingleChoice?: boolean
  isTimedRun?: boolean
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  resetTapToken: number
  onToggleOption: (optionId: string) => OptionTap | undefined
  onToggleExclude: (optionId: string, tap?: OptionTap) => void
  onCancelAutoAdvance: () => void
  onLightboxOpenChange: (open: boolean) => void
}

/**
 * Interactive option list supporting selection, 300ms double-tap exclusion,
 * answer reveal styling, and option image zoom lightbox.
 */
export function QuestionOptionList({
  questionId,
  questionType,
  displayedOptions,
  selected,
  excluded,
  isRevealed,
  shuffleOptions,
  instantCheckSingleChoice = false,
  isTimedRun = false,
  effectiveCorrectOptionIds,
  effectiveAcceptedAnswerSets,
  resetTapToken,
  onToggleOption,
  onToggleExclude,
  onCancelAutoAdvance,
  onLightboxOpenChange,
}: Props) {
  const [zoomOptImage, setZoomOptImage] = useState<{
    src: string
    alt: string
    triggerEl: HTMLElement | null
  } | null>(null)
  const [failedOptionImages, setFailedOptionImages] = useState<Record<string, boolean>>({})
  const [retryCounters, setRetryCounters] = useState<Record<string, number>>({})

  const lastTapRef = useRef<{
    questionId: number
    optionId: string
    time: number
    tap: OptionTap
  } | null>(null)
  const optionsRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    lastTapRef.current = null
    setZoomOptImage(null)
    setFailedOptionImages({})
    setRetryCounters({})
    onLightboxOpenChange(false)
    optionsRef.current?.querySelectorAll<HTMLElement>('[data-pointer-focus="true"]').forEach((el) => {
      delete el.dataset.pointerFocus
    })
  }, [questionId, onLightboxOpenChange])

  useEffect(() => {
    lastTapRef.current = null
  }, [resetTapToken])

  const referenceAnswer = useMemo(
    () => selectAnswerSetForReview(questionType, selected, effectiveCorrectOptionIds, effectiveAcceptedAnswerSets),
    [questionType, selected, effectiveCorrectOptionIds, effectiveAcceptedAnswerSets],
  )

  if (questionType === 'short_answer') {
    return null
  }

  function getOptionStateClass(optId: string): string {
    const isChosen = selected.includes(optId)
    if (!isRevealed) {
      if (isChosen) return 'selected'
      if (excluded.includes(optId)) return 'excluded'
      return ''
    }

    const inAnyCorrect = referenceAnswer.includes(optId)

    if (isChosen && inAnyCorrect) return 'correctChoice'
    if (isChosen && !inAnyCorrect) return 'wrongChoice'
    if (!isChosen && inAnyCorrect) return 'missedCorrect'
    return ''
  }

  function renderOptionStatusMark(stateCls: string) {
    if (stateCls === 'correctChoice') {
      return (
        <span className="optEndMark correct">
          <CheckIcon size={16} strokeWidth={2.6} />
          <span className="srOnly">已选，正确</span>
        </span>
      )
    }
    if (stateCls === 'wrongChoice') {
      return (
        <span className="optEndMark wrong">
          <XIcon size={16} strokeWidth={2.5} />
          <span className="srOnly">已选，错误</span>
        </span>
      )
    }
    if (stateCls === 'excluded') {
      return <span className="optExcludedPill">已排除</span>
    }
    if (stateCls === 'missedCorrect') {
      return <span className="optMissedPill">{isMultiSelectQuestionType(questionType) ? '漏选' : '正解'}</span>
    }
    return null
  }

  function handleOptionButtonClick(optionId: string) {
    if (isRevealed) return
    if (instantCheckSingleChoice && questionType === 'single_choice') {
      lastTapRef.current = null
      onToggleOption(optionId)
      return
    }
    if (isTimedRun) {
      lastTapRef.current = null
      onToggleOption(optionId)
      return
    }
    const now = Date.now()
    const prevTap = lastTapRef.current
    if (prevTap && prevTap.questionId === questionId && prevTap.optionId === optionId && now - prevTap.time <= 300) {
      lastTapRef.current = null
      onToggleExclude(optionId, prevTap.tap)
      return
    }

    const tap = onToggleOption(optionId)
    lastTapRef.current = tap ? { questionId, optionId, time: now, tap } : null
  }

  function handleOptionContextMenu(optionId: string, event: MouseEvent) {
    event.preventDefault()
    if (isRevealed || isTimedRun || questionType === 'short_answer') return
    lastTapRef.current = null
    onToggleExclude(optionId)
  }

  return (
    <>
      <div ref={optionsRef} className="optionsList" role="group" aria-label="题目选项">
        {displayedOptions.map((item) => {
          const opt = item.option
          const stateCls = getOptionStateClass(item.originalId)
          const isSelected = selected.includes(item.originalId)
          const showOriginalTag = Boolean(isRevealed && shuffleOptions)
          const hasSafeImage = Boolean(opt.imagePath && isSafeDataImagePath(opt.imagePath))
          const imgFailed = hasSafeImage && Boolean(failedOptionImages[item.originalId])
          const imgRetry = retryCounters[item.originalId] ?? 0
          const optionImageAlt = opt.imageAltText?.trim() || `选项 ${item.displayLetter} 配图`

          const buttonEl = (
            <button
              key={item.originalId}
              type="button"
              className={`optBtn ${stateCls}`}
              aria-pressed={isSelected}
              disabled={isRevealed}
              onPointerDown={(event) => {
                // Mark pointer-activated focus so Enter still checks/advances instead of re-clicking the option.
                event.currentTarget.dataset.pointerFocus = 'true'
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') delete event.currentTarget.dataset.pointerFocus
              }}
              onBlur={(event) => {
                delete event.currentTarget.dataset.pointerFocus
              }}
              onClick={() => handleOptionButtonClick(item.originalId)}
              onContextMenu={(event) => handleOptionContextMenu(item.originalId, event)}
            >
              <span className="optLetter">{item.displayLetter}</span>
              <span className="optContent">
                <span className="optText">{opt.text}</span>
                {hasSafeImage &&
                  (imgFailed ? (
                    <span className="optImageFailed" role="status">
                      选项 {item.displayLetter} 配图加载失败（可能尚未离线缓存或当前断网）
                    </span>
                  ) : (
                    <img
                      key={`${opt.imagePath}:${imgRetry}`}
                      src={opt.imagePath}
                      alt={optionImageAlt}
                      className="optImage"
                      loading="lazy"
                      onError={() => setFailedOptionImages((prev) => ({ ...prev, [item.originalId]: true }))}
                    />
                  ))}
              </span>
              {showOriginalTag && <span className="optOrigTag">原{item.originalId}</span>}
              {renderOptionStatusMark(stateCls)}
            </button>
          )

          if (!hasSafeImage) return buttonEl

          return (
            <div key={item.originalId} className="optRow">
              {buttonEl}
              {hasSafeImage &&
                (imgFailed ? (
                  <button
                    type="button"
                    className="btn sm soft optZoomBtn"
                    aria-label={`重试加载选项 ${item.displayLetter} 配图`}
                    onClick={() => {
                      onCancelAutoAdvance()
                      setFailedOptionImages((prev) => ({ ...prev, [item.originalId]: false }))
                      setRetryCounters((prev) => ({ ...prev, [item.originalId]: (prev[item.originalId] ?? 0) + 1 }))
                    }}
                  >
                    重试
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn sm soft optZoomBtn"
                    aria-label={`查看选项 ${item.displayLetter} 配图大图`}
                    onClick={(e) => {
                      onCancelAutoAdvance()
                      setZoomOptImage({
                        src: opt.imagePath!,
                        alt: optionImageAlt,
                        triggerEl: e.currentTarget,
                      })
                      onLightboxOpenChange(true)
                    }}
                  >
                    大图
                  </button>
                ))}
            </div>
          )
        })}
      </div>
      {zoomOptImage && (
        <ImageLightbox
          src={zoomOptImage.src}
          alt={zoomOptImage.alt}
          triggerEl={zoomOptImage.triggerEl}
          onClose={() => {
            setZoomOptImage(null)
            onLightboxOpenChange(false)
          }}
        />
      )}
    </>
  )
}
