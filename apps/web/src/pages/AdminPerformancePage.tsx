import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { AdminMetricsResponse } from '@reliefcheck/contracts'
import { MetricsDashboard } from '../features/admin/MetricsDashboard'
import { useStaffSession } from '../features/admin/StaffSession'
import { fetchAdminMetrics } from '../features/admin/adminApi'
import { OperationsPanel } from '../features/admin/OperationsPanel'
import { getDisasters } from '../features/chat/chatApi'

const WINDOWS = [
  { value: '1h', label: 'Last hour', hours: 1 },
  { value: '24h', label: 'Last 24 hours', hours: 24 },
  { value: '7d', label: 'Last 7 days', hours: 24 * 7 },
  { value: '14d', label: 'Last 14 days', hours: 24 * 14 },
] as const
type WindowValue = (typeof WINDOWS)[number]['value']

/** True only in `npm run dev`; Vite replaces it with `false` in production builds. */
const PREVIEW_AVAILABLE = import.meta.env.DEV

type Preview = { metrics: AdminMetricsResponse; disasterNames: Record<string, string> }

/**
 * US10 Performance section of the admin website (ai.md §12).
 * Real metrics use the verified, in-memory administrator session.
 * In local development `?preview=1` renders clearly labeled synthetic data.
 */
export function AdminPerformancePage() {
  const [searchParams] = useSearchParams()
  const [windowValue, setWindowValue] = useState<WindowValue>('24h')
  const [preview, setPreview] = useState<Preview | null>(null)
  const { staff, token } = useStaffSession()
  const [loaded, setLoaded] = useState<{ token: string; metrics: AdminMetricsResponse } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [disasterNames, setDisasterNames] = useState<Record<string, string>>({})
  const previewRequested = PREVIEW_AVAILABLE && searchParams.get('preview') === '1'
  const authorized = staff?.role === 'admin' && !!token

  useEffect(() => {
    setDisasterNames({})
    if (previewRequested || !authorized) return
    const controller = new AbortController()
    // Names are public metadata; failure must not hide otherwise valid metrics.
    void getDisasters(controller.signal)
      .then(disasters => { if (!controller.signal.aborted) setDisasterNames(Object.fromEntries(disasters.map(disaster => [disaster.id, disaster.name]))) })
      .catch(() => {})
    return () => controller.abort()
  }, [previewRequested, authorized, refresh])

  useEffect(() => {
    setLoaded(null); setError(null); setLoading(false)
    if (previewRequested || !token || staff?.role !== 'admin') return
    const controller = new AbortController()
    const now = new Date()
    const hours = WINDOWS.find(option => option.value === windowValue)!.hours
    setLoading(true)
    void fetchAdminMetrics(token, { from: new Date(now.getTime() - hours * 3_600_000), to: now }, controller.signal)
      .then(metrics => { if (!controller.signal.aborted) setLoaded({ token, metrics }) })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Metrics could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [previewRequested, token, staff?.role, windowValue, refresh])

  useEffect(() => {
    document.title = 'Performance · Admin · ReliefCheck'
  }, [])

  useEffect(() => {
    if (!previewRequested) {
      setPreview(null)
      return
    }
    let cancelled = false
    const hours = WINDOWS.find((option) => option.value === windowValue)?.hours ?? 24
    const now = new Date()
    // Dynamic import keeps the synthetic fixture out of the production bundle entirely.
    void import('../features/admin/previewMetrics').then(({ previewMetrics, PREVIEW_DISASTERS }) => {
      if (cancelled) return
      setPreview({
        metrics: previewMetrics({ from: new Date(now.getTime() - hours * 3_600_000), to: now }, now),
        disasterNames: PREVIEW_DISASTERS,
      })
    })
    return () => { cancelled = true }
  }, [previewRequested, windowValue])

  return (
    <section aria-labelledby="page-title" className="admin-page">
      <p className="eyebrow">Admin</p>
      <h1 id="page-title">Performance</h1>
      <p className="lead">Request volume, failures and latency recorded by the ReliefCheck API.</p>

      {previewRequested ? (
        <p className="notice notice-preview" role="note">
          <strong>Synthetic preview data, not real traffic.</strong> This preview exists only in local
          development so the layout can be reviewed. Every number below is invented.
        </p>
      ) : null}

      {previewRequested || authorized ? (
      <div className="metrics-controls">
        <label htmlFor="metrics-window">Time window</label>
        <select id="metrics-window" value={windowValue} onChange={(event) => setWindowValue(event.target.value as WindowValue)}>
          {WINDOWS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {!previewRequested ? <button className="button" type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh metrics</button> : null}
      </div>
      ) : null}

      {previewRequested ? (
        preview ? <MetricsDashboard metrics={preview.metrics} disasterNames={preview.disasterNames} />
          : <p aria-live="polite">Loading preview…</p>
      ) : authorized ? (
        <>
          <OperationsPanel token={token!} />
          {loading ? <p role="status">Loading metrics…</p> : null}
          {error ? <div className="notice notice-error" role="alert"><p>{error}</p><button className="button" onClick={() => setRefresh(value => value + 1)}>Retry metrics</button></div> : null}
          {loaded?.token === token && !error ? <MetricsDashboard metrics={loaded.metrics} disasterNames={disasterNames} /> : null}
        </>
      ) : staff ? <p className="notice notice-error" role="alert">This page is limited to administrators.</p> : (
        <div className="notice">
          <p><strong>Staff sign-in required.</strong> <Link to="/staff/login">Sign in</Link> with an administrator account to view real metrics.</p>
          {PREVIEW_AVAILABLE ? (
            <p><a href="?preview=1">Open the synthetic layout preview</a> (local development only).</p>
          ) : null}
        </div>
      )}
    </section>
  )
}
