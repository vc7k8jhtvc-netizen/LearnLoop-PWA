import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  // Fail fast if a focused test (`test.only`) slips into CI instead of silently skipping the suite.
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 2 : undefined,
  // A flaky browser test must not turn a release gate green on retry.
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: 'https://127.0.0.1:4173',
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        launchOptions: {
          args: ['--ignore-certificate-errors'],
        },
      },
    },
    {
      name: 'webkit',
      // Keep WebKit as a release gate for browser-sensitive paths without duplicating the full Chromium suite.
      grep: /@webkit/,
      timeout: 90_000,
      use: { browserName: 'webkit' },
    },
  ],
  webServer: {
    command: 'node scripts/e2e-https-server.mjs --port 4173 --dir dist',
    url: 'https://127.0.0.1:4173',
    ignoreHTTPSErrors: true,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
