const APP_SHELL_ROOT_FILES = Object.freeze([
  'index.html',
  'frame-blocker.css',
  'manifest.webmanifest',
  'theme-init.js',
  'sw-cache.js',
])

const APP_SHELL_ICON_DIRECTORY = 'icons/'
const APP_SHELL_ICON_FILES = Object.freeze([
  `${APP_SHELL_ICON_DIRECTORY}icon.svg`,
  `${APP_SHELL_ICON_DIRECTORY}icon-192.png`,
  `${APP_SHELL_ICON_DIRECTORY}icon-512.png`,
  `${APP_SHELL_ICON_DIRECTORY}icon-maskable-192.png`,
  `${APP_SHELL_ICON_DIRECTORY}icon-maskable-512.png`,
  `${APP_SHELL_ICON_DIRECTORY}apple-touch-icon.png`,
])

export const BUILD_ASSETS_DIRECTORY = 'assets'

// Shared by the SW stamper (static app-shell files) and performance budget classification.
export const APP_SHELL_STATIC_FILES = Object.freeze([...APP_SHELL_ROOT_FILES, ...APP_SHELL_ICON_FILES])

export const DIST_FILE_GROUPS = Object.freeze({
  serviceWorker: Object.freeze({
    files: Object.freeze(['sw.js']),
  }),
  data: Object.freeze({
    prefixes: Object.freeze(['data/']),
    extensions: Object.freeze(['.json']),
  }),
  media: Object.freeze({
    prefixes: Object.freeze(['data/images/']),
  }),
  appShell: Object.freeze({
    rootFiles: APP_SHELL_ROOT_FILES,
    directoryPrefixes: Object.freeze([`${BUILD_ASSETS_DIRECTORY}/`, APP_SHELL_ICON_DIRECTORY]),
  }),
})
