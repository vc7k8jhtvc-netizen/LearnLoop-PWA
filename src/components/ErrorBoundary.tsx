import { Component, type ComponentChildren } from 'preact'
import { downloadJsonFile } from '../lib/download'
import { exportRawStorageSnapshot, resetProgressStorage } from '../lib/storage'

interface Props {
  children: ComponentChildren
  exportSnapshot?: () => Promise<string>
  downloadFile?: (filename: string, content: string) => void
  resetStorage?: () => Promise<void>
  reloadPage?: () => void
}

interface State {
  error: Error | null
  busy: boolean
  statusMessage: string | null
  statusTone: 'info' | 'success' | 'error'
  backupExported: boolean
  backupFilename: string | null
  backupConfirmed: boolean
  confirmingReset: boolean
  exportFailed: boolean
  skipBackupConfirmed: boolean
  confirmingForceReset: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    error: null,
    busy: false,
    statusMessage: null,
    statusTone: 'info',
    backupExported: false,
    backupFilename: null,
    backupConfirmed: false,
    confirmingReset: false,
    exportFailed: false,
    skipBackupConfirmed: false,
    confirmingForceReset: false,
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo?: { componentStack?: string }): void {
    console.error('LearnLoop unhandled render error:', error, errorInfo?.componentStack ?? '')
  }

  private handleExportRaw = async () => {
    this.setState({ busy: true, statusMessage: null, statusTone: 'info' })
    try {
      const exportFn = this.props.exportSnapshot ?? exportRawStorageSnapshot
      const downloadFn = this.props.downloadFile ?? downloadJsonFile
      const rawJson = await exportFn()
      const filename = `learnloop-recovery-backup-${Date.now()}.json`
      downloadFn(filename, rawJson)
      this.setState({
        busy: false,
        backupExported: true,
        backupFilename: filename,
        backupConfirmed: false,
        confirmingReset: false,
        exportFailed: false,
        skipBackupConfirmed: false,
        confirmingForceReset: false,
        statusTone: 'success',
        statusMessage: `已触发原始数据备份下载（${filename}，不含 Token 与口令）。请先确认文件已妥善保存，再勾选下方确认项。`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出备份失败'
      this.setState({
        busy: false,
        backupExported: false,
        backupFilename: null,
        backupConfirmed: false,
        confirmingReset: false,
        exportFailed: true,
        skipBackupConfirmed: false,
        confirmingForceReset: false,
        statusTone: 'error',
        statusMessage: `备份导出失败：${msg}。已中止重置，本地学习进度未被清除。如确需恢复页面，可在下方显式勾选确认后跳过备份强制重置。`,
      })
    }
  }

  private handleRequestReset = () => {
    if (!this.state.backupExported || !this.state.backupConfirmed || this.state.busy) return
    this.setState({ confirmingReset: true, confirmingForceReset: false, statusMessage: null })
  }

  private handleRequestForceReset = () => {
    if (!this.state.exportFailed || !this.state.skipBackupConfirmed || this.state.busy) return
    this.setState({ confirmingForceReset: true, confirmingReset: false, statusMessage: null })
  }

  private handleCancelReset = () => {
    this.setState({
      confirmingReset: false,
      confirmingForceReset: false,
      statusTone: 'info',
      statusMessage: '已取消重置，本地学习进度保持不变。',
    })
  }

  private executeReset = async () => {
    this.setState({
      busy: true,
      statusTone: 'info',
      statusMessage: '正在重置本地学习进度并刷新页面…',
    })
    try {
      const resetFn = this.props.resetStorage ?? resetProgressStorage
      const reloadFn = this.props.reloadPage ?? (() => window.location.reload())
      await resetFn()
      reloadFn()
    } catch (err) {
      this.setState({
        busy: false,
        statusTone: 'error',
        statusMessage: err instanceof Error ? err.message : '重置失败，请手动清除站点数据',
      })
    }
  }

  private handleConfirmReset = async () => {
    if (!this.state.backupExported || !this.state.backupConfirmed || this.state.busy) return
    await this.executeReset()
  }

  private handleConfirmForceReset = async () => {
    if (!this.state.exportFailed || !this.state.skipBackupConfirmed || this.state.busy) return
    await this.executeReset()
  }

  private handleReload = () => {
    const reloadFn = this.props.reloadPage ?? (() => window.location.reload())
    reloadFn()
  }

  render() {
    if (!this.state.error) {
      return this.props.children
    }

    const {
      error,
      busy,
      statusMessage,
      statusTone,
      backupExported,
      backupFilename,
      backupConfirmed,
      confirmingReset,
      exportFailed,
      skipBackupConfirmed,
      confirmingForceReset,
    } = this.state

    return (
      <main className="pageWrap errorBoundaryPage">
        <section className="sectionCard errorStateCard" aria-labelledby="error-boundary-heading">
          <h1 id="error-boundary-heading" className="errorStateTitle">
            页面渲染遇到意外异常
          </h1>
          <p className="errorStateDetail">
            可能是本地缓存或导入的进度数据格式异常所致。为防止数据丢失，请按以下两步先导出备份，确认文件保存后再重置本地进度。
          </p>
          <pre className="errorBoundaryTrace" role="alert">
            {error.message || 'Unknown error'}
          </pre>

          {statusMessage && (
            <p
              className={`errorBoundaryStatus ${statusTone}`}
              role={statusTone === 'error' ? 'alert' : 'status'}
            >
              {statusMessage}
            </p>
          )}

          <div className="errorBoundarySteps">
            <label className={`checkboxRow errorBoundaryConfirm${!backupExported ? ' isLocked' : ''}`}>
              <input
                id="recovery-backup-confirmed"
                type="checkbox"
                checked={backupConfirmed}
                disabled={!backupExported || busy}
                onChange={(e) => {
                  const checked = (e.target as HTMLInputElement).checked
                  this.setState({
                    backupConfirmed: checked,
                    confirmingReset: checked ? this.state.confirmingReset : false,
                  })
                }}
              />
              <span>我已确认原始备份文件已成功下载并保存</span>
            </label>
            {exportFailed && !backupExported && (
              <label className="checkboxRow errorBoundaryConfirm">
                <input
                  id="recovery-skip-backup-confirmed"
                  type="checkbox"
                  checked={skipBackupConfirmed}
                  disabled={busy}
                  onChange={(e) => {
                    const checked = (e.target as HTMLInputElement).checked
                    this.setState({
                      skipBackupConfirmed: checked,
                      confirmingForceReset: checked ? this.state.confirmingForceReset : false,
                    })
                  }}
                />
                <span>我已知晓备份导出失败，确认跳过备份并永久清空本机学习进度</span>
              </label>
            )}
          </div>

          {confirmingForceReset && exportFailed && skipBackupConfirmed && (
            <div
              className="securityCallout errorBoundaryWarn"
              role="region"
              aria-label="跳过备份强制重置确认"
            >
              <strong>高风险操作二次确认（未保存备份）：</strong>
              本次备份导出未成功，确认后将永久清空本机已结算轮次、进行中草稿、错题统计、题目笔记与 AI 复盘提示词模板且无法从本地找回；外观主题、同步仓库配置与 IndexedDB 中的同步密钥将被保留。
              <div className="errorStateActions">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  onClick={this.handleCancelReset}
                >
                  取消重置
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={this.handleConfirmForceReset}
                >
                  确认跳过备份并强制清空
                </button>
              </div>
            </div>
          )}

          {confirmingReset && backupExported && backupConfirmed && (
            <div
              className="securityCallout errorBoundaryWarn"
              role="region"
              aria-label="重置影响范围确认"
            >
              <strong>重置影响范围确认：</strong>
              确认后将永久清空本机已结算轮次、进行中草稿、错题统计、题目笔记与 AI 复盘提示词模板，并刷新页面；外观主题、同步仓库配置与 IndexedDB 中的同步密钥将被保留。请再次确认已保存备份文件{' '}
              {backupFilename && <code>{backupFilename}</code>}。
              <div className="errorStateActions">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  onClick={this.handleCancelReset}
                >
                  取消重置
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={this.handleConfirmReset}
                >
                  确认清空进度并刷新
                </button>
              </div>
            </div>
          )}

          <div className="errorStateActions">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={this.handleExportRaw}
            >
              {backupExported ? '重新导出原始数据备份' : '1. 导出原始数据备份'}
            </button>
            <button
              type="button"
              className="btn soft"
              disabled={!backupExported || !backupConfirmed || busy}
              onClick={this.handleRequestReset}
            >
              2. 重置本地进度
            </button>
            {exportFailed && !backupExported && (
              <button
                type="button"
                className="btn danger"
                disabled={!skipBackupConfirmed || busy}
                onClick={this.handleRequestForceReset}
              >
                跳过备份强制重置
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={this.handleReload}
            >
              刷新重试
            </button>
          </div>
        </section>
      </main>
    )
  }
}
