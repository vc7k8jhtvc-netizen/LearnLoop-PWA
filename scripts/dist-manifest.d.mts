export const BUILD_ASSETS_DIRECTORY: string
export const APP_SHELL_STATIC_FILES: readonly string[]
export const DIST_FILE_GROUPS: {
  readonly serviceWorker: {
    readonly files: readonly string[]
  }
  readonly data: {
    readonly prefixes: readonly string[]
    readonly extensions: readonly string[]
  }
  readonly media: {
    readonly prefixes: readonly string[]
  }
  readonly appShell: {
    readonly rootFiles: readonly string[]
    readonly directoryPrefixes: readonly string[]
  }
}
