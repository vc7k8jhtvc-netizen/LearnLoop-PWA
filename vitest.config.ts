import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vitest/config'
import preact from '@preact/preset-vite'
import { mediaCacheName } from './src/lib/cacheNames.ts'
import { collectMediaAssets, computeMediaStamp } from './vite-plugins/swStamp.ts'

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf-8')) as {
  version?: string
}
const publicDir = path.resolve(import.meta.dirname, 'public')
const mediaPaths = collectMediaAssets(publicDir)

export default defineConfig({
  plugins: [preact()],
  define: {
    __APP_VERSION__: JSON.stringify(pkgJson.version ?? '0.0.0'),
    __OFFLINE_MEDIA__: JSON.stringify({
      cacheName: mediaCacheName(computeMediaStamp(publicDir, mediaPaths)),
      paths: mediaPaths,
    }),
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    maxWorkers: 4,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage',
      // Include the build-time Vite plugins alongside app sources so SW stamping and data
      // minification cannot hide behind the source-only glob.
      // public/sw.js and public/sw-cache.js are intentionally excluded: src/__tests__/sw.test.ts
      // evaluates them through vm.runInContext (with public assets templated in memory), which
      // V8 coverage cannot map back to files; their behavior is guarded by sw.test.ts and the
      // static/source guards instead of a misleading 0% entry.
      include: ['src/**/*.{ts,tsx}', 'vite-plugins/**/*.ts'],
      exclude: ['src/__tests__/**', 'src/main.tsx', 'src/vite-env.d.ts', 'public/**'],
      thresholds: {
        statements: 73,
        branches: 64,
        functions: 64,
        lines: 76,
        'vite-plugins/swStamp.ts': {
          statements: 80,
          branches: 65,
          functions: 90,
          lines: 82,
        },
        'src/hooks/usePracticeTimer.ts': {
          statements: 78,
          branches: 70,
          functions: 90,
          lines: 82,
        },
        'src/hooks/useThemeMode.ts': {
          statements: 80,
          branches: 70,
          functions: 85,
          lines: 90,
        },
        'src/components/ErrorBoundary.tsx': {
          statements: 75,
          branches: 70,
          functions: 65,
          lines: 82,
        },
        'src/components/practice/usePracticeDerivedState.ts': {
          statements: 65,
          branches: 40,
          functions: 70,
          lines: 65,
        },
        'src/hooks/useCloudSync.ts': {
          statements: 85,
          branches: 65,
          functions: 70,
          lines: 85,
        },
        'src/features/cloudSync/controller.ts': {
          statements: 70,
          branches: 60,
          functions: 88,
          lines: 71,
        },
        'src/components/app/useSettingsSyncConfig.ts': {
          statements: 85,
          branches: 70,
          functions: 85,
          lines: 90,
        },
        'src/components/app/useAppHydration.ts': {
          statements: 85,
          branches: 50,
          functions: 100,
          lines: 90,
        },
        'src/components/app/useAppSubjectStats.ts': {
          statements: 80,
          branches: 55,
          functions: 60,
          lines: 85,
        },
        'src/components/app/useSwLifecycle.ts': {
          statements: 90,
          branches: 75,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeViewActions.ts': {
          statements: 85,
          branches: 65,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeOverlays.ts': {
          statements: 85,
          branches: 75,
          functions: 85,
          lines: 90,
        },
        'src/components/practice/usePracticeAutoAdvance.ts': {
          statements: 90,
          branches: 75,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticeContextValue.ts': {
          statements: 80,
          branches: 65,
          functions: 90,
          lines: 90,
        },
        'src/components/practice/usePracticePromptActions.ts': {
          statements: 85,
          branches: 45,
          functions: 75,
          lines: 90,
        },
        'src/components/practice/usePracticeUiState.ts': {
          statements: 80,
          branches: 60,
          functions: 75,
          lines: 85,
        },
        'src/hooks/progress/useHomeRunActions.ts': {
          statements: 85,
          branches: 65,
          functions: 80,
          lines: 90,
        },
        'src/lib/networkPolicy.ts': {
          statements: 90,
          branches: 75,
          functions: 100,
          lines: 90,
        },
      },
    },
  },
})
