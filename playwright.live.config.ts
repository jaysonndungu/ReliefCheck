import { defineConfig } from '@playwright/test'

// Runs against the deployed site with no local server, mocks or retries. Each chat question
// spends real free-tier Gemini quota, so this is a manual check (`npm run test:live`), never CI.
export default defineConfig({
  testDir: './e2e', testMatch: 'live-ask.spec.ts', workers: 1, retries: 0, timeout: 120_000,
  expect: { timeout: 60_000 },
  outputDir: 'test-results/live',
  use: {
    baseURL: process.env.LIVE_BASE_URL ?? 'https://reliefcheck-mu.vercel.app',
    viewport: { width: 1365, height: 1000 },
    screenshot: 'on', trace: 'retain-on-failure',
  },
})
