import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: '*.e2e.ts',
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  globalSetup: './test/e2e/build-app.ts',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'test/e2e/report' }]] : 'list',
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
  outputDir: 'test/e2e/results',
  webServer: {
    command: 'node test/e2e/app/fake-api.mjs',
    url: 'http://127.0.0.1:4950/control',
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 2000 },
  },
})
