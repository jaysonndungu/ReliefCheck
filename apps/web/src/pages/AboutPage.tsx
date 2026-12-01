import { useEffect } from 'react'
import { EvidenceIcon } from '../components/EvidenceIcon'
import { PageHero } from '../components/PageHero'
import { APPEAL_STATUS_ICONS, APPEAL_STATUS_LABELS } from '../features/appeals/EvidenceBadge'

const REVIEW_STEPS = [
  { icon: 'layers', title: 'Collect sources', description: 'Gather relevant sources for each disaster.' },
  { icon: 'search', title: 'Review evidence', description: 'Check what each source documents and which disaster it covers.' },
  { icon: 'document', title: 'Publish with citations', description: 'Show the reviewed materials that support each result.' },
] as const

const OUTCOMES = [
  { status: 'documented_official_channel', description: 'A reviewed record documents a matching channel for the selected disaster. The match applies to the recorded hostname or exact URL.' },
  { status: 'published_warning_found', description: 'A reviewed source records a warning about the matching target. Read the publication date for context.' },
  { status: 'insufficient_evidence', description: 'Available evidence does not support a conclusion. This can include conflicting records or information that is no longer current.' },
] as const

export function AboutPage() {
  useEffect(() => { document.title = 'About the Evidence · ReliefCheck' }, [])

  return (
    <section className="about-page" aria-labelledby="page-title">
      <PageHero title="About the Evidence" summary="How ReliefCheck reviews sources and explains its findings." />
      <section className="editorial-card review-process" aria-labelledby="review-process-heading">
        <h2 id="review-process-heading">How sources are reviewed</h2>
        <ol className="review-steps">
          {REVIEW_STEPS.map(({ icon, title, description }, index) => (
            <li key={title}>
              {index > 0 && <span className="step-arrow"><EvidenceIcon name="arrow" /></span>}
              <article className="editorial-card about-tile">
                <span className="icon-tile"><EvidenceIcon name={icon} /></span>
                <div><h3>{title}</h3><p>{description}</p></div>
              </article>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="result-meaning-heading">
        <h2 id="result-meaning-heading">What the results mean</h2>
        <ul className="outcome-grid">
          {OUTCOMES.map(({ status, description }) => (
            <li className="editorial-card about-tile" key={status}>
              <span className={`icon-tile status-${status}`}><EvidenceIcon name={APPEAL_STATUS_ICONS[status]} /></span>
              <div><h3>{APPEAL_STATUS_LABELS[status]}</h3><p>{description}</p></div>
            </li>
          ))}
        </ul>
      </section>
      <p className="evidence-limit"><EvidenceIcon name="info" /> <span>ReliefCheck provides evidence. It cannot guarantee that a donation is safe.</span></p>
    </section>
  )
}
