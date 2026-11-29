import { Component, type ComponentChildren } from 'preact'
import { downloadJsonFile } from '../lib/download'
import { exportRawStorageSnapshot, resetProgressStorage } from '../lib/storage'

interface Props {
  children: ComponentChildren
}

interface State {
  error: Error | null
  busy: boolean
  statusMessage: string | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    error: null,
    busy: false,
    statusMessage: null,
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error): void {
    console.error('LearnLoop unhandled render error:', error)
  }

  private handleExportRaw = async () => {
    this.setState({ busy: true, statusMessage: null })
    try {
      const rawJson = await exportRawStorageSnapshot()
      downloadJsonFile(`learnloop-recovery-backup-${Date.now()}.json`, rawJson)
      this.setState({ busy: false, statusMessage: '已导出原始本地数据备份（不含 Token 与口令）。' })
    } catch (err) {
      this.setState({
        busy: false,
        statusMessage: err instanceof Error ? err.message : '导出备份失败',
      })
    }
  }

  private handleBackupAndReset = async () => {
    if (
      !window.confirm(
        '将先导出原始数据备份文件，随后重置本地学习进度并刷新页面（保留主题与仓库设置）。确定继续吗？',
      )
    ) {
      return
    }
    this.setState({ busy: true, statusMessage: '正在导出原始备份并重置本地进度…' })
    let exported = false
    try {
      const rawJson = await exportRawStorageSnapshot()
      downloadJsonFile(`learnloop-recovery-backup-${Date.now()}.json`, rawJson)
      exported = true
    } catch {
      // Proceed with reset only after attempting raw export
    }
    try {
      await resetProgressStorage()
      // Give browsers (especially Safari/iOS) a brief grace period so the triggered download is not aborted by reload
      if (exported) {
        await new Promise((resolve) => window.setTimeout(resolve, 800))
      }
      window.location.reload()
    } catch (err) {
      this.setState({
        busy: false,
        statusMessage: err instanceof Error ? err.message : '重置失败，请手动清除站点数据',
      })
    }
  }

  render() {
    if (!this.state.error) {
      return this.props.children
    }

    return (
      <main className="pageWrap errorBoundaryPage" role="alert">
        <section className="sectionCard errorStateCard">
          <h1 className="errorStateTitle">页面渲染遇到意外异常</h1>
          <p className="errorStateDetail">
            可能是本地缓存或导入的进度数据格式异常所致。你可以先导出原始备份文件，再安全重置进度以恢复使用。
          </p>
          <pre className="errorBoundaryTrace">{this.state.error.message || 'Unknown error'}</pre>
          {this.state.statusMessage && (
            <p className="errorStateDetail">{this.state.statusMessage}</p>
          )}
          <div className="errorStateActions">
            <button
              type="button"
              className="btn primary"
              disabled={this.state.busy}
              onClick={this.handleExportRaw}
            >
              导出原始数据备份
            </button>
            <button
              type="button"
              className="btn soft"
              disabled={this.state.busy}
              onClick={this.handleBackupAndReset}
            >
              保留备份并重置进度
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={this.state.busy}
              onClick={() => window.location.reload()}
            >
              刷新重试
            </button>
          </div>
        </section>
      </main>
    )
  }
}
