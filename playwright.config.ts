import { defineConfig } from '@playwright/test'

// Keep Electron E2E test windows hidden in the background by default so running
// Playwright never pops windows or steals focus from foreground work.
process.env.STUDYNEXT_TEST_BACKGROUND ??= '1'

export default defineConfig({
  testDir: './tests/e2e',
  globalTeardown: './tests/e2e/global-teardown.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure'
  }
})
