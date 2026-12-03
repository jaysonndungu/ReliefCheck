import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { recoveryStateSchema, recoveryReleasesSchema, recoveryResultSchema, type RecoveryState, type RecoveryReleases } from '@reliefcheck/contracts'
import { useStaffSession } from '../features/admin/StaffSession'
import { adminRequest } from '../features/admin/adminApi'
import { ApiError } from '../lib/api'
import { OperationsPanel } from '../features/admin/OperationsPanel'

type Pending = { path: string; body: Record<string, unknown> }
export function AdminRecoveryPage() {
  const auth = useStaffSession()
  const [state, setState] = useState<RecoveryState | null>(null)
  const [releases, setReleases] = useState<RecoveryReleases>({ releases: [], nextCursor: null })
  const [selected, setSelected] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [automatic, setAutomatic] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const locked = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const token = auth.token
  const authorized = auth.staff?.role === 'admin'
  const activeJob = state?.jobs.find(value => value.status === 'building' || value.status === 'ready')
  const job = activeJob ?? state?.jobs[0]
  const selectedRelease = releases.releases.find(value => value.id === selected)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!token) return
    const [nextState, nextReleases] = await Promise.all([
      adminRequest(token, '/admin/kb', undefined, signal), adminRequest(token, '/admin/releases', undefined, signal),
    ])
    const parsed = recoveryReleasesSchema.parse(nextReleases)
    setState(recoveryStateSchema.parse(nextState)); setReleases(parsed)
    setSelected(current => parsed.releases.some(value => value.id === current) ? current : parsed.releases.find(value => value.eligible)?.id ?? '')
  }, [token])

  useEffect(() => {
    document.title = 'Knowledge-base recovery · ReliefCheck'
    if (!authorized) return
    const controller = new AbortController()
    void refresh(controller.signal).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Recovery is unavailable.') })
    return () => controller.abort()
  }, [authorized, refresh])

  async function execute(intent: Pending) {
    if (!token || locked.current) return
    locked.current = true; setBusy(true); setError(''); setPending(intent)
    try {
      const result = recoveryResultSchema.parse(await adminRequest(token, intent.path, intent.body))
      setPending(null); setConfirmation('')
      setNotice(result.job?.status === 'failed' ? `Reload stopped: ${result.job.errorCode}. The active corpus was preserved.`
        : result.job?.status === 'ready' ? 'Ready to publish. Review the release, then type PUBLISH.' : 'Action saved. Status refreshed.')
      if (intent.path === '/admin/kb/reload') setAutomatic(true)
      if (result.job?.status !== 'building') setAutomatic(false)
      const progressedJob = result.job
      if (intent.path.endsWith('/advance') && progressedJob?.status === 'building') {
        // The batch response already contains the new progress; history and releases are unchanged.
        setState(current => current && ({ ...current, epoch: result.epoch, activeReleaseId: result.activeReleaseId,
          jobs: current.jobs.map(value => value.id === progressedJob.id ? progressedJob : value) }))
      } else await refresh()
      if (!intent.path.endsWith('/advance')) title.current?.focus()
    } catch (failure) {
      setAutomatic(false)
      setError(failure instanceof Error ? failure.message : 'Recovery is unavailable.')
      if (failure instanceof ApiError && ['KB_CHANGED', 'REQUEST_CONFLICT', 'RELEASE_INCOMPLETE', 'FORBIDDEN', 'UNAUTHENTICATED'].includes(failure.code)) {
        setPending(null); setConfirmation('')
        if (failure.code === 'UNAUTHENTICATED') void auth.signOut()
      }
    } finally { locked.current = false; setBusy(false) }
  }
  function mutate(path: string, body: Record<string, unknown>) {
    void execute({ path, body: { ...body, requestId: crypto.randomUUID() } })
  }
  useEffect(() => {
    if (!automatic || busy || pending || job?.status !== 'building') return
    const timer = window.setTimeout(() => mutate(`/admin/jobs/${job.id}/advance`, {}), 300)
    return () => window.clearTimeout(timer)
  }, [automatic, busy, pending, token, job?.id, job?.completed, job?.status])

  async function loadMore() {
    if (!token || !releases.nextCursor || locked.current) return
    locked.current = true; setBusy(true)
    try {
      const next = recoveryReleasesSchema.parse(await adminRequest(token, `/admin/releases?cursor=${encodeURIComponent(releases.nextCursor)}`))
      setReleases(current => ({ releases: [...current.releases, ...next.releases], nextCursor: next.nextCursor }))
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Release history is unavailable.') }
    finally { locked.current = false; setBusy(false) }
  }

  if (!auth.staff || !token) return <section><h1>Staff sign-in required</h1><p><Link to="/staff/login">Sign in</Link> to open knowledge-base recovery.</p></section>
  if (!authorized) return <section><h1>Access denied</h1><p>Knowledge-base recovery is available only to administrators.</p></section>
  const disabled = busy || pending !== null
  return <section className="recovery-page" aria-labelledby="recovery-title">
    <p className="eyebrow">Administrator tools</p>
    <h1 id="recovery-title" ref={title} tabIndex={-1}>Knowledge-base recovery</h1>
    {state ? <OperationsPanel token={token} archiveEpoch={state.epoch} onArchived={refresh} /> : null}
    <p className="lead">Restore reviewed evidence while preserving source versions and their original review dates.</p>
    <nav aria-label="Administrator"><Link to="/admin/logs">Usage logs</Link> · <Link to="/admin/performance">Performance</Link></nav>
    {error && <p role="alert" className="notice">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <div className="recovery-actions">
      <button className="button button-secondary" disabled={busy} onClick={() => { setError(''); void refresh().catch(failure => setError(failure instanceof Error ? failure.message : 'Recovery is unavailable.')) }}>Refresh status</button>
      <button className="button button-secondary" disabled={busy} onClick={() => void auth.signOut()}>Sign out</button>
      {pending && <button className="button button-secondary" disabled={busy} onClick={() => void execute(pending)}>Retry previous action</button>}
      {pending && !busy && <button className="button button-secondary" onClick={() => { setPending(null); setNotice('Retry dismissed. Refresh status before starting another action.') }}>Dismiss retry</button>}
    </div>
    {!state ? <p aria-live="polite">{error ? 'Recovery status could not be loaded.' : 'Loading recovery status…'}</p> : <>
      <div className="recovery-grid">
        <section className="recovery-panel" aria-labelledby="current-title"><h2 id="current-title">Published evidence</h2>
          <p>Epoch <strong>{state.epoch}</strong></p>
          <p>{state.activeReleaseId ? <>Active release <code>{state.activeReleaseId}</code></> : 'No corpus is published. Public answers are unavailable.'}</p>
          <p>Clear unpublishes evidence. It preserves source files, chunks, embeddings, staff accounts, and audit history.</p>
          <button className="button button-secondary" disabled={disabled || !state.activeReleaseId || confirmation !== 'CLEAR'} onClick={() => mutate('/admin/kb/clear', { expectedEpoch: state.epoch, confirmation: 'CLEAR' })}>Clear published corpus</button>
        </section>
        <section className="recovery-panel" aria-labelledby="restore-title"><h2 id="restore-title">Restore a retained release</h2>
          <label htmlFor="retained-release">Retained release</label>
          <select id="retained-release" disabled={disabled} value={selected} onChange={event => { setSelected(event.target.value); setConfirmation('') }}>
            <option value="">Select a release</option>
            {releases.releases.map(value => <option key={value.id} value={value.id}>{value.id} · {value.status}{value.eligible ? '' : ' · unavailable'}</option>)}
          </select>
          {selectedRelease && <p>{selectedRelease.sourceCount} sources · {selectedRelease.chunkCount} passages · Created {new Date(selectedRelease.createdAt).toLocaleString()}<br />Manifest <code>{selectedRelease.manifestHash}</code></p>}
          <p>Reload copies reviewed membership and reuses retained embeddings. It does not fetch webpages or activate the build.</p>
          <div className="recovery-actions">
            <button className="button button-secondary" disabled={disabled || !selectedRelease?.eligible || !!activeJob} onClick={() => mutate('/admin/kb/reload', { expectedEpoch: state.epoch, releaseId: selected })}>Start reload</button>
            <button className="button button-secondary" disabled={disabled || !selectedRelease?.eligible || !['retired', 'published'].includes(selectedRelease.status) || confirmation !== 'ROLLBACK'} onClick={() => mutate('/admin/kb/rollback', { expectedEpoch: state.epoch, releaseId: selected, confirmation: 'ROLLBACK' })}>Roll back to selected release</button>
            {releases.nextCursor && <button className="button button-secondary" disabled={disabled} onClick={() => void loadMore()}>Load older releases</button>}
          </div>
        </section>
      </div>
      <section className="recovery-panel" aria-labelledby="job-title"><h2 id="job-title">Reload progress</h2>
        {!job ? <p>No recovery jobs yet.</p> : <>
          <p><strong>{job.status === 'ready' ? 'Ready to publish' : job.status}</strong> · {job.completed} / {job.total} passages</p>
          <progress aria-label="Reload progress" value={job.completed} max={job.total} />
          {job.registryTotal !== undefined && <p>{job.registryCompleted ?? 0} / {job.registryTotal} reviewed registry records retained</p>}
          <p>Source <code>{job.sourceReleaseId}</code><br />Build <code>{job.targetReleaseId}</code></p>
          {job.errorCode && <p role="alert">Reload stopped: {job.errorCode}. Cancel or start a new reload against the current evidence.</p>}
          <div className="recovery-actions">
            {job.status === 'building' && <button className="button button-secondary" disabled={disabled || automatic} onClick={() => setAutomatic(true)}>Resume reload</button>}
            {automatic && <button className="button button-secondary" disabled={busy} onClick={() => setAutomatic(false)}>Pause advancing</button>}
            {activeJob && <button className="button button-secondary" disabled={disabled} onClick={() => { setAutomatic(false); mutate(`/admin/jobs/${job.id}/cancel`, {}) }}>Cancel build</button>}
            {job.status === 'ready' && <button className="button button-secondary" disabled={disabled || confirmation !== 'PUBLISH' || job.expectedEpoch !== state.epoch} onClick={() => mutate(`/admin/releases/${job.targetReleaseId}/publish`, { expectedEpoch: state.epoch, confirmation: 'PUBLISH' })}>Publish rebuilt release</button>}
          </div>
          {activeJob && job.expectedEpoch !== state.epoch && <p role="alert">The epoch changed. Cancel this build and start another reload.</p>}
        </>}
      </section>
      <section className="recovery-panel"><label htmlFor="recovery-confirmation">Action confirmation</label>
        <p id="confirmation-help">Type CLEAR, PUBLISH, or ROLLBACK to enable that action. Check the selected release first.</p>
        <input id="recovery-confirmation" aria-describedby="confirmation-help" autoComplete="off" disabled={disabled} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
      </section>
      <section className="recovery-panel" aria-labelledby="history-title"><h2 id="history-title">Recent recovery actions</h2>
        {state.history.length === 0 ? <p>No recovery actions recorded.</p> : <div className="table-scroll"><table className="metrics-table"><thead><tr><th>Action</th><th>Time</th><th>Epoch</th><th>Administrator</th></tr></thead><tbody>
          {state.history.map((entry, index) => <tr key={index}><td>{entry.action}</td><td><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time></td><td>{entry.previousEpoch} → {entry.epoch}</td><td><code>{entry.actorId}</code></td></tr>)}
        </tbody></table></div>}
      </section>
    </>}
  </section>
}
