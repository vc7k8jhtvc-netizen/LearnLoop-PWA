import { createPortal } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { isSafeDataImagePath } from '../../lib/dataContract.mjs'
import type { CaseMaterial } from '../../types'
import { BookOpenIcon, ChevronDownIcon, XIcon } from '../Icons'
import { ImageLightbox } from '../ImageLightbox'
import { OfflineSafeImage } from '../OfflineSafeImage'
import '../../styles/practice-case.css'

interface CaseMaterialPaneProps {
  material: CaseMaterial
  isDesktop: boolean
  onLightboxOpenChange?: (open: boolean) => void
  onDrawerOpenChange?: (open: boolean) => void
  onExpandedChange?: (expanded: boolean) => void
  onCancelAutoAdvance?: () => void
}

function CaseMaterialContent({
  material,
  onZoomImage,
}: {
  material: CaseMaterial
  onZoomImage: (src: string, alt: string, triggerEl: HTMLElement | null) => void
}) {
  const paragraphs = material.content
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)

  return (
    <div className="caseMaterialBody">
      {paragraphs.map((para, idx) => (
        <p key={idx} className="caseMaterialPara">
          {para}
        </p>
      ))}
      {material.imagePaths && material.imagePaths.length > 0 && (
        <div className="caseMaterialImages">
          {material.imagePaths.map((src, idx) => {
            if (!isSafeDataImagePath(src)) return null
            const alt = material.imageAltTexts?.[idx] || `${material.title} 附图 ${idx + 1}`
            return (
              <figure key={src} className="caseMaterialFigure">
                <OfflineSafeImage
                  src={src}
                  alt={alt}
                  buttonClassName="caseMaterialImgBtn"
                  imgClassName="caseMaterialImg"
                  onZoom={onZoomImage}
                  buttonChildren={<span className="caseMaterialZoomHint">点击放大</span>}
                />
                <figcaption className="caseMaterialCaption">{alt}</figcaption>
              </figure>
            )
          })}
        </div>
      )}
    </div>
  )
}

/**
 * Displays the shared case background (`CaseMaterial`) for fire safety case analysis:
 * - Desktop (>=960px): sticky split pane that preserves `scrollTop` while switching
 *   between sub-questions of the same `caseId` and resets to `0` when `caseId` changes.
 * - Mobile (<960px): compact collapsible summary bar + focus-trapped slide-over drawer.
 */
export function CaseMaterialPane({
  material,
  isDesktop,
  onLightboxOpenChange,
  onDrawerOpenChange,
  onExpandedChange,
  onCancelAutoAdvance,
}: CaseMaterialPaneProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const drawerBodyRef = useRef<HTMLDivElement | null>(null)
  const paneScrollMapRef = useRef<Map<string, number>>(new Map())
  const drawerScrollMapRef = useRef<Map<string, number>>(new Map())
  const prevCaseIdRef = useRef<string>(material.id)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [expandedInline, setExpandedInline] = useState(false)
  const [zoomImage, setZoomImage] = useState<{
    src: string
    alt: string
    triggerEl: HTMLElement | null
  } | null>(null)

  const drawerRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null)
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null)

  // Preserve scrollTop per caseId while restoring stored position when switching cases
  useEffect(() => {
    const el = scrollContainerRef.current
    if (prevCaseIdRef.current !== material.id) {
      prevCaseIdRef.current = material.id
      setExpandedInline(false)
      setZoomImage(null)
      onExpandedChange?.(false)
      onLightboxOpenChange?.(false)
      if (el) {
        el.scrollTop = paneScrollMapRef.current.get(material.id) ?? 0
      }
    }
    if (!el) return
    const handleScroll = () => paneScrollMapRef.current.set(material.id, el.scrollTop)
    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => el.removeEventListener('scroll', handleScroll)
  }, [material.id, isDesktop, onExpandedChange, onLightboxOpenChange])

  useEffect(() => {
    if (!drawerOpen) return
    const el = drawerBodyRef.current
    if (!el) return
    el.scrollTop = drawerScrollMapRef.current.get(material.id) ?? 0
    const handleScroll = () => drawerScrollMapRef.current.set(material.id, el.scrollTop)
    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => el.removeEventListener('scroll', handleScroll)
  }, [drawerOpen, material.id])

  useEffect(() => {
    if (isDesktop && drawerOpen) {
      setDrawerOpen(false)
    }
  }, [isDesktop, drawerOpen])

  useEffect(() => {
    onDrawerOpenChange?.(drawerOpen)
  }, [drawerOpen, onDrawerOpenChange])

  useEffect(() => {
    return () => {
      onDrawerOpenChange?.(false)
      onLightboxOpenChange?.(false)
      onExpandedChange?.(false)
    }
  }, [onDrawerOpenChange, onLightboxOpenChange, onExpandedChange])

  useFocusTrap({
    active: drawerOpen && !isDesktop,
    containerRef: drawerRef,
    initialFocusRef: drawerCloseBtnRef,
    fallbackRestoreRef: drawerTriggerRef,
    onEscape: () => setDrawerOpen(false),
  })

  function handleOpenZoom(src: string, alt: string, triggerEl: HTMLElement | null) {
    onCancelAutoAdvance?.()
    setZoomImage({ src, alt, triggerEl })
    onLightboxOpenChange?.(true)
  }

  function handleCloseZoom() {
    setZoomImage(null)
    onLightboxOpenChange?.(false)
  }

  function handleToggleExpanded() {
    onCancelAutoAdvance?.()
    const next = !expandedInline
    setExpandedInline(next)
    onExpandedChange?.(next)
  }

  function handleOpenDrawer() {
    onCancelAutoAdvance?.()
    setDrawerOpen(true)
  }

  const kindLabel = material.kind === 'subjective' ? '主观案例' : '客观案例'
  const previewText = material.content.replace(/\s+/g, ' ').trim().slice(0, 88)
  const imgCount = material.imagePaths?.length ?? 0

  if (isDesktop) {
    return (
      <>
        <aside className="casePane" aria-label={`案例背景：${material.title}`} data-case-id={material.id}>
          <div className="casePaneHead">
            <div className="casePaneBadges">
              <span className="caseKindPill">{kindLabel}</span>
              <span className="caseYearTag">{material.year}年</span>
              {imgCount > 0 && <span className="caseImgCountTag">含 {imgCount} 张附图</span>}
            </div>
            <h2 className="casePaneTitle">{material.title}</h2>
          </div>
          <div ref={scrollContainerRef} className="casePaneScroll" role="region" tabIndex={0} aria-label="案例背景正文">
            <CaseMaterialContent material={material} onZoomImage={handleOpenZoom} />
          </div>
        </aside>
        {zoomImage && (
          <ImageLightbox
            src={zoomImage.src}
            alt={zoomImage.alt}
            triggerEl={zoomImage.triggerEl}
            onClose={handleCloseZoom}
          />
        )}
      </>
    )
  }

  return (
    <>
      <section className="caseMobileBar" aria-label={`案例背景摘要：${material.title}`} data-case-id={material.id}>
        <div className="caseMobileBarTop">
          <div className="caseMobileBarMeta">
            <span className="caseKindPill">{kindLabel}</span>
            <strong className="caseMobileBarTitle">
              {material.year}年 · {material.title}
            </strong>
            {imgCount > 0 && <span className="caseImgCountTag">{imgCount}图</span>}
          </div>
          <div className="caseMobileBarActions">
            <button
              type="button"
              className="btn sm ghost caseMobileExpandBtn"
              aria-expanded={expandedInline}
              onClick={handleToggleExpanded}
            >
              <span>{expandedInline ? '收起' : '展开'}</span>
              <ChevronDownIcon size={13} className={expandedInline ? 'rotated' : undefined} />
            </button>
            <button
              ref={drawerTriggerRef}
              type="button"
              className="btn sm soft caseMobileDrawerBtn"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              onClick={handleOpenDrawer}
            >
              <BookOpenIcon size={13} />
              <span>背景材料</span>
            </button>
          </div>
        </div>
        {!expandedInline ? (
          <p className="caseMobilePreview">
            {previewText}
            {material.content.length > 88 ? '…' : ''}
          </p>
        ) : (
          <div className="caseMobileInlineBody">
            <CaseMaterialContent material={material} onZoomImage={handleOpenZoom} />
          </div>
        )}
      </section>

      {drawerOpen &&
        createPortal(
          <div
            className="caseDrawerBackdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) setDrawerOpen(false)
            }}
          >
            <section
              ref={drawerRef}
              className="caseDrawerSheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby="case-drawer-title"
            >
              <header className="caseDrawerHead">
                <div className="caseDrawerHeadCopy">
                  <div className="casePaneBadges">
                    <span className="caseKindPill">{kindLabel}</span>
                    <span className="caseYearTag">{material.year}年</span>
                    {imgCount > 0 && <span className="caseImgCountTag">含 {imgCount} 张附图</span>}
                  </div>
                  <h2 id="case-drawer-title" className="casePaneTitle">
                    {material.title}
                  </h2>
                </div>
                <button
                  ref={drawerCloseBtnRef}
                  type="button"
                  className="iconToolBtn sm"
                  aria-label="关闭案例背景材料"
                  onClick={() => setDrawerOpen(false)}
                >
                  <XIcon size={16} />
                </button>
              </header>
              <div ref={drawerBodyRef} className="caseDrawerBody" tabIndex={0} role="region" aria-label="案例背景正文">
                <CaseMaterialContent material={material} onZoomImage={handleOpenZoom} />
              </div>
            </section>
          </div>,
          document.body,
        )}

      {zoomImage && (
        <ImageLightbox
          src={zoomImage.src}
          alt={zoomImage.alt}
          triggerEl={zoomImage.triggerEl}
          onClose={handleCloseZoom}
        />
      )}
    </>
  )
}
