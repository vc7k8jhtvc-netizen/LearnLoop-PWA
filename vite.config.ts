/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import fs from 'node:fs'
import path from 'node:path'
import { APP_CACHE_PREFIX, mediaCacheName as formatMediaCacheName } from './src/lib/cacheNames.ts'
import { scanMediaAssets, stampServiceWorker } from './vite-plugins/swStamp.ts'
import { devCspRelax } from './vite-plugins/devCspRelax.ts'

export {
  collectDistAssets,
  collectManifestDataAssets,
  collectMediaAssets,
  computeAppShellBuildStamp,
  computeMediaHashes,
  computeMediaStamp,
  minifyDistDataFiles,
  normalizeTextLineEndings,
  scanMediaAssets,
} from './vite-plugins/swStamp.ts'

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf-8')) as {
  version?: string
}
const APP_VERSION = pkgJson.version ?? '0.0.0'
const publicDir = path.resolve(import.meta.dirname, 'public')
const mediaSnapshot = scanMediaAssets(publicDir)
// APP_CACHE_PREFIX is re-exported through swStamp's placeholder injection; keep import checked here.
void APP_CACHE_PREFIX

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __OFFLINE_MEDIA__: JSON.stringify({
      cacheName: formatMediaCacheName(mediaSnapshot.stamp),
      paths: mediaSnapshot.paths,
    }),
  },
  plugins: [preact(), stampServiceWorker({ media: mediaSnapshot }), devCspRelax()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
