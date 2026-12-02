import type { RegistryDraft } from '@reliefcheck/contracts'
import { normalizeTarget } from './reviewAppeal.js'

const sharedHosts = [
  'gofundme.com',
  'justgiving.com',
  'paypal.com',
  'bit.ly',
  'tinyurl.com',
  'github.io',
  'wordpress.com',
  'wixsite.com',
]
/** Shared material-field and target policy for browser reviews and operator imports. */
type ReviewShape<T> = T extends unknown
  ? Omit<T, 'evidence'> & { evidence: readonly { fieldKey: string }[] }
  : never
export function validateRegistryDraft(
  record: ReviewShape<RegistryDraft>,
  reviewedAt = new Date(),
) {
  const target = normalizeTarget(record.matchValue)
  if (!target) throw new Error('REGISTRY_TARGET_INVALID')
  if (
    record.matchScope === 'host' &&
    (!record.hostScopeReviewed ||
      sharedHosts.some(
        (h) => target.host === h || target.host.endsWith(`.${h}`),
      ))
  )
    throw new Error('REGISTRY_TARGET_INVALID')
  const required =
    record.kind === 'campaign'
      ? ['identity', 'channel', 'match']
      : ['warning', 'match']
  if (record.kind === 'campaign') {
    const destination = normalizeTarget(record.officialChannelUrl)
    if (
      !destination ||
      destination.host !== target.host ||
      (record.matchScope === 'exact_url' &&
        destination.canonicalUrl !== target.canonicalUrl) ||
      Date.parse(record.reviewExpiresAt) <= reviewedAt.getTime() ||
      (record.effectiveFrom &&
        record.effectiveUntil &&
        record.effectiveFrom > record.effectiveUntil)
    )
      throw new Error('REGISTRY_TARGET_INVALID')
    if (record.needs.length) required.push('needs')
    if (record.limitations.length) required.push('limitations')
    if (record.effectiveFrom || record.effectiveUntil) required.push('dates')
  } else if (record.publicationDate || record.retracted) required.push('dates')
  if (required.some((key) => !record.evidence.some((e) => e.fieldKey === key)))
    throw new Error('REGISTRY_EVIDENCE_INVALID')
  return target.host
}
