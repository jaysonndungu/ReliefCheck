import { z } from 'zod'
import type pg from 'pg'
import { normalizeTarget } from './reviewAppeal.js'

const text = (max: number) => z.string().trim().min(1).max(max)
const evidence = z.strictObject({
  sourceVersionId: z.uuid(),
  fieldKey: text(100),
  locator: text(500),
  excerpt: text(12_000),
})
const common = {
  id: z.uuid(),
  logicalId: z.uuid(),
  disasterId: z.uuid(),
  reviewedBy: z.uuid(),
  reviewedAt: z.iso.datetime({ offset: true }),
  matchScope: z.enum(['host', 'exact_url']),
  matchValue: text(4_000),
  hostScopeReviewed: z.boolean(),
  evidence: z.array(evidence).min(1).max(6),
}
export const registryImportSchema = z.strictObject({
  actor: z.uuid(),
  records: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          ...common,
          kind: z.literal('campaign'),
          organizationId: z.uuid(),
          organizationName: text(300),
          campaignName: text(500),
          officialChannelUrl: z.url(),
          primaryEvidenceConfirmed: z.literal(true),
          reviewExpiresAt: z.iso.datetime({ offset: true }),
          effectiveFrom: z.iso.date().nullable(),
          effectiveUntil: z.iso.date().nullable(),
          limitations: z.array(text(1_000)).max(20),
          needs: z.array(z.strictObject({ id: z.uuid(), slug: text(100), label: text(200) })).max(20),
        }),
        z.strictObject({
          ...common,
          kind: z.literal('warning'),
          title: text(500),
          publicationDate: z.iso.date().nullable(),
          retracted: z.boolean(),
          supersedes: z.uuid().nullable(),
        }),
      ]),
    )
    .min(1)
    .max(100),
})
const SHARED_HOSTS = [
  'gofundme.com',
  'justgiving.com',
  'paypal.com',
  'bit.ly',
  'tinyurl.com',
  'github.io',
  'wordpress.com',
  'wixsite.com',
]

/** Private operator boundary. Caller owns the transaction; no HTTP route exposes this. */
export async function importRegistry(client: Pick<pg.PoolClient, 'query'>, raw: unknown, now = new Date()) {
  const bundle = registryImportSchema.parse(raw)
  const admin = await client.query(
    "SELECT 1 FROM relief.staff_roles WHERE user_id=$1 AND role='admin' AND enabled",
    [bundle.actor],
  )
  if (!admin.rowCount) throw new Error('An enabled administrator is required')
  if (new Set(bundle.records.map((r) => r.id)).size !== bundle.records.length)
    throw new Error('Duplicate record version')
  for (const record of bundle.records) {
    const target = normalizeTarget(record.matchValue)
    if (!target || Date.parse(record.reviewedAt) > now.getTime())
      throw new Error('Invalid reviewed target or review time')
    if (
      record.matchScope === 'host' &&
      (!record.hostScopeReviewed ||
        SHARED_HOSTS.some((h) => target.host === h || target.host.endsWith(`.${h}`)))
    ) {
      throw new Error('Shared platforms require exact URL review')
    }
    const required = record.kind === 'campaign' ? ['identity', 'channel', 'match'] : ['warning', 'match']
    if (record.kind === 'campaign' && record.needs.length) required.push('needs')
    if (record.kind === 'campaign' && record.limitations.length) required.push('limitations')
    if (record.kind === 'campaign' && (record.effectiveFrom || record.effectiveUntil)) required.push('dates')
    if (record.kind === 'warning' && (record.publicationDate || record.retracted)) required.push('dates')
    if (required.some((key) => !record.evidence.some((e) => e.fieldKey === key)))
      throw new Error('Missing material-field evidence')
    const reviewer = await client.query('SELECT 1 FROM relief.staff_roles WHERE user_id=$1 AND enabled', [
      record.reviewedBy,
    ])
    if (!reviewer.rowCount) throw new Error('Reviewer must be enabled staff')
    for (const e of record.evidence) {
      const source = await client.query(
        `SELECT 1 FROM relief.source_versions v JOIN relief.source_disasters d ON d.source_version_id=v.id
        WHERE v.id=$1 AND d.disaster_id=$2 AND v.review_state='approved' AND strpos(v.cleaned_text,$3)>0`,
        [e.sourceVersionId, record.disasterId, e.excerpt],
      )
      if (!source.rowCount) throw new Error('Evidence must be an exact approved same-disaster source excerpt')
    }
    if (record.kind === 'campaign') {
      const destination = normalizeTarget(record.officialChannelUrl)
      if (
        !destination ||
        destination.host !== target.host ||
        (record.matchScope === 'exact_url' && destination.canonicalUrl !== target.canonicalUrl) ||
        Date.parse(record.reviewExpiresAt) <= Date.parse(record.reviewedAt)
      )
        throw new Error('Invalid reviewed destination or expiry')
      await client.query(
        `INSERT INTO relief.organizations(id,slug,display_name) VALUES($1::uuid,$1::uuid::text,$2)
        ON CONFLICT(id) DO NOTHING`,
        [record.organizationId, record.organizationName],
      )
      const org = await client.query('SELECT 1 FROM relief.organizations WHERE id=$1 AND display_name=$2', [
        record.organizationId,
        record.organizationName,
      ])
      if (!org.rowCount) throw new Error('Organization identity differs from reviewed input')
      await client.query(
        `INSERT INTO relief.campaign_versions(id,campaign_id,disaster_id,organization_id,campaign_name,
        official_channel_url,limitations,effective_from,effective_until,reviewed_at,review_expires_at,state,reviewed_by,
        match_scope,match_value,normalized_hostname) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'approved',$12,$13,$14,$15)`,
        [
          record.id,
          record.logicalId,
          record.disasterId,
          record.organizationId,
          record.campaignName,
          destination.canonicalUrl,
          record.limitations,
          record.effectiveFrom,
          record.effectiveUntil,
          record.reviewedAt,
          record.reviewExpiresAt,
          record.reviewedBy,
          record.matchScope,
          record.matchScope === 'host' ? target.host : target.canonicalUrl,
          target.host,
        ],
      )
      for (const need of record.needs) {
        await client.query(
          'INSERT INTO relief.needs(id,slug,label) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',
          [need.id, need.slug, need.label],
        )
        const known = await client.query('SELECT 1 FROM relief.needs WHERE id=$1 AND slug=$2 AND label=$3', [
          need.id,
          need.slug,
          need.label,
        ])
        if (!known.rowCount) throw new Error('Need identity differs from reviewed input')
        await client.query('INSERT INTO relief.campaign_needs VALUES($1,$2)', [record.id, need.id])
      }
    } else {
      if (record.supersedes) {
        const previous = await client.query(
          'SELECT 1 FROM relief.warning_versions WHERE id=$1 AND warning_id=$2 AND disaster_id=$3',
          [record.supersedes, record.logicalId, record.disasterId],
        )
        if (!previous.rowCount)
          throw new Error('Supersession must reference the same logical warning and disaster')
      }
      await client.query(
        `INSERT INTO relief.warning_versions(id,warning_id,disaster_id,title,match_scope,match_value,
        normalized_hostname,publication_date,reviewed_by,reviewed_at,retracted,supersedes,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'approved')`,
        [
          record.id,
          record.logicalId,
          record.disasterId,
          record.title,
          record.matchScope,
          record.matchScope === 'host' ? target.host : target.canonicalUrl,
          target.host,
          record.publicationDate,
          record.reviewedBy,
          record.reviewedAt,
          record.retracted,
          record.supersedes,
        ],
      )
    }
    for (const e of record.evidence)
      await client.query(
        `INSERT INTO relief.record_evidence
      (campaign_version_id,warning_version_id,source_version_id,field_key,locator,excerpt) VALUES($1,$2,$3,$4,$5,$6)`,
        [
          record.kind === 'campaign' ? record.id : null,
          record.kind === 'warning' ? record.id : null,
          e.sourceVersionId,
          e.fieldKey,
          e.locator,
          e.excerpt,
        ],
      )
  }
  return bundle.records.map((r) => r.id)
}
