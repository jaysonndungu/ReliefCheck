import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './e2e',
  testMatch: 'us05-dataset.spec.ts',
  workers: 1,
  timeout: 90_000,
  use: {
    actionTimeout: 10_000,
    baseURL: 'http://127.0.0.1:5183',
    viewport: { width: 1365, height: 1000 },
  },
  webServer: {
    command:
      'npm run dev --workspace @reliefcheck/web -- --host 127.0.0.1 --port 5183',
    url: 'http://127.0.0.1:5183',
    reuseExistingServer: false,
    env: {
      PORT: '5182',
      VITE_SUPABASE_URL: 'https://supabase.synthetic.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_us05_synthetic_only',
    },
  },
})
