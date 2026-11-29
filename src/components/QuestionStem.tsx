import { useEffect, useRef, useState } from 'preact/hooks'
import { splitStemDirections } from '../lib/scoring'
import { XIcon } from './Icons'

interface Props {
  stem: string
  imagePaths?: string[]
}

export function QuestionStem({ stem, imagePaths }: Props) {
  const [zoomSrc, setZoomSrc] = useState<string | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null)
  const segments = splitStemDirections(stem)

  useEffect(() => {
    if (!zoomSrc) return
    closeBtnRef.current?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setZoomSrc(null)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      triggerBtnRef.current?.focus()
    }
  }, [zoomSrc])

  return (
    <>
      <p className="stemText">
        {segments.map((seg, i) =>
          seg.highlight ? (
            <span key={i} className="directionHighlight">
              {seg.text}
            </span>
          ) : (
            <span key={i}>{seg.text}</span>
          ),
        )}
      </p>
      {imagePaths && imagePaths.length > 0 && (
        <div className="stemImages">
          {imagePaths.map((src, idx) => (
            <button
              key={idx}
              type="button"
              className="stemImageBtn"
              aria-label={`放大查看题图 ${idx + 1}`}
              onClick={(e) => {
                triggerBtnRef.current = e.currentTarget
                setZoomSrc(src)
              }}
            >
              <img src={src} alt={`题图 ${idx + 1}`} className="stemImage" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {zoomSrc && (
        <div
          className="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="放大查看题图"
          onClick={() => setZoomSrc(null)}
        >
          <button
            ref={closeBtnRef}
            type="button"
            className="lightboxCloseBtn"
            aria-label="关闭大图"
            onClick={(e) => {
              e.stopPropagation()
              setZoomSrc(null)
            }}
          >
            <XIcon size={20} />
          </button>
          <img src={zoomSrc} alt="放大题图" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </>
  )
}
