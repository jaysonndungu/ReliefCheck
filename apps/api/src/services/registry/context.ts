import { createHash } from 'node:crypto'
import type { Citation } from '@reliefcheck/contracts'

/** Hash only a server-owned public projection; request IDs and clocks are excluded. */
export function contextHash(value: unknown): string {
  const canonical = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(canonical)
      : item && typeof item === 'object'
        ? Object.fromEntries(
            Object.entries(item)
              .filter(([, v]) => v !== undefined)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : item
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')
}

export class RegistryError extends Error {
  constructor(readonly code: 'REGISTRY_LIMIT_EXCEEDED' | 'REGISTRY_EVIDENCE_INVALID') {
    super(code)
  }
}

export function uniqueCitations(values: Citation[], limit: number): Citation[] {
  const found = new Map<string, Citation>()
  for (const value of values) {
    const previous = found.get(value.id)
    if (previous && contextHash(previous) !== contextHash(value))
      throw new RegistryError('REGISTRY_EVIDENCE_INVALID')
    found.set(value.id, value)
  }
  if (found.size > limit) throw new RegistryError('REGISTRY_LIMIT_EXCEEDED')
  return [...found.values()]
}

export type CampaignDates = {
  reviewedAt: string
  reviewExpiresAt: string | null
  effectiveFrom?: string | null
  effectiveUntil?: string | null
}
const DAY = 86_400_000
function endInstant(value: string): number {
  return Date.parse(value) + (/^\d{4}-\d{2}-\d{2}$/.test(value) ? DAY : 0)
}
export function campaignCurrent(record: CampaignDates, now: number): boolean {
  const review = Date.parse(record.reviewedAt),
    expiry = Date.parse(record.reviewExpiresAt ?? '')
  return (
    Number.isFinite(review) &&
    Number.isFinite(expiry) &&
    review <= now &&
    now < Math.min(expiry, review + 30 * DAY) &&
    (!record.effectiveFrom || Date.parse(record.effectiveFrom) <= now) &&
    (!record.effectiveUntil || now < endInstant(record.effectiveUntil))
  )
}
export function nextTransition(records: CampaignDates[], now: number): string | null {
  const times = records
    .flatMap((r) => [
      Date.parse(r.reviewedAt),
      Date.parse(r.reviewedAt) + 30 * DAY,
      Date.parse(r.reviewExpiresAt ?? ''),
      Date.parse(r.effectiveFrom ?? ''),
      r.effectiveUntil ? endInstant(r.effectiveUntil) : NaN,
    ])
    .filter((t) => Number.isFinite(t) && t > now)
  return times.length ? new Date(Math.min(...times)).toISOString() : null
}
