import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { splitStemDirections } from '../lib/scoring'
import { ImageLightbox } from './ImageLightbox'

interface Props {
  stem: string
  imagePaths?: string[]
  imageAltTexts?: string[]
  highlightDirection?: boolean
  onOpenImage?: () => void
}

function isSafeRelativeDataImagePath(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return false
  return /^(?:\.\/)?data\/images\/[A-Za-z0-9_./-]+\.(?:webp|png|jpe?g|gif|svg|avif)$/i.test(trimmed)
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
            .filter((item) => isSafeRelativeDataImagePath(item.src))
            .map(({ src, idx }) => {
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
      {zoom && <ImageLightbox src={zoom.src} alt={zoom.alt} triggerEl={zoom.triggerEl} onClose={() => setZoom(null)} />}
    </>
  )
})
