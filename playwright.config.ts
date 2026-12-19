import './tests/env'
import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 55000,
  retries: 0,
  reporter: 'line',
  use: {
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  },
})
