import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { AdminLogEntry, AdminLogsResponse } from '@reliefcheck/contracts'
import { LogTable } from '../features/admin/LogTable'
import { fetchAdminLogs } from '../features/admin/adminApi'
import { useStaffSession } from '../features/admin/StaffSession'
import { OperationsPanel } from '../features/admin/OperationsPanel'

const PREVIEW_AVAILABLE = import.meta.env.DEV
function previewLogs(now: Date): AdminLogsResponse {
  const entry = (minutes: number, statusCode: number, endpoint: string, outcome: AdminLogEntry['outcome']): AdminLogEntry => ({
    requestId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(minutes).padStart(12, '0')}`,
    occurredAt: new Date(now.getTime() - minutes * 60_000).toISOString(), endpoint, method: endpoint === '/chat' ? 'POST' : 'GET',
    statusCode, errorCode: statusCode >= 400 ? 'DATABASE_UNAVAILABLE' : null, latencyMs: minutes * 37,
    stageTimings: endpoint === '/chat' ? { retrieve: 42, generate: 1800 } : null,
    mode: endpoint === '/chat' ? 'factual' : null, outcome, retrievalMode: endpoint === '/chat' ? 'hybrid' : null,
    disasterId: null, releaseId: null, epoch: null, providerUsage: null,
  })
  const entries = [entry(4, 200, '/chat', 'supported'), entry(11, 503, '/chat', null), entry(19, 200, '/appeals/review', 'published_warning_found')]
  return { entries, nextCursor: null, window: { from: new Date(now.getTime() - 86_400_000).toISOString(), to: now.toISOString() }, generatedAt: now.toISOString(), retentionDays: 14 }
}

export function AdminLogsPage() {
  const [searchParams] = useSearchParams()
  const { staff, token } = useStaffSession()
  const [logs, setLogs] = useState<AdminLogsResponse | null>(null)
  const [cursor, setCursor] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preview = PREVIEW_AVAILABLE && searchParams.get('preview') === '1'
  useEffect(() => { document.title = 'Usage logs · Admin · ReliefCheck' }, [])
  useEffect(() => {
    if (preview) { setLogs(previewLogs(new Date())); return }
    if (!token || staff?.role !== 'admin') { setLogs(null); return }
    const controller = new AbortController()
    const now = new Date()
    setLoading(true); setError(null)
    void fetchAdminLogs(token, { from: new Date(now.getTime() - 24 * 3_600_000), to: now, limit: 50, cursor }, controller.signal)
      .then(setLogs)
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Usage logs could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [cursor, preview, staff?.role, token])
  const windowLabel = useMemo(() => logs ? `${new Date(logs.window.from).toLocaleString()} – ${new Date(logs.window.to).toLocaleString()}` : '', [logs])

  return (
    <section aria-labelledby="page-title" className="admin-page">
      <p className="eyebrow">Admin</p>
      <h1 id="page-title">Usage logs</h1>
      <p className="lead">Safe request metadata with a 14-day retention policy. Check maintenance status below. Raw user text and credentials are never logged.</p>
      {!preview && staff?.role === 'admin' && token ? <OperationsPanel token={token} maintenance /> : null}
      {preview ? <p className="notice notice-preview" role="note"><strong>Synthetic preview data, not real traffic.</strong> This local-only preview contains invented request metadata.</p> : null}
      {!preview && !staff ? (
        <div className="notice">
          <p><strong>Staff sign-in required.</strong> Only signed-in admins can view usage logs.</p>
          {PREVIEW_AVAILABLE ? <p><a href="?preview=1">Open the synthetic layout preview</a> (local development only).</p> : null}
        </div>
      ) : null}
      {!preview && staff && staff.role !== 'admin' ? <p className="notice notice-error" role="alert">This page is limited to administrators.</p> : null}
      {loading ? <p role="status" aria-live="polite">Loading usage logs…</p> : null}
      {error ? <p className="notice notice-error" role="alert">{error}</p> : null}
      {logs && (!error || preview) ? <>
        <p className="metrics-window">Window: <strong>{windowLabel}</strong>. Showing <strong>{logs.entries.length}</strong> request records.</p>
        <LogTable entries={logs.entries} />
        {logs.nextCursor ? <button className="button" type="button" onClick={() => setCursor(logs.nextCursor ?? undefined)} disabled={loading}>Next page</button> : null}
      </> : null}
    </section>
  )
}
