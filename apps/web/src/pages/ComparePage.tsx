import { useEffect, useState, type ComponentProps } from 'react'
import { EvidenceIcon } from '../components/EvidenceIcon'
import { PageHero } from '../components/PageHero'

type ComparisonChannel = {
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
  channels: ComparisonChannel[]
}

const reviewedDateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })

const ROWS = [
  { key: 'needs', title: 'Supported needs', icon: 'list' },
  { key: 'evidence', title: 'Evidence', icon: 'document' },
  { key: 'review', title: 'Reviewed', icon: 'calendar' },
  { key: 'limitations', title: 'Limitations', icon: 'warning' },
] as const satisfies ReadonlyArray<{ key: string; title: string; icon: ComponentProps<typeof EvidenceIcon>['name'] }>

function ComparisonTable({ channels }: { channels: ComparisonChannel[] }) {
  return (
    <>
      <div className="comparison-table-wrap" role="region" aria-label="Channel comparison" tabIndex={0}>
        <table className="comparison-table">
          <thead><tr><th scope="col">Evidence detail</th>{channels.map(({ id, name }) => <th key={id} scope="col">{name}</th>)}</tr></thead>
          <tbody>
            {ROWS.map(({ key, title, icon }) => (
              <tr key={key}>
                <th scope="row"><span><span className="icon-tile"><EvidenceIcon name={icon} /></span>{title}</span></th>
                {channels.map((channel) => (
                  <td key={channel.id}>
                    {key === 'needs' && channel.needs.join(' and ')}
                    {key === 'evidence' && (
                      <>
                        <span className={`evidence-status ${channel.documented ? 'status-documented_official_channel' : 'status-published_warning_found'}`}>
                          <EvidenceIcon name={channel.documented ? 'check' : 'info'} /><span>{channel.evidenceLabel}</span>
                        </span>
                        <a className="comparison-source-link" href={`#compare-source-${channel.id}`}>View source for {channel.name}</a>
                      </>
                    )}
                    {key === 'review' && <time dateTime={channel.reviewDate}>{reviewedDateFormat.format(new Date(channel.reviewDate))}</time>}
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
            <h3>{sourceTitle}</h3><p>{sourceExcerpt}</p>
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
        <label htmlFor="compare-disaster">Disaster
          <select id="compare-disaster" value={disasterId} onChange={(event) => { setDisasterId(event.target.value); setNeed('') }}>
            {disasters.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label htmlFor="compare-need">Supported needs
          <select id="compare-need" value={need} onChange={(event) => setNeed(event.target.value)}>
            <option value="">All needs</option>
            {needs.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="button button-secondary" onClick={() => { setDisasterId(initialDisaster); setNeed('') }}>
          Clear filters
        </button>
      </form>
      <div className="comparison-intro"><p>Compare what the evidence documents.</p><p>Illustrative data</p></div>
      {visibleChannels.length >= 2
        ? <ComparisonTable channels={visibleChannels} />
        : <p className="editorial-card state-panel" role="status">Fewer than two sample channels match these filters.</p>}
    </>
  )
}

export function ComparePage({ preview }: { preview?: ComparisonProps }) {
  useEffect(() => { document.title = 'Compare Channels · ReliefCheck' }, [])

  return (
    <section className="compare-page" aria-labelledby="page-title">
      <PageHero title="Compare Channels" summary="Compare reviewed relief channels by the needs they document." artwork />
      {import.meta.env.DEV && preview ? <ComparisonControls {...preview} /> : (
        <div className="editorial-card state-panel">
          <span className="icon-tile"><EvidenceIcon name="compare" /></span>
          <div><h2>Comparison is unavailable</h2><p>Reviewed channel comparisons are not available yet. You can still ask about the published evidence.</p>
            <a href="/">Ask ReliefCheck <EvidenceIcon name="arrow" /></a></div>
        </div>
      )}
    </section>
  )
}
