import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useStaffSession } from '../features/admin/StaffSession'

export function StaffLoginPage() {
  const auth = useStaffSession()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { await auth.signIn(email, password); setPassword(''); navigate('/admin/recovery') }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Sign-in is temporarily unavailable.'); setPassword('') }
    finally { setBusy(false) }
  }
  return <section className="recovery-page" aria-labelledby="staff-title">
    <p className="eyebrow">Staff access</p><h1 id="staff-title">Sign in to ReliefCheck</h1>
    <p>Use your existing staff account. Your session stays in memory and ends when this page is reloaded.</p>
    {!auth.configured ? <p role="alert">Staff authentication is not configured on this website.</p>
      : auth.staff ? <p>You are signed in. <Link to="/admin/recovery">Open recovery</Link></p>
        : <form onSubmit={event => void submit(event)} className="recovery-panel">
          <label htmlFor="staff-email">Staff email</label>
          <input id="staff-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
          <label htmlFor="staff-password">Password</label>
          <input id="staff-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
          <button className="button button-secondary" disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>}
    {error && <p role="alert">{error}</p>}
  </section>
}
