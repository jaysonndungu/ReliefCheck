import type { ReactNode } from 'react'
import evidenceHero from '../assets/evidence-hero.webp'

export function HeroArtwork() {
  return <img className="hero-artwork" src={evidenceHero} alt="" width="640" height="640" />
}

export function PageHero({ title, summary, artwork = false }: {
  title: ReactNode
  summary: string
  artwork?: boolean
}) {
  return (
    <header className={artwork ? 'page-hero page-hero-illustrated' : 'page-hero'}>
      <div>
        <h1 id="page-title">{title}</h1>
        <p className="lead">{summary}</p>
      </div>
      {artwork && <HeroArtwork />}
    </header>
  )
}
