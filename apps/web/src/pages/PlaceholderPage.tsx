import { useEffect } from 'react'
import { PageHero } from '../components/PageHero'
import { EvidenceIcon } from '../components/EvidenceIcon'

type Props = {
  title: string
  summary: string
}

/** Clearly labeled placeholder for a screen owned by a later story. Shows no sample answers. */
export function PlaceholderPage({ title, summary }: Props) {
  useEffect(() => {
    document.title = `${title} · ReliefCheck`
  }, [title])

  return (
    <section aria-labelledby="page-title">
      <PageHero title={title} summary={summary} />
      <div className="editorial-card state-panel">
        <span className="icon-tile"><EvidenceIcon name="document" /></span>
        <div><h2>Appeal review is unavailable</h2><p>Reviewed appeal checks are not available yet.</p>
          <a href="/about">About the evidence <EvidenceIcon name="arrow" /></a></div>
      </div>
    </section>
  )
}
