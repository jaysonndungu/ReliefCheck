import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { RecoveryState, RecoveryJob } from '@reliefcheck/contracts'
import { AdminRecoveryPage } from '../src/pages/AdminRecoveryPage'
import { StaffLoginPage } from '../src/pages/StaffLoginPage'
import { StaffSessionContext, type StaffSession } from '../src/features/admin/StaffSession'

const ADMIN = '11111111-1111-4111-8111-111111111111'
const RELEASE = '22222222-2222-4222-8222-222222222222'
const TARGET = '33333333-3333-4333-8333-333333333333'
const JOB = '44444444-4444-4444-8444-444444444444'
const auth: StaffSession = {
  staff: { userId: ADMIN, role: 'admin', capabilities: ['kb_recovery'] }, token: 'memory-only-token', configured: true,
  signIn: vi.fn(async () => {}), signOut: vi.fn(async () => {}),
}
const job = (overrides: Partial<RecoveryJob> = {}): RecoveryJob => ({
  id: JOB, sourceReleaseId: RELEASE, targetReleaseId: TARGET, expectedEpoch: 1, status: 'building',
  completed: 100, total: 120, errorCode: null, createdAt: '2026-11-29T12:00:00Z', ...overrides,
})
const initial = (): RecoveryState => ({ epoch: 1, activeReleaseId: RELEASE, jobs: [], history: [] })
function mount(session = auth, login = false) {
  return render(<MemoryRouter><StaffSessionContext.Provider value={session}>{login ? <StaffLoginPage /> : <AdminRecoveryPage />}</StaffSessionContext.Provider></MemoryRouter>)
}
function fixture(state: RecoveryState, post?: (path: string, data: Record<string, unknown>) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    expect((options?.headers as Record<string, string>).Authorization).toBe('Bearer memory-only-token')
    if (options?.method === 'POST') return post!(path, JSON.parse(String(options.body)))
    if (path.includes('/admin/operations')) return Response.json({ lastMaintenanceAt:null,overdue:true,databaseBytes:12000000,storageBytes:0,capacityWarning:false,capacityBlocked:false,activeProviderCalls:0,quotas:[],cooldowns:[] })
    if (path.includes('/releases')) return Response.json({ releases: [{ id: RELEASE, status: 'published',
      createdAt: '2026-11-29T12:00:00Z', manifestHash: 'a'.repeat(64), sourceCount: 2, chunkCount: 120, eligible: true }], nextCursor: null })
    return Response.json(state)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('US11 recovery website', () => {
  it.each(['admin', 'developer'] as const)('redirects signed-in %s away from the login page', async role => {
    render(<StaffSessionContext.Provider value={{...auth,staff:{...auth.staff!,role}}}>
      <MemoryRouter initialEntries={['/staff/login']}><Routes>
        <Route path="/staff/login" element={<StaffLoginPage />} />
        <Route path={role==='admin'?'/admin/recovery':'/admin/dataset'} element={<h1>Staff workspace</h1>} />
      </Routes></MemoryRouter>
    </StaffSessionContext.Provider>)
    expect(await screen.findByRole('heading',{name:'Staff workspace'})).toBeTruthy()
    expect(screen.queryByRole('heading',{name:'Sign in to ReliefCheck'})).toBeNull()
    expect(screen.queryByLabelText('Password')).toBeNull()
  })

  it('requires staff sign-in and rejects developers without fetching protected data', () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock)
    const page = mount({ ...auth, staff: null, token: null })
    expect(screen.getByRole('heading', { name: 'Staff sign-in required' })).toBeTruthy()
    page.unmount()
    mount({ ...auth, staff: { ...auth.staff!, role: 'developer' } })
    expect(screen.getByRole('heading', { name: 'Access denied' })).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires exact typed confirmation and prevents duplicate clears', async () => {
    const state = initial()
    let resolve!: (value: Response) => void
    const fetchMock = fixture(state, (_path, data) => {
      expect(data.confirmation).toBe('CLEAR'); expect(data.expectedEpoch).toBe(1)
      state.epoch = 2; state.activeReleaseId = null
      return new Promise<Response>(done => { resolve = done })
    })
    mount(); const user = userEvent.setup()
    const clear = await screen.findByRole('button', { name: 'Clear published corpus' })
    expect((clear as HTMLButtonElement).disabled).toBe(true)
    await user.type(screen.getByLabelText('Action confirmation'), 'CLEAR')
    await user.dblClick(clear)
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST').length).toBe(1)
    resolve(Response.json({ epoch: 2, activeReleaseId: null }))
    expect(await screen.findByText('No corpus is published. Public answers are unavailable.')).toBeTruthy()
  })

  it('resumes a reopened durable job and stops before publication', async () => {
    const state = { ...initial(), jobs: [job()] }
    const fetchMock = fixture(state, (path) => {
      expect(path).toContain(`/jobs/${JOB}/advance`)
      state.jobs = [job({ completed: 120, status: 'ready' })]
      return Response.json({ epoch: 1, activeReleaseId: RELEASE, job: state.jobs[0] })
    })
    mount(); const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Resume reload' }))
    expect(await screen.findByText('Ready to publish')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Publish rebuilt release' }) as HTMLButtonElement).disabled).toBe(true)
    expect(fetchMock.mock.calls.filter(([path]) => path.includes('/publish')).length).toBe(0)
  })

  it('blocks a ready build whose epoch became stale', async () => {
    fixture({ ...initial(), epoch: 2, jobs: [job({ status: 'ready', completed: 120 })] })
    mount(); const user = userEvent.setup()
    await screen.findByText('Ready to publish')
    await user.type(screen.getByLabelText('Action confirmation'), 'PUBLISH')
    expect((screen.getByRole('button', { name: 'Publish rebuilt release' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('The epoch changed. Cancel this build and start another reload.')).toBeTruthy()
  })

  it('uses batch responses for progress instead of refetching unchanged state and releases', async () => {
    const state = { ...initial(), jobs: [job({ completed: 0, total: 300 })] }
    const fetchMock = fixture(state, () => {
      const current = state.jobs[0]!
      current.completed += 100
      if (current.completed === current.total) current.status = 'ready'
      return Response.json({ epoch: 1, activeReleaseId: RELEASE, job: current })
    })
    mount(); const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Resume reload' }))
    await screen.findByText('Ready to publish', {}, { timeout: 4000 })
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(3)
    // Two initial reads and two final reads; no redundant reads between batches.
    expect(fetchMock.mock.calls.filter(([path, options]) => options?.method === 'GET' && !path.includes('/admin/operations'))).toHaveLength(4)
  })

  it('retries an uncertain mutation with its original request ID', async () => {
    const state = initial(); const ids: unknown[] = []
    fixture(state, (_path, data) => {
      ids.push(data.requestId)
      if (ids.length === 1) throw new Error('connection reset after commit')
      state.epoch = 2; state.activeReleaseId = null
      return Response.json({ epoch: 2, activeReleaseId: null })
    })
    mount(); const user = userEvent.setup()
    await screen.findByRole('button', { name: 'Clear published corpus' })
    await user.type(screen.getByLabelText('Action confirmation'), 'CLEAR')
    await user.click(screen.getByRole('button', { name: 'Clear published corpus' }))
    await user.click(await screen.findByRole('button', { name: 'Retry previous action' }))
    await waitFor(() => expect(ids.length).toBe(2))
    expect(ids[0]).toBe(ids[1])
  })

  it('shows database failure and lets the administrator retry loading status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ requestId: ADMIN,
      error: { code: 'RECOVERY_UNAVAILABLE', message: 'Database is paused. Retry shortly.', retryable: true } }, { status: 503 })))
    mount()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Database is paused. Retry shortly.')
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeTruthy()
  })

  it('submits staff credentials and clears the password after a failed sign-in', async () => {
    const signIn = vi.fn(async () => { throw new Error('Sign-in failed.') })
    mount({ ...auth, staff: null, token: null, signIn }, true)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Staff email'), 'staff@example.test')
    await user.type(screen.getByLabelText('Password'), 'synthetic-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Sign-in failed.')
    expect(signIn).toHaveBeenCalledWith('staff@example.test', 'synthetic-password')
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
  })
})
