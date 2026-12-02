import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitStemDirections } from '../lib/scoring'
import { ImageLightbox } from './ImageLightbox'

interface Props {
  stem: string
  imagePaths?: string[]
  imageAltTexts?: string[]
  onOpenImage?: () => void
}

export const QuestionStem = memo(function QuestionStem({
  stem,
  imagePaths,
  imageAltTexts,
  onOpenImage,
}: Props) {
  const [zoom, setZoom] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(
    null,
  )

  useEffect(() => {
    setZoom(null)
  }, [stem, imagePaths])

  const segments = useMemo(() => splitStemDirections(stem), [stem])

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
          {imagePaths.map((src, idx) => {
            const altText = imageAltTexts?.[idx]?.trim() || `题图 ${idx + 1}`
            return (
              <button
                key={idx}
                type="button"
                className="stemImageBtn"
                aria-label={`放大查看：${altText}`}
                onClick={(e) => {
                  onOpenImage?.()
                  setZoom({
                    src,
                    alt: altText,
                    triggerEl: e.currentTarget,
                  })
                }}
              >
                <img src={src} alt={altText} className="stemImage" loading="lazy" />
              </button>
            )
          })}
        </div>
      )}
      {zoom && (
        <ImageLightbox
          src={zoom.src}
          alt={zoom.alt}
          triggerEl={zoom.triggerEl}
          onClose={() => setZoom(null)}
        />
      )}
    </>
  )
})
