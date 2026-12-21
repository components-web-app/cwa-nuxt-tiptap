import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: '*.e2e.ts',
  workers: 1,
  timeout: 90_000,
  globalSetup: './test/e2e/build-app.ts',
  use: { browserName: 'chromium' },
  outputDir: 'test/e2e/results',
})
