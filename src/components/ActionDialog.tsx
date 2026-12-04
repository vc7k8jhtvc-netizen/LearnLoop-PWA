import type { ComponentChildren, RefObject } from 'preact'
import { createPortal } from 'preact/compat'
import { useId, useRef } from 'preact/hooks'
import { useFocusTrap } from '../hooks/useFocusTrap'

interface Props {
  title: string
  description: ComponentChildren
  triggerEl: HTMLElement | null
  initialFocusRef?: RefObject<HTMLElement>
  fallbackRestoreRef?: RefObject<HTMLElement>
  onClose: () => void
  children: ComponentChildren
}

export function ActionDialog({
  title,
  description,
  triggerEl,
  initialFocusRef,
  fallbackRestoreRef,
  onClose,
  children,
}: Props) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const titleId = useId()
  const descriptionId = `${titleId}-description`

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    triggerEl,
    initialFocusRef,
    fallbackRestoreRef,
    onEscape: onClose,
  })

  return createPortal(
    <div
      className="actionDialogBackdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        className="actionDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <h2 id={titleId} className="actionDialogTitle">
          {title}
        </h2>
        <div id={descriptionId} className="actionDialogDescription">
          {description}
        </div>
        {children}
      </section>
    </div>,
    document.body,
  )
}
