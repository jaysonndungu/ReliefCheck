import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router'
import { EvidenceIcon } from '../components/EvidenceIcon'
import { PageHero } from '../components/PageHero'
import { getDisasters } from '../features/chat/chatApi'
import { ExplanationPanel } from '../features/chat/ExplanationPanel'
import { CitationList } from '../features/sources/CitationList'
import { ApiError } from '../lib/api'
import {
  type ComparisonChannel as ApiComparisonChannel,
  type ComparisonResponse,
  type Disaster,
} from '@reliefcheck/contracts'
import { compareChannels, listChannels } from '../features/channels/channelApi'

type PreviewComparisonChannel = {
  id: string
  disasterId: string
  name: string
  needs: string[]
  evidenceLabel: string
  documented: boolean
  sourceTitle: string
  sourceExcerpt: string
  reviewDate: string
  limitations: string
}

type ComparisonProps = {
  disasters: { id: string; name: string }[]
  channels: PreviewComparisonChannel[]
}

const reviewedDateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })

const ROWS = [
  { key: 'needs', title: 'Supported needs', icon: 'list' },
  { key: 'evidence', title: 'Evidence', icon: 'document' },
  { key: 'review', title: 'Reviewed', icon: 'calendar' },
  { key: 'limitations', title: 'Limitations', icon: 'warning' },
] as const satisfies ReadonlyArray<{
  key: string
  title: string
  icon: ComponentProps<typeof EvidenceIcon>['name']
}>

function ComparisonTable({ channels }: { channels: PreviewComparisonChannel[] }) {
  return (
    <>
      <div className="comparison-table-wrap" role="region" aria-label="Channel comparison" tabIndex={0}>
        <table className="comparison-table">
          <thead>
            <tr>
              <th scope="col">Evidence detail</th>
              {channels.map(({ id, name }) => (
                <th key={id} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map(({ key, title, icon }) => (
              <tr key={key}>
                <th scope="row">
                  <span>
                    <span className="icon-tile">
                      <EvidenceIcon name={icon} />
                    </span>
                    {title}
                  </span>
                </th>
                {channels.map((channel) => (
                  <td key={channel.id}>
                    {key === 'needs' && channel.needs.join(' and ')}
                    {key === 'evidence' && (
                      <>
                        <span
                          className={`evidence-status ${channel.documented ? 'status-documented_official_channel' : 'status-published_warning_found'}`}
                        >
                          <EvidenceIcon name={channel.documented ? 'check' : 'info'} />
                          <span>{channel.evidenceLabel}</span>
                        </span>
                        <a className="comparison-source-link" href={`#compare-source-${channel.id}`}>
                          View source for {channel.name}
                        </a>
                      </>
                    )}
                    {key === 'review' && (
                      <time dateTime={channel.reviewDate}>
                        {reviewedDateFormat.format(new Date(channel.reviewDate))}
                      </time>
                    )}
                    {key === 'limitations' && channel.limitations}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="comparison-sources" aria-labelledby="compare-sources">
        <h2 id="compare-sources">Supporting sources</h2>
        {channels.map(({ id, sourceTitle, sourceExcerpt }) => (
          <article key={id} id={`compare-source-${id}`} className="editorial-card" tabIndex={-1}>
            <h3>{sourceTitle}</h3>
            <p>{sourceExcerpt}</p>
          </article>
        ))}
      </section>
    </>
  )
}

function ComparisonControls({ disasters, channels }: ComparisonProps) {
  const initialDisaster = disasters[0]?.id ?? ''
  const [disasterId, setDisasterId] = useState(initialDisaster)
  const [need, setNeed] = useState('')
  const forDisaster = channels.filter((channel) => channel.disasterId === disasterId)
  const needs = [...new Set(forDisaster.flatMap((channel) => channel.needs))]
  const visibleChannels = forDisaster.filter((channel) => !need || channel.needs.includes(need))

  return (
    <>
      <form className="editorial-card comparison-filters" onSubmit={(event) => event.preventDefault()}>
        <label htmlFor="compare-disaster">
          Disaster
          <select
            id="compare-disaster"
            value={disasterId}
            onChange={(event) => {
              setDisasterId(event.target.value)
              setNeed('')
            }}
          >
            {disasters.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="compare-need">
          Supported needs
          <select id="compare-need" value={need} onChange={(event) => setNeed(event.target.value)}>
            <option value="">All needs</option>
            {needs.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => {
            setDisasterId(initialDisaster)
            setNeed('')
          }}
        >
          Clear filters
        </button>
      </form>
      <div className="comparison-intro">
        <p>Compare what the evidence documents.</p>
        <p>Illustrative data</p>
      </div>
      {visibleChannels.length >= 2 ? (
        <ComparisonTable channels={visibleChannels} />
      ) : (
        <p className="editorial-card state-panel" role="status">
          Fewer than two sample channels match these filters.
        </p>
      )}
    </>
  )
}

function LiveComparison() {
  const [disasters, setDisasters] = useState<Disaster[]>([])
  const [disasterId, setDisasterId] = useState('')
  const [needId, setNeedId] = useState('')
  const [includeHistorical, setIncludeHistorical] = useState(false)
  const [channels, setChannels] = useState<ApiComparisonChannel[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [comparing, setComparing] = useState(false)
  const [compared, setCompared] = useState<ComparisonResponse | null>(null)
  const comparisonRequest = useRef<AbortController | null>(null),
    comparisonRevision = useRef(0),
    submitting = useRef(false)
  function invalidate() {
    comparisonRevision.current++
    comparisonRequest.current?.abort()
    submitting.current = false
    setComparing(false)
    setCompared(null)
  }
  useEffect(
    () => () => {
      comparisonRevision.current++
      comparisonRequest.current?.abort()
    },
    [],
  )

  useEffect(() => {
    const controller = new AbortController()
    getDisasters(controller.signal)
      .then((items) => {
        if(controller.signal.aborted)return
        setDisasters(items)
        setDisasterId(items[0]?.id ?? '')
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'The disaster list is unavailable.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!disasterId) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setSelected([])
    setChannels([])
    setCompared(null)
    listChannels({ disasterId, needId: needId || undefined, includeHistorical }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setChannels(result.channels)
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof ApiError ? cause.message : 'The channel list is unavailable.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [disasterId, needId, includeHistorical])

  const needs = [
    ...new Map(channels.flatMap((channel) => channel.supportedNeeds).map((need) => [need.id, need])).values(),
  ]
  const toggle = (id: string) => {
    invalidate()
    setSelected((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : current.length < 4
          ? [...current, id]
          : current,
    )
  }
  const compare = async () => {
    if (selected.length < 2 || submitting.current) return
    submitting.current = true
    const revision = ++comparisonRevision.current
    const controller = new AbortController()
    comparisonRequest.current = controller
    setComparing(true)
    setError(null)
    try {
      const result = await compareChannels(
        { disasterId, campaignVersionIds: selected, includeHistorical },
        controller.signal,
      )
      if (!controller.signal.aborted && revision === comparisonRevision.current) setCompared(result)
    } catch (cause) {
      if (!controller.signal.aborted && revision === comparisonRevision.current)
        setError(cause instanceof ApiError ? cause.message : 'The comparison is unavailable.')
    } finally {
      if (revision === comparisonRevision.current) {
        setComparing(false)
        submitting.current = false
      }
    }
  }

  if (loading && !disasters.length)
    return (
      <div className="editorial-card state-panel" role="status">
        <div>
          <h2>Comparison is unavailable</h2>
          <p>Checking whether reviewed channel comparisons are available…</p>
        </div>
      </div>
    )
  if (error && !disasters.length)
    return (
      <div className="editorial-card state-panel" role="alert">
        <div>
          <h2>Comparison unavailable</h2>
          <p>{error}</p>
          <Link to="/">
            Ask ReliefCheck <EvidenceIcon name="arrow" />
          </Link>
        </div>
      </div>
    )
  return (
    <>
      <form
        className="editorial-card comparison-filters"
        onSubmit={(event) => {
          event.preventDefault()
          void compare()
        }}
      >
        <label htmlFor="compare-disaster">
          Disaster
          <select
            id="compare-disaster"
            value={disasterId}
            onChange={(event) => {
              invalidate()
              setDisasterId(event.target.value)
              setNeedId('')
            }}
          >
            {disasters.map((disaster) => (
              <option key={disaster.id} value={disaster.id}>
                {disaster.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="compare-need">
          Supported needs
          <select
            id="compare-need"
            value={needId}
            onChange={(event) => {
              invalidate()
              setNeedId(event.target.value)
            }}
          >
            <option value="">All needs</option>
            {needs.map((need) => (
              <option key={need.id} value={need.id}>
                {need.label}
              </option>
            ))}
          </select>
        </label>
        <label className="comparison-history">
          <input
            type="checkbox"
            checked={includeHistorical}
            onChange={(event) => {
              invalidate()
              setIncludeHistorical(event.target.checked)
            }}
          />{' '}
          Include historical records
        </label>
        <button type="submit" className="button button-primary" disabled={selected.length < 2 || comparing}>
          {comparing ? 'Comparing…' : `Compare selected (${selected.length})`}
        </button>
      </form>
      {error && (
        <p className="editorial-card state-panel" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p role="status">Loading reviewed channels…</p>
      ) : channels.length === 0 ? (
        <p className="editorial-card state-panel" role="status">
          No reviewed channels match these filters.
        </p>
      ) : (
        <>
          <p className="comparison-intro">
            Select 2–4 distinct organizations to compare. Historical records are labeled and are not current
            donation channels.
          </p>
          <div className="comparison-selection" role="group" aria-label="Channels to compare">
            {channels.map((channel) => (
              <label
                key={channel.campaignVersionId}
                className={`editorial-card comparison-option ${selected.includes(channel.campaignVersionId) ? 'selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(channel.campaignVersionId)}
                  onChange={() => toggle(channel.campaignVersionId)}
                />
                <span>
                  <strong>{channel.organizationName}</strong>
                  <span>{channel.campaignName}</span>
                  {!channel.current && <em>Historical — not current</em>}
                </span>
              </label>
            ))}
          </div>
          {compared && (
            <>
              <LiveComparisonTable channels={compared.channels} />
              <CitationList citations={compared.citations} snapshot={compared.snapshot} />
              {compared.contextHash && (
                <ExplanationPanel
                  label="Summarize comparison"
                  validUntil={compared.validUntil}
                  request={{
                    disasterId,
                    mode: 'comparison',
                    campaignIds: selected,
                    workflowContext: {
                      kind: 'comparison',
                      includeHistorical,
                      expectedSnapshot: compared.snapshot,
                      contextHash: compared.contextHash,
                    },
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

function LiveComparisonTable({ channels }: { channels: ApiComparisonChannel[] }) {
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value))
      : 'Unavailable in the reviewed dataset.'
  const rows: [string, (channel: ApiComparisonChannel) => ReactNode][] = [
    ['Campaign', (channel) => channel.campaignName],
    [
      'Supported needs',
      (channel) =>
        channel.supportedNeeds.map((need) => need.label).join(', ') || 'Unavailable in the reviewed dataset.',
    ],
    [
      'Documented donation channel',
      (channel) =>
        channel.officialChannelUrl ? (
          <a href={channel.officialChannelUrl} target="_blank" rel="noopener noreferrer">
            {channel.officialChannelUrl}
          </a>
        ) : (
          'Unavailable in the reviewed dataset.'
        ),
    ],
    [
      'Source',
      (channel) =>
        channel.sourceUrl ? (
          <a href={channel.sourceUrl} target="_blank" rel="noopener noreferrer">
            {channel.sourceTitle}
          </a>
        ) : (
          channel.sourceTitle
        ),
    ],
    ['Publication date', (channel) => date(channel.publicationDate)],
    ['Review date', (channel) => date(channel.reviewedAt)],
    ['Review expiry', (channel) => date(channel.reviewExpiresAt)],
    [
      'Current/historical state',
      (channel) => (channel.current ? 'Current reviewed channel' : 'Historical — not current'),
    ],
    [
      'Known limitations',
      (channel) => channel.limitations.join(' ') || 'Unavailable in the reviewed dataset.',
    ],
  ]
  return (
    <div className="comparison-table-wrap" role="region" aria-label="Channel comparison" tabIndex={0}>
      <table className="comparison-table">
        <thead>
          <tr>
            <th scope="col">Evidence detail</th>
            {channels.map((channel) => (
              <th key={channel.campaignVersionId} scope="col">
                {channel.organizationName}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([title, value]) => (
            <tr key={title}>
              <th scope="row">{title}</th>
              {channels.map((channel) => (
                <td key={channel.campaignVersionId}>{value(channel)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ComparePage({ preview }: { preview?: ComparisonProps }) {
  useEffect(() => {
    document.title = 'Compare Channels · ReliefCheck'
  }, [])

  return (
    <section className="compare-page" aria-labelledby="page-title">
      <PageHero
        title="Compare Channels"
        summary="Compare reviewed relief channels by the needs they document."
        artwork
      />
      {import.meta.env.DEV && preview ? <ComparisonControls {...preview} /> : <LiveComparison />}
    </section>
  )
}
