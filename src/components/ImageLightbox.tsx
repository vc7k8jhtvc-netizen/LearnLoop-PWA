import { createPortal } from 'preact/compat'
import { useRef } from 'preact/hooks'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { XIcon } from './Icons'

interface Props {
  src: string
  alt: string
  triggerEl?: HTMLElement | null
  onClose: () => void
}

export function ImageLightbox({ src, alt, triggerEl, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    triggerEl,
    onEscape: onClose,
  })

  const modal = (
    <div ref={dialogRef} className="lightbox" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose}>
      <button
        ref={closeBtnRef}
        type="button"
        className="lightboxCloseBtn"
        aria-label="关闭大图"
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <XIcon size={20} />
      </button>
      <img src={src} alt={alt} onClick={(e) => e.stopPropagation()} />
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modal, document.body)
  }
  return modal
}
