import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitStemDirections } from '../lib/scoring'
import { ImageLightbox } from './ImageLightbox'

interface Props {
  stem: string
  imagePaths?: string[]
  onOpenImage?: () => void
}

export const QuestionStem = memo(function QuestionStem({ stem, imagePaths, onOpenImage }: Props) {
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
          {imagePaths.map((src, idx) => (
            <button
              key={idx}
              type="button"
              className="stemImageBtn"
              aria-label={`放大查看题图 ${idx + 1}`}
              onClick={(e) => {
                onOpenImage?.()
                setZoom({
                  src,
                  alt: `题图 ${idx + 1}`,
                  triggerEl: e.currentTarget,
                })
              }}
            >
              <img src={src} alt={`题图 ${idx + 1}`} className="stemImage" loading="lazy" />
            </button>
          ))}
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
