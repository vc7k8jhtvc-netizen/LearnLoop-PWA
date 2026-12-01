import { useEffect, useRef, useState } from 'preact/hooks'
import type { DisplayedOption } from '../../lib/shuffle'
import type { Question } from '../../types'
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
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  resetTapToken: number
  onToggleOption: (optionId: string) => void
  onToggleExclude: (
    optionId: string,
    override?: { restoreSelected: string[]; targetExcluded: boolean },
  ) => void
  onCancelAutoAdvance: () => void
  onLightboxOpenChange: (open: boolean) => void
}

/**
 * Interactive option list supporting single/multiple selection, 300ms double-tap
 * & context-menu exclusion, answer reveal styling, and option image zoom lightbox.
 */
export function QuestionOptionList({
  questionId,
  questionType,
  displayedOptions,
  selected,
  excluded,
  isRevealed,
  shuffleOptions,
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

  const lastTapRef = useRef<{
    questionId: number
    optionId: string
    time: number
    prevSelected: string[]
    wasExcluded: boolean
  } | null>(null)

  useEffect(() => {
    lastTapRef.current = null
    setZoomOptImage(null)
    onLightboxOpenChange(false)
  }, [questionId, onLightboxOpenChange])

  useEffect(() => {
    lastTapRef.current = null
  }, [resetTapToken])

  function getOptionStateClass(optId: string): string {
    const isChosen = selected.includes(optId)
    if (!isRevealed) {
      if (isChosen) return 'selected'
      if (excluded.includes(optId)) return 'excluded'
      return ''
    }

    const acceptedSets =
      effectiveAcceptedAnswerSets && effectiveAcceptedAnswerSets.length > 0
        ? effectiveAcceptedAnswerSets
        : [effectiveCorrectOptionIds]
    const inAnyCorrect = acceptedSets.some((set) => set.includes(optId))

    if (isChosen && inAnyCorrect) return 'correctChoice'
    if (isChosen && !inAnyCorrect) return 'wrongChoice'
    if (!isChosen && inAnyCorrect) return 'missedCorrect'
    return ''
  }

  function renderOptionStatusMark(stateCls: string) {
    if (stateCls === 'selected') {
      return (
        <span className="optEndMark selected">
          <CheckIcon size={15} strokeWidth={2.5} />
        </span>
      )
    }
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
      return (
        <span className="optMissedPill">
          {questionType === 'multiple_choice' ? '漏选' : '正解'}
        </span>
      )
    }
    return null
  }

  function handleOptionButtonClick(optionId: string) {
    if (isRevealed) return
    const now = Date.now()
    const prevTap = lastTapRef.current
    if (
      prevTap &&
      prevTap.questionId === questionId &&
      prevTap.optionId === optionId &&
      now - prevTap.time <= 300
    ) {
      lastTapRef.current = null
      onToggleExclude(optionId, {
        restoreSelected: prevTap.prevSelected,
        targetExcluded: !prevTap.wasExcluded,
      })
      return
    }

    lastTapRef.current = {
      questionId,
      optionId,
      time: now,
      prevSelected: [...selected],
      wasExcluded: excluded.includes(optionId),
    }
    onToggleOption(optionId)
  }

  function handleContextExclude(optionId: string) {
    if (isRevealed) return
    lastTapRef.current = null
    onToggleExclude(optionId)
  }

  return (
    <>
      <div className="optionsList" role="group" aria-label="题目选项">
        {displayedOptions.map((item) => {
          const opt = item.option
          const stateCls = getOptionStateClass(item.originalId)
          const isSelected = selected.includes(item.originalId)
          const showOriginalTag = Boolean(isRevealed && shuffleOptions)

          const buttonEl = (
            <button
              key={item.originalId}
              type="button"
              className={`optBtn ${stateCls}`}
              aria-pressed={isSelected}
              disabled={isRevealed}
              onClick={() => handleOptionButtonClick(item.originalId)}
              onContextMenu={(e) => {
                if (!isRevealed) {
                  e.preventDefault()
                  handleContextExclude(item.originalId)
                }
              }}
            >
              <span className="optLetter">{item.displayLetter}</span>
              <span className="optContent">
                <span className="optText">{opt.text}</span>
                {opt.imagePath && (
                  <img
                    src={opt.imagePath}
                    alt={`选项 ${item.displayLetter} 配图`}
                    className="optImage"
                    loading="lazy"
                  />
                )}
              </span>
              {showOriginalTag && (
                <span className="optOrigTag">原{item.originalId}</span>
              )}
              {renderOptionStatusMark(stateCls)}
            </button>
          )

          if (!opt.imagePath) return buttonEl

          return (
            <div key={item.originalId} className="optRow">
              {buttonEl}
              <button
                type="button"
                className="btn sm soft optZoomBtn"
                aria-label={`查看选项 ${item.displayLetter} 配图大图`}
                onClick={(e) => {
                  onCancelAutoAdvance()
                  setZoomOptImage({
                    src: opt.imagePath!,
                    alt: `选项 ${item.displayLetter} 配图`,
                    triggerEl: e.currentTarget,
                  })
                  onLightboxOpenChange(true)
                }}
              >
                大图
              </button>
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
