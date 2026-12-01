import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StaffSessionProvider, useStaffSession } from '../src/features/admin/StaffSession'

const sdk = vi.hoisted(() => ({
  signIn: vi.fn(async () => ({ data: { session: { access_token: 'synthetic-memory-token' } }, error: null })),
  signOut: vi.fn(async () => ({})),
  create: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: sdk.create }))
function Harness() {
  const auth = useStaffSession()
  return <><p>{auth.staff?.role ?? 'signed out'}</p><button onClick={() => void auth.signIn('staff@example.test', 'password')}>Sign in</button><button onClick={() => void auth.signOut()}>Sign out</button></>
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks() })

describe('US11 staff authentication session', () => {
  it('disables persistence and URL sessions, verifies roles, and forgets the session on remount', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://supabase.example.test')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_synthetic_test_key')
    sdk.create.mockReturnValue({ auth: {
      signInWithPassword: sdk.signIn, signOut: sdk.signOut,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } })
    const fetchMock = vi.fn(async () => Response.json({ userId: '11111111-1111-4111-8111-111111111111', role: 'admin', capabilities: ['kb_recovery'] }))
    vi.stubGlobal('fetch', fetchMock)
    const page = render(<StaffSessionProvider><Harness /></StaffSessionProvider>)
    expect(sdk.create).toHaveBeenCalledWith('https://supabase.example.test', 'sb_publishable_synthetic_test_key',
      { auth: { persistSession: false, detectSessionInUrl: false, autoRefreshToken: true } })
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('admin')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/admin/me', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer synthetic-memory-token' }) }))
    page.unmount()
    render(<StaffSessionProvider><Harness /></StaffSessionProvider>)
    expect(screen.getByText('signed out')).toBeTruthy()
  })

  it('does not initialize Auth with a secret-shaped or missing public key', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://supabase.example.test')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_secret_never_allowed')
    render(<StaffSessionProvider><Harness /></StaffSessionProvider>)
    expect(sdk.create).not.toHaveBeenCalled()
  })
})
