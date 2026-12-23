import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { ActionDialog } from '../ActionDialog'

export interface PlaintextMigrationDetail {
  summary?: string
  sha?: string
}

export interface PlaintextMigrationDialogState {
  triggerEl: HTMLElement | null
  detail?: PlaintextMigrationDetail
  resolve: (ok: boolean) => void
}

export interface ToastState {
  msg: string
  tone: 'info' | 'success' | 'error'
}

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const notify = useCallback((msg: string, tone: 'info' | 'success' | 'error' = 'info', durationMs = 3600) => {
    setToast({ msg, tone })
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  return { toast, notify }
}

export function usePlaintextMigrationDialog() {
  const [dialog, setDialog] = useState<PlaintextMigrationDialogState | null>(null)
  const resolverRef = useRef<((ok: boolean) => void) | null>(null)

  const confirmPlaintextMigration = useCallback((detail?: PlaintextMigrationDetail) => {
    return new Promise<boolean>((resolve) => {
      resolverRef.current?.(false)
      resolverRef.current = resolve
      setDialog({
        triggerEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        detail,
        resolve,
      })
    })
  }, [])

  const resolveDialog = useCallback((confirmed: boolean) => {
    const res = resolverRef.current
    resolverRef.current = null
    setDialog(null)
    res?.(confirmed)
  }, [])

  useEffect(() => {
    return () => {
      resolverRef.current?.(false)
      resolverRef.current = null
    }
  }, [])

  return { dialog, confirmPlaintextMigration, resolveDialog }
}

interface PlaintextMigrationDialogProps {
  dialog: PlaintextMigrationDialogState | null
  onResolve: (confirmed: boolean) => void
}

export function PlaintextMigrationDialog({ dialog, onResolve }: PlaintextMigrationDialogProps) {
  if (!dialog) return null
  const summaryText = dialog.detail?.summary?.trim()
  const shaShort = dialog.detail?.sha ? dialog.detail.sha.slice(0, 8) : ''
  const detailSuffix = [summaryText ? `远端内容摘要：${summaryText}` : '', shaShort ? `SHA：${shaShort}` : '']
    .filter(Boolean)
    .join(' · ')
  const description = detailSuffix
    ? `检测到远端进度文件为未加密明文（${detailSuffix}）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。`
    : '检测到远端进度文件为未加密明文（可能为历史旧版或外部写入）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。'
  return (
    <ActionDialog
      title="确认加密迁移远端明文"
      description={description}
      triggerEl={dialog.triggerEl}
      onClose={() => onResolve(false)}
    >
      <div className="actionDialogActions">
        <button type="button" className="btn ghost" onClick={() => onResolve(false)}>
          取消
        </button>
        <button type="button" className="btn primary" onClick={() => onResolve(true)}>
          合并并加密覆写
        </button>
      </div>
    </ActionDialog>
  )
}

interface AppToastProps {
  toast: ToastState | null
}

export function AppToast({ toast }: AppToastProps) {
  const content = (
    <>
      <div className="srOnly" role="status" aria-live="polite" aria-atomic="true">
        {toast && toast.tone !== 'error' ? toast.msg : ''}
      </div>
      <div className="srOnly" role="alert" aria-live="assertive" aria-atomic="true">
        {toast && toast.tone === 'error' ? toast.msg : ''}
      </div>
      {toast && (
        <div className={`toast ${toast.tone}`} aria-hidden="true">
          {toast.msg}
        </div>
      )}
    </>
  )
  // Portaled outside #app so focus-trap inert/aria-hidden on the app root never
  // silences toast announcements while a dialog, drawer, or lightbox is open.
  if (typeof document === 'undefined' || !document.body) return content
  return createPortal(content, document.body)
}
