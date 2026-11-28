import { useState } from 'preact/hooks'
import { splitStemDirections } from '../lib/scoring'

interface Props {
  stem: string
  imagePaths?: string[]
}

export function QuestionStem({ stem, imagePaths }: Props) {
  const [zoomSrc, setZoomSrc] = useState<string | null>(null)
  const segments = splitStemDirections(stem)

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
            <img
              key={idx}
              src={src}
              alt={`题图 ${idx + 1}`}
              className="stemImage"
              loading="lazy"
              onClick={() => setZoomSrc(src)}
            />
          ))}
        </div>
      )}
      {zoomSrc && (
        <div className="lightbox" role="dialog" aria-label="放大查看题图" onClick={() => setZoomSrc(null)}>
          <img src={zoomSrc} alt="放大题图" />
        </div>
      )}
    </>
  )
}
