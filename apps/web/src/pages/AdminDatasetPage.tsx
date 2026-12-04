import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import {
  API_PREFIX,
  DATASET_PATH,
  datasetCapabilitiesSchema,
  datasetCatalogSchema,
  datasetItemSchema,
  datasetListResponseSchema,
  datasetArtifactSchema,
  datasetHistorySchema,
  type DatasetHistoryEntry,
  sourceMetadataSchema,
  registryDraftSchema,
  type DatasetItem,
  type DatasetJob,
  type DatasetCatalog,
  type SourceMetadata,
  type RegistryDraft,
} from '@reliefcheck/contracts'
import { useStaffSession } from '../features/admin/StaffSession'
import { adminRequest } from '../features/admin/adminApi'
import { handleResponse } from '../lib/api'

type Capabilities = ReturnType<typeof datasetCapabilitiesSchema.parse>
type Artifact = ReturnType<typeof datasetArtifactSchema.parse>
type Intent = { path: string; body: Record<string, unknown> }
const terminal = new Set([
  'awaiting_review',
  'ready',
  'cancelled',
  'failed',
  'published',
])
function samePageUrl(first: string, second: string | null) {
  try { return second !== null && new URL(first).href === new URL(second).href }
  catch { return false }
}

export function AdminDatasetPage() {
  const auth = useStaffSession(),
    token = auth.token,
    admin = auth.staff?.role === 'admin'
  const [caps, setCaps] = useState<Capabilities | null>(null),
    [catalog, setCatalog] = useState<DatasetCatalog | null>(null)
  const [kind, setKind] = useState<'source' | 'record' | 'url'>('source'),
    [items, setItems] = useState<DatasetItem[]>([]),
    [cursor, setCursor] = useState<string | null>(null)
  const [filter, setFilter] = useState(''),
    [disasterFilter, setDisasterFilter] = useState('')
  const [item, setItem] = useState<DatasetItem | null>(null),
    [artifact, setArtifact] = useState<Artifact | null>(null),
    [history, setHistory] = useState<DatasetHistoryEntry[]>([])
  const [preview, setPreview] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [pending, setPending] = useState<Intent | null>(null),
    lock = useRef(false),
    [automatic, setAutomatic] = useState<string | null>(null)
  const [selection, setSelection] = useState<{
    sources: string[]
    campaigns: string[]
    warnings: string[]
  }>({ sources: [], campaigns: [], warnings: [] })
  const [confirmation, setConfirmation] = useState(''),
    [ack, setAck] = useState(false),
    [reason, setReason] = useState('')
  const [url, setUrl] = useState(''),
    [hosts, setHosts] = useState(''),
    [approvedUrl, setApprovedUrl] = useState('')
  const [urls, setUrls] = useState<DatasetItem[]>([]),
    [file, setFile] = useState<File | null>(null)
  const [recordKind, setRecordKind] = useState<'campaign' | 'warning'>(
    'campaign',
  )
  const [record, setRecord] = useState<RegistryDraft | null>(null)
  const openSequence = useRef(0),
    refreshSequence = useRef(0)
  const [draftIdentity, setDraftIdentity] = useState(() => ({
    logicalId: crypto.randomUUID(),
    organizationId: crypto.randomUUID(),
  }))
  const [evidenceSource, setEvidenceSource] = useState(''),
    [passages, setPassages] = useState<
      { id: string; text: string; locator: string }[]
    >([])
  const [evidenceField, setEvidenceField] = useState('match'),
    [evidenceChunk, setEvidenceChunk] = useState('')
  const [metadata, setMetadata] = useState<SourceMetadata>({
    title: '',
    publisher: null,
    language: 'en',
    publicationDate: null,
    disasterIds: [],
    authority: 'context',
    provenanceUrl: null,
  })
  const disabled = busy || !caps?.schema || pending !== null
  const query = useCallback(
    (more?: string) =>
      `${DATASET_PATH}/items?${new URLSearchParams({ kind, ...(filter ? { status: filter } : {}), ...(disasterFilter ? { disasterId: disasterFilter } : {}), ...(more ? { cursor: more } : {}) })}`,
    [kind, filter, disasterFilter],
  )
  const refresh = useCallback(async () => {
    if (!token) return
    const version = ++refreshSequence.current
    const nextCaps = datasetCapabilitiesSchema.parse(
      await adminRequest(token, `${DATASET_PATH}/capabilities`),
    )
    if (version !== refreshSequence.current) return
    setCaps(nextCaps)
    if (!nextCaps.schema) return
    const [raw, rawList, rawUrls] = await Promise.all([
      adminRequest(token, `${DATASET_PATH}/catalog`),
      adminRequest(token, query()),
      adminRequest(token, `${DATASET_PATH}/items?kind=url&status=approved`),
    ])
    const next = datasetCatalogSchema.parse(raw),
      list = datasetListResponseSchema.parse(rawList)
    if (version !== refreshSequence.current) return
    setCatalog(next)
    setItems(list.items)
    setCursor(list.nextCursor)
    setUrls(datasetListResponseSchema.parse(rawUrls).items)
    setSelection((current) =>
      current.sources.length
        ? current
        : {
            sources: next.activeSources,
            campaigns: next.campaigns,
            warnings: next.warnings,
          },
    )
  }, [token, query])
  useEffect(() => {
    document.title = 'Dataset management · ReliefCheck'
    if (token)
      void refresh().catch((e) =>
        setError(
          e instanceof Error ? e.message : 'Dataset tools are unavailable.',
        ),
      )
  }, [refresh, token])
  async function open(next: DatasetItem) {
    const version = ++openSequence.current
    setKind(next.kind)
    setItem(next)
    setArtifact(null)
    setHistory([])
    setPreview(0)
    setApprovedUrl('')
    setFile(null)
    setAck(false)
    setReason('')
    if (next.kind === 'source')
      setMetadata(sourceMetadataSchema.parse(next.metadata))
    if (next.kind === 'url' && 'url' in next.metadata) {
      setUrl(next.metadata.url)
      setHosts(next.metadata.redirectHosts.join(', '))
    }
    if (next.kind === 'record') {
      const value = registryDraftSchema.parse(next.metadata)
      setRecord(value)
      setRecordKind(value.kind)
    }
    if (!token) return
    const rawHistory = await adminRequest(
      token,
      `${DATASET_PATH}/items/${next.id}/history`,
    )
    if (version !== openSequence.current) return
    setHistory(datasetHistorySchema.parse(rawHistory))
    if (next.artifactId) {
      const snapshot = datasetArtifactSchema.parse(
        await adminRequest(token, `${DATASET_PATH}/items/${next.id}/artifact`),
      )
      if (version === openSequence.current) setArtifact(snapshot)
    }
  }
  async function execute(intent: Intent) {
    if (!token || lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setPending(intent)
    try {
      const result = await adminRequest(token, intent.path, intent.body)
      setPending(null)
      setConfirmation('')
      setNotice('Saved. Draft changes become public only after publication.')
      const parsed = datasetItemSchema.safeParse(result)
      if (parsed.success) await open(parsed.data)
      await refresh()
      if (
        intent.path.endsWith('/advance') &&
        terminal.has((result as DatasetJob).status)
      )
        setAutomatic(null)
    } catch (e) {
      setAutomatic(null)
      setError(
        e instanceof Error
          ? e.message
          : 'Action failed. Retry the saved action.',
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function mutate(path: string, body: Record<string, unknown>) {
    void execute({ path, body: { ...body, requestId: crypto.randomUUID() } })
  }
  const autoJob = catalog?.jobs.find((j) => j.id === automatic)
  useEffect(() => {
    if (
      !autoJob ||
      busy ||
      pending ||
      terminal.has(autoJob.status) ||
      autoJob.status === 'retryable_failed'
    )
      return
    const timer = window.setTimeout(
      () => mutate(`${DATASET_PATH}/jobs/${autoJob.id}/advance`, {}),
      400,
    )
    return () => window.clearTimeout(timer)
  }, [automatic, autoJob?.status, autoJob?.completed, busy, pending])
  function fresh() {
    openSequence.current++
    setItem(null)
    setArtifact(null)
    setHistory([])
    setRecord(null)
    setDraftIdentity({
      logicalId: crypto.randomUUID(),
      organizationId: crypto.randomUUID(),
    })
    setMetadata({
      title: '',
      publisher: null,
      language: 'en',
      publicationDate: null,
      disasterIds: catalog?.disasters[0] ? [catalog.disasters[0].id] : [],
      authority: 'context',
      provenanceUrl: null,
    })
    setUrl('')
    setHosts('')
    setApprovedUrl('')
    setFile(null)
  }
  function seedRecord(type: 'campaign' | 'warning'): RegistryDraft {
    const common = {
      logicalId: draftIdentity.logicalId,
      disasterId: catalog?.disasters[0]?.id ?? '',
      matchScope: 'exact_url' as const,
      matchValue: '',
      hostScopeReviewed: false,
      evidence: [],
    }
    return type === 'campaign'
      ? {
          ...common,
          kind: type,
          organizationId: draftIdentity.organizationId,
          organizationName: '',
          campaignName: '',
          officialChannelUrl: '',
          primaryEvidenceConfirmed: true,
          reviewExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
          effectiveFrom: null,
          effectiveUntil: null,
          limitations: [],
          needs: [],
        }
      : {
          ...common,
          kind: type,
          title: '',
          publicationDate: null,
          retracted: false,
          supersedes: null,
        }
  }
  function save(event: FormEvent) {
    event.preventDefault()
    const value =
      kind === 'source'
        ? metadata
        : kind === 'url'
          ? {
              url,
              redirectHosts: hosts
                .split(',')
                .map((h) => h.trim())
                .filter(Boolean),
            }
          : (record ?? seedRecord(recordKind))
    mutate(
      item ? `${DATASET_PATH}/items/${item.id}/edit` : `${DATASET_PATH}/items`,
      item
        ? { expectedRevision: item.revision, metadata: value }
        : { kind, metadata: value },
    )
  }
  function review(decision: string) {
    if (item)
      mutate(`${DATASET_PATH}/items/${item.id}/review`, {
        expectedRevision: item.revision,
        expectedHash: item.hash,
        decision,
        acknowledgeWarnings: ack,
        reason,
      })
  }
  async function upload() {
    if (!token || !item || !file || lock.current) return
    const operation = crypto.randomUUID()
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`${API_PREFIX}${DATASET_PATH}/uploads`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'x-operation-id': operation,
          'x-source-id': item.id,
          'x-revision': String(item.revision),
          'x-filename': encodeURIComponent(file.name),
        },
        body: file,
      })
      await handleResponse(response)
      await refresh()
      setNotice('Upload saved. Resume extraction in Jobs.')
      setFile(null)
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Upload could not be saved. Retry the same file; duplicate intake is prevented.',
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function original() {
    if (!token || !item) return
    try {
      const response = await fetch(
        `${API_PREFIX}${DATASET_PATH}/items/${item.id}/original`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!response.ok) {
        await handleResponse(response)
        return
      }
      const href = URL.createObjectURL(await response.blob()),
        link = document.createElement('a')
      link.href = href
      link.download = 'source-snapshot.bin'
      link.click()
      URL.revokeObjectURL(href)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Snapshot is unavailable.')
    }
  }
  async function chooseEvidence(id: string) {
    setEvidenceSource(id)
    setEvidenceChunk('')
    if (token && id)
      setPassages(
        (await adminRequest(
          token,
          `${DATASET_PATH}/evidence/${id}`,
        )) as typeof passages,
      )
  }
  const updateRecord = (value: Partial<RegistryDraft>) =>
    setRecord(
      (current) =>
        ({ ...(current ?? seedRecord(recordKind)), ...value }) as RegistryDraft,
    )
  function toggle(group: 'sources' | 'campaigns' | 'warnings', id: string) {
    setSelection((s) => ({
      ...s,
      [group]: s[group].includes(id)
        ? s[group].filter((v) => v !== id)
        : [...s[group], id],
    }))
  }
  if (!auth.staff || !token)
    return (
      <section className="page-stack">
        <h1>Dataset management</h1>
        <p>
          <Link to="/staff/login">Sign in with your staff account</Link> to
          manage reviewed evidence.
        </p>
      </section>
    )
  const currentRecord = record ?? seedRecord(recordKind)
  const chunks = artifact?.preparation.chunks ?? []
  return (
    <section className="page-stack dataset-page" aria-busy={busy}>
      <header>
        <p className="eyebrow">Staff workspace</p>
        <h1>Dataset management</h1>
        <p>
          Save sources, review evidence, then build a release. The current
          corpus stays available until an administrator publishes.
        </p>
        <Link to="/admin/recovery">Recovery and retained releases</Link>
      </header>
      <p role="status">
        {caps?.message ?? 'Checking dataset tools…'}{' '}
        {caps?.schema &&
          `Epoch ${caps.epoch} · Active release: ${caps.activeReleaseId ?? 'None'}`}
      </p>
      {error && (
        <div role="alert">
          <p>{error}</p>
          {pending && (
            <>
              <button disabled={busy} onClick={() => void execute(pending)}>
                Retry saved action
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setPending(null)
                  void refresh()
                }}
              >
                Refresh and discard pending action
              </button>
            </>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      <button
        disabled={busy}
        onClick={() => void refresh().catch((e) => setError(e.message))}
      >
        Refresh status
      </button>
      <div className="dataset-columns">
        <section className="card">
          <h2>Saved work</h2>
          <label>
            Type
            <select
              value={kind}
              disabled={busy || pending !== null}
              onChange={(e) => {
                setKind(e.target.value as typeof kind)
                fresh()
              }}
            >
              <option value="source">Sources</option>
              <option value="record">Campaigns and warnings</option>
              <option value="url">Webpage permissions</option>
            </select>
          </label>
          <label>
            Status
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All statuses</option>
              {[
                'draft',
                'awaiting_review',
                'approved',
                'rejected',
                'archived',
              ].map((s) => (
                <option key={s} value={s}>
                  {s.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label>
            Disaster
            <select
              value={disasterFilter}
              onChange={(e) => setDisasterFilter(e.target.value)}
            >
              <option value="">Both disasters</option>
              {catalog?.disasters.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button disabled={disabled} onClick={fresh}>
            New {kind === 'record' ? 'record' : kind}
          </button>
          <ul>
            {items.map((i) => (
              <li key={i.id}>
                <button
                  disabled={busy}
                  aria-current={i.id === item?.id ? 'true' : undefined}
                  onClick={() => void open(i).catch((e) => setError(e.message))}
                >
                  {'title' in i.metadata
                    ? i.metadata.title
                    : 'campaignName' in i.metadata
                      ? i.metadata.campaignName
                      : 'url' in i.metadata
                        ? i.metadata.url
                        : 'Record'}{' '}
                  · {i.status.replaceAll('_', ' ')} · revision {i.revision}
                </button>
              </li>
            ))}
          </ul>
          {cursor && (
            <button
              disabled={busy}
              onClick={() => {
                void adminRequest(token, query(cursor))
                  .then((raw) => {
                    const list = datasetListResponseSchema.parse(raw)
                    setItems((old) => [...old, ...list.items])
                    setCursor(list.nextCursor)
                  })
                  .catch((e) => setError(e.message))
              }}
            >
              Load more saved work
            </button>
          )}
        </section>
        <section className="card">
          <h2>{item ? 'Edit saved work' : 'Create draft'}</h2>
          {item && (
            <p>
              Revision {item.revision} · {item.status.replaceAll('_', ' ')}.
              Saving edits requires a new review.
            </p>
          )}
          <form onSubmit={save}>
            <fieldset disabled={disabled}>
              {kind === 'source' && (
                <>
                  <label>
                    Title
                    <input
                      required
                      maxLength={500}
                      value={metadata.title}
                      onChange={(e) =>
                        setMetadata({ ...metadata, title: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Publisher
                    <input
                      maxLength={500}
                      value={metadata.publisher ?? ''}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          publisher: e.target.value || null,
                        })
                      }
                    />
                  </label>
                  <label>
                    Language
                    <input
                      maxLength={30}
                      value={metadata.language ?? ''}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          language: e.target.value || null,
                        })
                      }
                    />
                  </label>
                  <label>
                    Publication date
                    <input
                      type="date"
                      value={metadata.publicationDate ?? ''}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          publicationDate: e.target.value || null,
                        })
                      }
                    />
                  </label>
                  <label>
                    Source URL (required for webpage intake)
                    <input
                      type="url"
                      value={metadata.provenanceUrl ?? ''}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          provenanceUrl: e.target.value || null,
                        })
                      }
                    />
                  </label>
                  <label>
                    Authority
                    <select
                      value={metadata.authority}
                      onChange={(e) =>
                        setMetadata({
                          ...metadata,
                          authority: e.target
                            .value as SourceMetadata['authority'],
                        })
                      }
                    >
                      <option value="context">Context</option>
                      <option value="primary">Primary official source</option>
                      <option value="warning">Published warning</option>
                    </select>
                  </label>
                  <fieldset>
                    <legend>Disasters covered</legend>
                    {catalog?.disasters.map((d) => (
                      <label key={d.id}>
                        <input
                          type="checkbox"
                          checked={metadata.disasterIds.includes(d.id)}
                          onChange={() =>
                            setMetadata({
                              ...metadata,
                              disasterIds: metadata.disasterIds.includes(d.id)
                                ? metadata.disasterIds.filter(
                                    (id) => id !== d.id,
                                  )
                                : [...metadata.disasterIds, d.id],
                            })
                          }
                        />
                        {d.name}
                      </label>
                    ))}
                  </fieldset>
                </>
              )}
              {kind === 'url' && (
                <>
                  <p>
                    Administrator approval permits fetching this exact URL and
                    redirects to the listed hosts. It does not approve the page
                    as evidence.
                  </p>
                  <label>
                    Exact HTTPS URL
                    <input
                      required
                      type="url"
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value)
                        try {
                          setHosts(new URL(e.target.value).hostname)
                        } catch {}
                      }}
                    />
                  </label>
                  <label>
                    Allowed redirect hosts (comma separated)
                    <input
                      required
                      value={hosts}
                      onChange={(e) => setHosts(e.target.value)}
                    />
                  </label>
                </>
              )}
              {kind === 'record' && (
                <>
                  <label>
                    Record type
                    <select
                      value={currentRecord.kind}
                      onChange={(e) => {
                        const type = e.target.value as typeof recordKind
                        setRecordKind(type)
                        setRecord(seedRecord(type))
                      }}
                    >
                      <option value="campaign">Campaign</option>
                      <option value="warning">Published warning</option>
                    </select>
                  </label>
                  <label>
                    Logical record ID
                    <input
                      required
                      value={currentRecord.logicalId}
                      onChange={(e) =>
                        updateRecord({ logicalId: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Disaster
                    <select
                      value={currentRecord.disasterId}
                      onChange={(e) =>
                        updateRecord({ disasterId: e.target.value })
                      }
                    >
                      {catalog?.disasters.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Match scope
                    <select
                      value={currentRecord.matchScope}
                      onChange={(e) =>
                        updateRecord({
                          matchScope: e.target.value as 'host' | 'exact_url',
                        })
                      }
                    >
                      <option value="exact_url">Exact URL</option>
                      <option value="host">Entire hostname</option>
                    </select>
                  </label>
                  <label>
                    Reviewed target
                    <input
                      required
                      value={currentRecord.matchValue}
                      onChange={(e) =>
                        updateRecord({ matchValue: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={currentRecord.hostScopeReviewed}
                      onChange={(e) =>
                        updateRecord({ hostScopeReviewed: e.target.checked })
                      }
                    />
                    I reviewed the entire hostname scope. Shared platforms
                    require an exact URL.
                  </label>
                  {currentRecord.kind === 'campaign' ? (
                    <>
                      <label>
                        Organization
                        <select
                          value={
                            catalog?.organizations.some(
                              (o) => o.id === currentRecord.organizationId,
                            )
                              ? currentRecord.organizationId
                              : ''
                          }
                          onChange={(e) => {
                            const org = catalog?.organizations.find(
                              (o) => o.id === e.target.value,
                            )
                            if (org)
                              updateRecord({
                                organizationId: org.id,
                                organizationName: org.name,
                              })
                            else
                              updateRecord({
                                organizationId: crypto.randomUUID(),
                                organizationName: '',
                              })
                          }}
                        >
                          <option value="">New organization</option>
                          {catalog?.organizations.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Organization name
                        <input
                          required
                          value={currentRecord.organizationName}
                          onChange={(e) =>
                            updateRecord({ organizationName: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Campaign name
                        <input
                          required
                          value={currentRecord.campaignName}
                          onChange={(e) =>
                            updateRecord({ campaignName: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Official channel URL
                        <input
                          required
                          type="url"
                          value={currentRecord.officialChannelUrl}
                          onChange={(e) =>
                            updateRecord({ officialChannelUrl: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Review expires at (ISO date and time)
                        <input
                          required
                          value={currentRecord.reviewExpiresAt}
                          onChange={(e) =>
                            updateRecord({ reviewExpiresAt: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Effective from
                        <input
                          type="date"
                          value={currentRecord.effectiveFrom ?? ''}
                          onChange={(e) =>
                            updateRecord({
                              effectiveFrom: e.target.value || null,
                            })
                          }
                        />
                      </label>
                      <label>
                        Effective until
                        <input
                          type="date"
                          value={currentRecord.effectiveUntil ?? ''}
                          onChange={(e) =>
                            updateRecord({
                              effectiveUntil: e.target.value || null,
                            })
                          }
                        />
                      </label>
                      <label>
                        Limitations (one per line)
                        <textarea
                          value={currentRecord.limitations.join('\n')}
                          onChange={(e) =>
                            updateRecord({
                              limitations: e.target.value
                                .split('\n')
                                .filter(Boolean),
                            })
                          }
                        />
                      </label>
                      {currentRecord.needs.map((need) => (
                        <label key={need.id}>
                          Reviewed label for {need.slug}
                          <input
                            value={need.label}
                            onChange={(e) =>
                              updateRecord({
                                needs: currentRecord.needs.map((n) =>
                                  n.id === need.id
                                    ? { ...n, label: e.target.value }
                                    : n,
                                ),
                              })
                            }
                          />
                        </label>
                      ))}
                      <fieldset>
                        <legend>Documented needs</legend>
                        {catalog?.needs.map((n) => (
                          <label key={n.id}>
                            <input
                              type="checkbox"
                              checked={currentRecord.needs.some(
                                (v) => v.id === n.id,
                              )}
                              onChange={() =>
                                updateRecord({
                                  needs: currentRecord.needs.some(
                                    (v) => v.id === n.id,
                                  )
                                    ? currentRecord.needs.filter(
                                        (v) => v.id !== n.id,
                                      )
                                    : [...currentRecord.needs, n],
                                })
                              }
                            />
                            {n.label}
                          </label>
                        ))}
                        <label>
                          New need label
                          <input
                            onBlur={(e) => {
                              const label = e.target.value.trim()
                              if (
                                label &&
                                !currentRecord.needs.some(
                                  (n) => n.label === label,
                                )
                              )
                                updateRecord({
                                  needs: [
                                    ...currentRecord.needs,
                                    {
                                      id: crypto.randomUUID(),
                                      slug: label
                                        .toLowerCase()
                                        .replace(/[^a-z0-9]+/g, '-'),
                                      label,
                                    },
                                  ],
                                })
                              e.target.value = ''
                            }}
                          />
                        </label>
                      </fieldset>
                    </>
                  ) : (
                    <>
                      <label>
                        Warning title
                        <input
                          required
                          value={currentRecord.title}
                          onChange={(e) =>
                            updateRecord({ title: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Publication date
                        <input
                          type="date"
                          value={currentRecord.publicationDate ?? ''}
                          onChange={(e) =>
                            updateRecord({
                              publicationDate: e.target.value || null,
                            })
                          }
                        />
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={currentRecord.retracted}
                          onChange={(e) =>
                            updateRecord({ retracted: e.target.checked })
                          }
                        />
                        Warning retracted
                      </label>
                      <label>
                        Superseded warning version ID
                        <input
                          value={currentRecord.supersedes ?? ''}
                          onChange={(e) =>
                            updateRecord({ supersedes: e.target.value || null })
                          }
                        />
                      </label>
                    </>
                  )}
                  <fieldset>
                    <legend>Material field evidence</legend>
                    <p>
                      Choose approved passages. The server saves the original
                      text and locator. Campaign channel evidence must come from
                      a primary source.
                    </p>
                    <label>
                      Approved source
                      <select
                        value={evidenceSource}
                        onChange={(e) =>
                          void chooseEvidence(e.target.value).catch((e) =>
                            setError(e.message),
                          )
                        }
                      >
                        <option value="">Choose source</option>
                        {catalog?.sources
                          .filter((s) =>
                            s.disasterIds.includes(currentRecord.disasterId),
                          )
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.title} ({s.authority})
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Field
                      <select
                        value={evidenceField}
                        onChange={(e) => setEvidenceField(e.target.value)}
                      >
                        {[
                          'identity',
                          'channel',
                          'match',
                          'warning',
                          'needs',
                          'limitations',
                          'dates',
                        ].map((f) => (
                          <option key={f}>{f}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Passage
                      <select
                        value={evidenceChunk}
                        onChange={(e) => setEvidenceChunk(e.target.value)}
                      >
                        <option value="">Choose passage</option>
                        {passages.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.locator}: {p.text.slice(0, 160)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p>{passages.find((p) => p.id === evidenceChunk)?.text}</p>
                    <button
                      type="button"
                      disabled={
                        !evidenceChunk || currentRecord.evidence.length >= 6
                      }
                      onClick={() =>
                        updateRecord({
                          evidence: [
                            ...currentRecord.evidence,
                            {
                              sourceVersionId: evidenceSource,
                              chunkId: evidenceChunk,
                              fieldKey: evidenceField,
                            },
                          ],
                        })
                      }
                    >
                      Add field evidence
                    </button>
                    <ul>
                      {currentRecord.evidence.map((e, index) => (
                        <li key={`${index}-${e.chunkId}`}>
                          {e.fieldKey} · {e.sourceVersionId}
                          <button
                            type="button"
                            onClick={() =>
                              updateRecord({
                                evidence: currentRecord.evidence.filter(
                                  (_, i) => i !== index,
                                ),
                              })
                            }
                          >
                            Remove {e.fieldKey} evidence
                          </button>
                        </li>
                      ))}
                    </ul>
                  </fieldset>
                </>
              )}
              <button type="submit">
                {item ? 'Save revision' : 'Save draft'}
              </button>
            </fieldset>
          </form>
          {item && kind === 'source' && (
            <fieldset disabled={disabled || !caps?.storage}>
              <legend>Extract a saved snapshot</legend>
              <label>
                TXT, Markdown, or text PDF (2 MB, 30 pages)
                <input
                  key={`${item.id}:${openSequence.current}`}
                  type="file"
                  accept=".txt,.md,.pdf"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
              <button disabled={!file} onClick={() => void upload()}>
                Save uploaded snapshot
              </button>
              <label>
                Approved webpage
                <select
                  value={approvedUrl}
                  onChange={(e) => setApprovedUrl(e.target.value)}
                >
                  <option value="">Choose approved URL</option>
                  {urls.map((u) => (
                    <option key={u.id} value={u.id}>
                      {'url' in u.metadata ? u.metadata.url : u.id}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={!approvedUrl || !urls.some(u => u.id === approvedUrl && 'url' in u.metadata && samePageUrl(u.metadata.url, metadata.provenanceUrl))}
                onClick={() =>
                  mutate(`${DATASET_PATH}/intakes`, {
                    sourceId: item.id,
                    expectedRevision: item.revision,
                    approvedUrlId: approvedUrl,
                  })
                }
              >
                Queue approved webpage
              </button>
            </fieldset>
          )}
          {artifact && (
            <section>
              <h3>Review extracted evidence</h3>
              <button onClick={() => void original()}>
                Download original snapshot
              </button>
              <p>
                Raw hash: <code>{artifact.raw.hash}</code>
              </p>
              <p>
                Flags:{' '}
                {[
                  ...artifact.preparation.flags,
                  ...artifact.preparation.adapterWarnings,
                ].join(', ') || 'None'}
              </p>
              <details>
                <summary>Extracted text</summary>
                {artifact.document.blocks.map((b, i) => (
                  <p key={i}>
                    {b.page && `Page ${b.page}: `}
                    {b.text}
                  </p>
                ))}
              </details>
              <h4>Cleaned passages ({chunks.length})</h4>
              {chunks.slice(preview, preview + 10).map((c) => (
                <div key={c.ordinal}>
                  <p>
                    <strong>
                      Passage {c.ordinal + 1}
                      {c.page && ` · Page ${c.page}`}
                    </strong>
                  </p>
                  <p>{c.text}</p>
                </div>
              ))}
              <button
                disabled={preview === 0}
                onClick={() => setPreview(Math.max(0, preview - 10))}
              >
                Previous passages
              </button>
              <button
                disabled={preview + 10 >= chunks.length}
                onClick={() => setPreview(preview + 10)}
              >
                Next passages
              </button>
            </section>
          )}
          {item && (
            <fieldset disabled={disabled}>
              <legend>Review revision {item.revision}</legend>
              <label>
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                />
                I checked the extracted passages, metadata, evidence and any
                warnings.
              </label>
              <label>
                Review reason
                <input
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                disabled={
                  !ack ||
                  (item.kind === 'url' && !admin) ||
                  item.status === 'approved' ||
                  (item.kind==='source' && (!artifact || artifact.preparation.chunks.length===0))
                }
                onClick={() => review('approve')}
              >
                {item.kind === 'url'
                  ? 'Approve fetch permission'
                  : 'Approve evidence'}
              </button>
              <button onClick={() => review('reject')}>Reject</button>
              <button onClick={() => review('renew')}>
                Begin explicit re-review
              </button>
              <button
                onClick={() =>
                  review(item.kind === 'url' ? 'revoke' : 'archive')
                }
              >
                {item.kind === 'url' ? 'Revoke permission' : 'Archive draft'}
              </button>
              <p>
                Reviewing and archiving do not change the published release.
                Explicitly exclude obsolete versions when building.
              </p>
            </fieldset>
          )}
          {!!history.length && (
            <details>
              <summary>Recent revisions</summary>
              <ul>
                {history.map((h) => (
                  <li key={h.item.revision}>
                    Revision {h.item.revision} · {h.item.status} ·{' '}
                    {h.occurredAt} · Staff {h.actorId}
                    {h.reason && ` · ${h.reason}`}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
      <section className="card">
        <h2>Build the next release</h2>
        <p>
          Membership starts with the current release. Select one approved
          version per source. Excluding evidence used by a retained campaign or
          warning blocks the build. Both disasters require reviewed passages.
        </p>
        <fieldset disabled={disabled}>
          <legend>Approved sources</legend>
          {catalog?.sources.map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={selection.sources.includes(s.id)}
                onChange={() => toggle('sources', s.id)}
              />
              {s.title} · {s.id.slice(0, 8)}
            </label>
          ))}
        </fieldset>
        {(['campaigns', 'warnings'] as const).map((group) => (
          <fieldset disabled={disabled} key={group}>
            <legend>
              {group === 'campaigns' ? 'Campaign versions' : 'Warning versions'}
            </legend>
            {[
              ...new Set([
                ...(catalog?.[group] ?? []),
                ...(catalog?.records
                  .filter(
                    (r) =>
                      r.kind ===
                      (group === 'campaigns' ? 'campaign' : 'warning'),
                  )
                  .map((r) => r.id) ?? []),
                ...items
                  .filter(
                    (i) =>
                      i.kind === 'record' &&
                      i.status === 'approved' &&
                      'kind' in i.metadata &&
                      i.metadata.kind ===
                        (group === 'campaigns' ? 'campaign' : 'warning'),
                  )
                  .flatMap((i) =>
                    i.approvedVersionId ? [i.approvedVersionId] : [],
                  ),
              ]),
            ].map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={selection[group].includes(id)}
                  onChange={() => toggle(group, id)}
                />
                {catalog?.records.find((r) => r.id === id)?.title ?? id} ·{' '}
                {id.slice(0, 8)}
              </label>
            ))}
          </fieldset>
        ))}
        <button
          disabled={disabled || !caps?.embedding}
          onClick={() =>
            mutate(`${DATASET_PATH}/builds`, {
              expectedEpoch: caps?.epoch,
              sourceVersionIds: selection.sources,
              campaignVersionIds: selection.campaigns,
              warningVersionIds: selection.warnings,
            })
          }
        >
          Start resumable build
        </button>
      </section>
      <section className="card">
        <h2>Jobs and publication</h2>
        <p>
          Jobs survive reopening this screen and restarting the API. Resume runs
          bounded steps while this page is open. Reloading the page ends your
          staff session; sign in again to resume.
        </p>
        {catalog?.jobs.map((j) => (
          <article key={j.id}>
            <h3>
              {j.kind === 'build' ? 'Release build' : 'Source extraction'} ·{' '}
              {j.status === 'ready'
                ? 'Ready to publish'
                : j.status.replaceAll('_', ' ')}
            </h3>
            <p>
              {j.completed} / {j.total} · {j.id}
            </p>
            {j.kind === 'build' && (
              <details>
                <summary>Review this build’s captured membership</summary>
                <p>
                  Publication activates these versions, independently of the
                  selection for a new build above.
                </p>
                <ul>
                  {j.sourceVersionIds.map((id) => (
                    <li key={id}>
                      {catalog.sources.find((s) => s.id === id)?.title ??
                        'Retained source'}{' '}
                      · {id}
                    </li>
                  ))}
                </ul>
                <p>Campaigns: {j.campaignVersionIds.join(', ') || 'None'}</p>
                <p>Warnings: {j.warningVersionIds.join(', ') || 'None'}</p>
              </details>
            )}
            {j.total > 0 && (
              <progress
                max={j.total}
                value={j.completed}
                aria-label={`${j.kind} progress`}
              />
            )}{' '}
            {j.errorCode && (
              <p role="status">
                {j.errorCode}.{' '}
                {j.retryAt &&
                  `Retry after ${new Date(j.retryAt).toLocaleString()}.`}
              </p>
            )}
            {j.itemId && (
              <button
                disabled={busy}
                onClick={() =>
                  void adminRequest(token, `${DATASET_PATH}/items/${j.itemId}`)
                    .then((v) => open(datasetItemSchema.parse(v)))
                    .catch((e) => setError(e.message))
                }
              >
                Open source review
              </button>
            )}
            {!terminal.has(j.status) && (
              <>
                <button
                  disabled={
                    disabled ||
                    (!!j.retryAt && Date.parse(j.retryAt) > Date.now())
                  }
                  onClick={() => {
                    setAutomatic(j.id)
                    mutate(`${DATASET_PATH}/jobs/${j.id}/advance`, {})
                  }}
                >
                  Resume
                </button>
                <button disabled={busy} onClick={() => setAutomatic(null)}>
                  Pause in this browser
                </button>
              </>
            )}
            {!['published', 'cancelled', 'failed', 'awaiting_review'].includes(
              j.status,
            ) && (
              <button
                disabled={disabled}
                onClick={() => {
                  setAutomatic(null)
                  mutate(`${DATASET_PATH}/jobs/${j.id}/cancel`, {})
                }}
              >
                Cancel job
              </button>
            )}
            {j.status === 'ready' && (
              <>
                <label>
                  Type PUBLISH to activate this release
                  <input
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                    autoComplete="off"
                  />
                </label>
                <button
                  disabled={disabled || !admin || confirmation !== 'PUBLISH'}
                  onClick={() =>
                    mutate(`${DATASET_PATH}/jobs/${j.id}/publish`, {
                      expectedEpoch: caps?.epoch,
                      confirmation,
                    })
                  }
                >
                  Publish release
                </button>
              </>
            )}
          </article>
        ))}
      </section>
    </section>
  )
}
