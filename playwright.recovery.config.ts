import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e', testMatch: 'us11-recovery.spec.ts', workers: 1,
  use: { baseURL: 'http://127.0.0.1:5181', viewport: { width: 1365, height: 1000 } },
  webServer: {
    command: 'npm run dev --workspace @reliefcheck/web -- --host 127.0.0.1 --port 5181',
    url: 'http://127.0.0.1:5181', reuseExistingServer: false,
    env: { VITE_SUPABASE_URL: 'https://supabase.synthetic.test', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_us11_browser_fixture_only' },
  },
})
