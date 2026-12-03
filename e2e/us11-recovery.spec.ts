import { test, expect } from '@playwright/test'
import type { RecoveryState, RecoveryJob } from '@reliefcheck/contracts'

const admin = '11111111-1111-4111-8111-111111111111'
const original = '22222222-2222-4222-8222-222222222222'
const rebuilt = '33333333-3333-4333-8333-333333333333'
const jobId = '44444444-4444-4444-8444-444444444444'
test('staff login, clear, reload/resume, explicit publish, rollback, and memory-only logout', async ({ page }, info) => {
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))
  const state: RecoveryState = { epoch: 1, activeReleaseId: original, jobs: [], history: [] }
  let postCount = 0
  await page.route('https://supabase.synthetic.test/auth/v1/**', async route => {
    const now = Math.floor(Date.now() / 1000)
    const token = [Buffer.from('{"alg":"ES256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: admin, exp: now + 3600, iat: now })).toString('base64url'), 'synthetic-signature'].join('.')
    await route.fulfill({ json: { access_token: token, refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600,
      user: { id: admin, aud: 'authenticated', email: 'staff@example.test', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-01T00:00:00Z' } } })
  })
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    if (path === '/health/ready') return route.fulfill({ json: { status: 'ready', checks: { database: 'ok', corpus: 'ok' } } })
    if (path === '/health/live') return route.fulfill({ json: { status: 'ok' } })
    if (path === '/admin/me') return route.fulfill({ json: { userId: admin, role: 'admin', capabilities: ['kb_recovery'] } })
    expect(request.headers().authorization).toMatch(/^Bearer /)
    if (request.method() === 'GET') {
      if (path === '/admin/operations') return route.fulfill({ json: { lastMaintenanceAt:null,overdue:true,databaseBytes:12000000,storageBytes:0,capacityWarning:false,capacityBlocked:false,activeProviderCalls:0,quotas:[],cooldowns:[] } })
      if (path === '/admin/kb') return route.fulfill({ json: state })
      if (path === '/admin/releases') return route.fulfill({ json: { releases: [original, ...(state.jobs.some(job => job.status === 'published') ? [rebuilt] : [])].map(id => ({
        id, status: id === state.activeReleaseId ? 'published' : 'retired', createdAt: '2026-11-29T12:00:00Z',
        manifestHash: 'a'.repeat(64), sourceCount: 2, chunkCount: 120, eligible: true,
      })), nextCursor: null } })
    }
    postCount++
    const data = request.postDataJSON()
    expect(data.requestId).toMatch(/^[0-9a-f-]{36}$/)
    let job: RecoveryJob | undefined
    if (path === '/admin/kb/clear') { expect(data.confirmation).toBe('CLEAR'); state.epoch++; state.activeReleaseId = null }
    else if (path === '/admin/kb/reload') {
      job = { id: jobId, sourceReleaseId: original, targetReleaseId: rebuilt, status: 'building', expectedEpoch: state.epoch,
        completed: 0, total: 120, errorCode: null, createdAt: '2026-11-29T12:00:00Z' }
      state.jobs = [job]
    } else if (path.endsWith('/advance')) {
      job = state.jobs[0]!
      job.completed = Math.min(120, job.completed + 100)
      if (job.completed === 120) job.status = 'ready'
    } else if (path.endsWith('/publish')) {
      expect(data.confirmation).toBe('PUBLISH'); job = state.jobs[0]!; job.status = 'published'
      state.epoch++; state.activeReleaseId = rebuilt
    } else if (path === '/admin/kb/rollback') {
      expect(data.confirmation).toBe('ROLLBACK'); state.epoch++; state.activeReleaseId = data.releaseId
    } else throw new Error(`Unexpected browser fixture request: ${path}`)
    return route.fulfill({ json: { epoch: state.epoch, activeReleaseId: state.activeReleaseId, ...(job ? { job } : {}) } })
  })

  async function login() {
    await page.goto('/staff/login')
    await page.getByLabel('Staff email').fill('staff@example.test')
    await page.getByLabel('Password', { exact: true }).fill('synthetic-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Knowledge-base recovery' })).toBeVisible()
  }
  await page.goto('/admin/recovery')
  await expect(page.getByRole('heading', { name: 'Staff sign-in required' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0)
  await login()
  await expect(page.getByRole('button', { name: 'Clear published corpus' })).toBeDisabled()
  await page.getByLabel('Action confirmation').fill('CLEAR')
  await page.getByRole('button', { name: 'Clear published corpus' }).click()
  await expect(page.getByText('No corpus is published. Public answers are unavailable.')).toBeVisible()
  await page.getByRole('button', { name: 'Start reload' }).click()
  await expect(page.getByText('Ready to publish', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish rebuilt release' })).toBeDisabled()
  expect(state.activeReleaseId).toBeNull()

  // Reload the document: the Auth session is gone, but the durable job remains.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Staff sign-in required' })).toBeVisible()
  await login()
  await expect(page.getByText('Ready to publish', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('auth-token')))).toEqual([])
  await page.evaluate(() => {
    const banner = document.createElement('p'); banner.textContent = 'Synthetic US11 browser test — invented staff and release records.'
    banner.style.cssText = 'background:#fff0ca;padding:16px;margin:0;text-align:center;font-weight:bold'
    document.body.prepend(banner)
  })
  await page.screenshot({ path: info.outputPath('recovery-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('recovery-mobile.png'), fullPage: true })
  await page.getByLabel('Action confirmation').fill('PUBLISH')
  await page.getByRole('button', { name: 'Publish rebuilt release' }).click()
  await expect(page.getByText(rebuilt, { exact: true }).first()).toBeVisible()
  await expect.poll(() => state.activeReleaseId).toBe(rebuilt)
  await page.getByLabel('Retained release', { exact: true }).selectOption(original)
  await page.getByLabel('Action confirmation').fill('ROLLBACK')
  await page.getByRole('button', { name: 'Roll back to selected release' }).click()
  await expect.poll(() => state.activeReleaseId).toBe(original)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Staff sign-in required' })).toBeVisible()
  expect(postCount).toBe(6) // clear, reload, two batches, publish, rollback
  expect(failures).toEqual([])
})
