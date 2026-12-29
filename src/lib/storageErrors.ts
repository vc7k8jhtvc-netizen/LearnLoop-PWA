export class ProgressResetError extends Error {
  constructor() {
    super('本地进度已在另一个页面重置，已取消旧的待写入任务')
  }
}
