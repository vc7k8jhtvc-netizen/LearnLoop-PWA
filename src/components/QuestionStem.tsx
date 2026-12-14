import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { isSafeDataImagePath } from '../lib/dataContract.mjs'
import { splitStemDirections } from '../lib/scoring'
import { ImageLightbox } from './ImageLightbox'
import { OfflineSafeImage } from './OfflineSafeImage'

interface Props {
  stem: string
  imagePaths?: string[]
  imageAltTexts?: string[]
  highlightDirection?: boolean
  onOpenImage?: () => void
}

export const QuestionStem = memo(function QuestionStem({
  stem,
  imagePaths,
  imageAltTexts,
  highlightDirection = true,
  onOpenImage,
}: Props) {
  const [zoom, setZoom] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(null)

  useEffect(() => {
    setZoom(null)
  }, [stem, imagePaths])

  const segments = useMemo(
    () => (highlightDirection ? splitStemDirections(stem) : [{ text: stem, highlight: false }]),
    [stem, highlightDirection],
  )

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
          {imagePaths
            .map((src, idx) => ({ src, idx }))
            .filter((item) => isSafeDataImagePath(item.src))
            .map(({ src, idx }) => {
              const altText = imageAltTexts?.[idx]?.trim() || `题图 ${idx + 1}`
              return (
                <OfflineSafeImage
                  key={`${src}-${idx}`}
                  src={src}
                  alt={altText}
                  buttonClassName="stemImageBtn"
                  imgClassName="stemImage"
                  onZoom={(zoomSrc, zoomAlt, triggerEl) => {
                    onOpenImage?.()
                    setZoom({ src: zoomSrc, alt: zoomAlt, triggerEl })
                  }}
                />
              )
            })}
        </div>
      )}
      {zoom && <ImageLightbox src={zoom.src} alt={zoom.alt} triggerEl={zoom.triggerEl} onClose={() => setZoom(null)} />}
    </>
  )
})
