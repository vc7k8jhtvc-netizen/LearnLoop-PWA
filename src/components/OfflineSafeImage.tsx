import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'

interface OfflineSafeImageProps {
  src: string
  alt: string
  buttonClassName: string
  imgClassName: string
  zoomLabel?: string
  onZoom: (src: string, alt: string, triggerEl: HTMLElement | null) => void
  buttonChildren?: ComponentChildren
}

/**
 * Renders a zoomable image button with an inline offline/error fallback state
 * and a clean retry action that remounts the image without mutating its cache URL.
 */
export function OfflineSafeImage({
  src,
  alt,
  buttonClassName,
  imgClassName,
  zoomLabel,
  onZoom,
  buttonChildren,
}: OfflineSafeImageProps) {
  const [failed, setFailed] = useState(false)
  const [retryCount, setRetryCount] = useState(0)

  useEffect(() => {
    setFailed(false)
    setRetryCount(0)
  }, [src])

  if (failed) {
    return (
      <div className="offlineImageFallback" role="status">
        <span className="offlineImageFallbackText">图片「{alt}」加载失败（可能尚未离线缓存或当前断网）</span>
        <button
          type="button"
          className="btn sm soft"
          onClick={() => {
            setFailed(false)
            setRetryCount((n) => n + 1)
          }}
        >
          重试加载
        </button>
      </div>
    )
  }

  return (
    <button
      type="button"
      className={buttonClassName}
      aria-label={zoomLabel ?? `放大查看：${alt}`}
      onClick={(e) => onZoom(src, alt, e.currentTarget)}
    >
      <img
        key={`${src}:${retryCount}`}
        src={src}
        alt={alt}
        className={imgClassName}
        loading="lazy"
        onError={() => setFailed(true)}
      />
      {buttonChildren}
    </button>
  )
}
