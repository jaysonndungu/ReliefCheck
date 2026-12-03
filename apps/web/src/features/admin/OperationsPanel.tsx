import { useEffect, useRef, useState } from 'react'
import { ADMIN_OPERATIONS_PATH, ADMIN_MAINTENANCE_PATH, ADMIN_ARCHIVE_PATH, operationsStatusSchema, maintenanceResponseSchema, archiveResponseSchema, type OperationsStatus } from '@reliefcheck/contracts'
import { adminRequest } from './adminApi'
import { ApiError } from '../../lib/api'

/** Actual operational data; a failed read never substitutes synthetic zeroes. */
export function OperationsPanel({ token, maintenance = false, archiveEpoch, onArchived }: { token: string; maintenance?: boolean; archiveEpoch?: number; onArchived?: () => Promise<void> }) {
  const [loaded, setLoaded] = useState<{ token: string; status: OperationsStatus } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const pending = useRef<{ token: string; id: string } | null>(null)
  const pendingArchive = useRef<{ token: string; id: string; epoch: number } | null>(null)
  const [archiveConfirmation, setArchiveConfirmation] = useState('')
  const running = useRef(false)
  const currentToken = useRef(token)
  currentToken.current = token
  useEffect(() => {
    const controller = new AbortController()
    setLoaded(null); setError(null); setMessage(null)
    void adminRequest(token, ADMIN_OPERATIONS_PATH, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setLoaded({ token, status: operationsStatusSchema.parse(value) }) })
      .catch(() => { if (!controller.signal.aborted) setError('Operational status is unavailable. Check database migration 0009 and retry.') })
    return () => controller.abort()
  }, [token, refresh])
  async function maintain() {
    if (running.current) return
    running.current = true; setBusy(true); setError(null)
    if (!pending.current || pending.current.token !== token) pending.current = { token, id: crypto.randomUUID() }
    try {
      const result = maintenanceResponseSchema.parse(await adminRequest(token, ADMIN_MAINTENANCE_PATH, { requestId: pending.current.id }))
      if (currentToken.current !== token) return
      pending.current = null
      setLoaded({ token, status: result.status })
      setMessage(`Removed ${result.deletedLogs} request logs and ${result.deletedAudit} audit records. ${result.more ? 'More expired records remain; run another batch.' : 'Retention maintenance is current.'}`)
    } catch {
      if (currentToken.current === token) setError('Maintenance could not be confirmed. Retry maintenance to reuse the same operation ID.')
    } finally { running.current = false; setBusy(false) }
  }
  const status = loaded?.token === token ? loaded.status : null
  async function archive() {
    if (running.current || archiveEpoch === undefined || archiveConfirmation !== 'ARCHIVE') return
    running.current = true; setBusy(true); setError(null)
    if (!pendingArchive.current || pendingArchive.current.token !== token) pendingArchive.current = { token, id: crypto.randomUUID(), epoch: archiveEpoch }
    const intent = pendingArchive.current
    try {
      const result = archiveResponseSchema.parse(await adminRequest(token, ADMIN_ARCHIVE_PATH, { requestId: intent.id, expectedEpoch: intent.epoch, confirmation: 'ARCHIVE' }))
      if (currentToken.current !== token) return
      pendingArchive.current = null; setArchiveConfirmation('')
      setLoaded({ token, status: result.status })
      setMessage(`Archived ${result.archivedReleaseIds.length} older releases and removed ${result.deletedEmbeddings} unused embeddings. The active and previous complete releases were preserved.`)
      await onArchived?.()
    } catch (failure) {
      if (currentToken.current !== token) return
      if (failure instanceof ApiError && failure.code === 'KB_CHANGED') { pendingArchive.current = null; setArchiveConfirmation('') }
      setError(failure instanceof Error ? failure.message : 'Archiving could not be confirmed. Retry the same operation.')
    } finally { running.current = false; setBusy(false) }
  }
  const bytes = (value: number | null) => value === null ? 'Unavailable' : `${(value / 1_000_000).toFixed(1)} MB`
  return <section aria-labelledby="operations-title" className="notice">
    <h2 id="operations-title">Operational status</h2>
    {error ? <p role="alert">{error}</p> : null}
    {status ? <>
      <p>Database: {bytes(status.databaseBytes)}. Object storage: {bytes(status.storageBytes)}.</p>
      {status.capacityBlocked ? <p role="alert">New dataset builds are blocked until capacity is available and storage usage can be verified.</p> : status.capacityWarning ? <p role="status">Storage capacity is approaching the build limit.</p> : null}
      <p>Active provider calls: {status.activeProviderCalls} of 2.</p>
      {status.cooldowns.map(item => <p key={item.model}>{item.model} is cooling down until {new Date(item.until).toLocaleString()}.</p>)}
      {status.quotas.length ? <details><summary>Provider reservations</summary><ul>{status.quotas.map(item => <li key={item.key}>{item.key.split(':').slice(1,-1).join(' ')}: {item.used} reserved; resets {new Date(item.resetAt).toLocaleString()}.</li>)}</ul></details> : <p>No active provider reservations are recorded.</p>}
      <p>Last completed retention maintenance: {status.lastMaintenanceAt ? new Date(status.lastMaintenanceAt).toLocaleString() : 'Never recorded'}.</p>
      {status.overdue ? <p role="status">Retention maintenance is overdue. Run bounded batches until no expired records remain.</p> : null}
    </> : !error ? <p role="status">Loading operational status…</p> : null}
    {message ? <p role="status">{message}</p> : null}
    <button className="button button-secondary" type="button" disabled={busy} onClick={() => setRefresh(value => value + 1)}>Refresh operational status</button>
    {maintenance ? <><p>Maintenance removes up to 500 expired request logs and 500 records from each audit log per batch. Request logs are kept for 14 days and safe audit records for 90 days.</p><button className="button" type="button" disabled={busy} onClick={() => void maintain()}>{busy ? 'Running maintenance…' : 'Run retention maintenance'}</button></> : null}
    {archiveEpoch !== undefined ? <>
      <h3>Archive excess releases</h3>
      <p>Keep the active and previous complete releases, and protect ongoing builds. Archive up to five older releases after a two-minute grace period. Archived releases cannot be reloaded; source records, original files, dates and publication history remain.</p>
      <label htmlFor="archive-confirmation">Type ARCHIVE to remove older release memberships</label>
      <input id="archive-confirmation" value={archiveConfirmation} onChange={event => setArchiveConfirmation(event.target.value)} disabled={busy} autoComplete="off" />
      <button className="button" type="button" disabled={busy || archiveConfirmation !== 'ARCHIVE'} onClick={() => void archive()}>Archive excess releases</button>
    </> : null}
  </section>
}
