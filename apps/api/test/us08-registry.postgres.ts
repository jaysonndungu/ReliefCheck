import { beforeEach, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { importRegistry } from '../src/services/registry/importRegistry.js'
import { createPublishedCorpus } from '../src/db/publishedCorpus.js'
import { createPgRecovery } from '../src/db/recovery.js'
import { reviewAppeal } from '../src/services/registry/reviewAppeal.js'
import { compareChannels } from '../src/services/registry/compareChannels.js'

const address = new URL(process.env.US11_TEST_DATABASE_URL ?? 'http://invalid')
if (address.hostname !== '127.0.0.1' || address.pathname !== '/reliefcheck_us11_test')
  throw new Error('Use the disposable local runner')
const owner = new pg.Pool({ connectionString: address.href })
const restricted = new URL(address)
restricted.username = 'reliefcheck_app'
restricted.password = 'us11-app-local-only'
const app = new pg.Pool({ connectionString: restricted.href }),
  corpus = createPublishedCorpus(app),
  recovery = createPgRecovery(app)
after(async () => {
  await app.end()
  await owner.end()
})
let admin: string, release: string, disaster: string, source: string, campaigns: string[], warning: string
const excerpt =
  'Synthetic reviewed evidence documents the campaign identity, channel, match and dated warning.'
async function transaction(work: (client: pg.PoolClient) => Promise<void>) {
  const c = await owner.connect()
  try {
    await c.query('BEGIN')
    await work(c)
    await c.query('COMMIT')
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}
beforeEach(async () => {
  await owner.query('TRUNCATE relief.staff_roles,relief.sources,relief.embedding_profiles CASCADE')
  await owner.query('INSERT INTO relief.kb_state DEFAULT VALUES')
  admin = randomUUID()
  await owner.query("INSERT INTO relief.staff_roles(user_id,role) VALUES($1,'admin')", [admin])
  const profile = (
    await owner.query(
      "INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version) VALUES('gemini','gemini-embedding-001',768,'test') RETURNING id",
    )
  ).rows[0].id
  release = (
    await owner.query(
      "INSERT INTO relief.releases(embedding_profile_id,manifest_hash,created_by) VALUES($1,repeat('a',64),$2) RETURNING id",
      [profile, admin],
    )
  ).rows[0].id
  const disasters = (await owner.query('SELECT id FROM relief.disasters ORDER BY id')).rows
  disaster = disasters[0].id
  for (const d of disasters) {
    const s = (
      await owner.query("INSERT INTO relief.sources(manifest_id,method) VALUES($1,'file') RETURNING id", [
        randomUUID(),
      ])
    ).rows[0].id
    const v = (
      await owner.query(
        `INSERT INTO relief.source_versions(source_id,content_hash,extraction_version,cleaned_text,title,retrieved_at,review_state,reviewed_by,reviewed_at)
      VALUES($1,repeat('b',64),'test',$2,'Synthetic source',now(),'approved',$3,now()-interval '1 hour') RETURNING id`,
        [s, excerpt, admin],
      )
    ).rows[0].id
    if (d.id === disaster) source = v
    await owner.query('INSERT INTO relief.source_disasters VALUES($1,$2)', [v, d.id])
    await owner.query('INSERT INTO relief.release_sources VALUES($1,$2)', [release, v])
    const chunk = (
      await owner.query(
        `INSERT INTO relief.chunks(source_version_id,chunker_version,ordinal,text,text_hash,locator,embedding_input_hash)
      VALUES($1,'test',0,$2,repeat('b',64),'Evidence',repeat('c',64)) RETURNING id`,
        [v, excerpt],
      )
    ).rows[0].id
    await owner.query('INSERT INTO relief.release_chunks VALUES($1,$2,$3,$4)', [release, chunk, v, d.id])
    await owner.query(
      'INSERT INTO relief.chunk_embeddings(chunk_id,profile_id,embedding) VALUES($1,$2,$3::extensions.vector)',
      [chunk, profile, JSON.stringify([1, ...Array(767).fill(0)])],
    )
  }
  campaigns = [randomUUID(), randomUUID()]
  warning = randomUUID()
  const reviewedAt = new Date(Date.now() - 3_600_000).toISOString(),
    reviewExpiresAt = new Date(Date.now() + 86_400_000).toISOString()
  const common = {
    disasterId: disaster,
    reviewedBy: admin,
    reviewedAt,
    matchScope: 'exact_url',
    matchValue: 'https://synthetic.test/relief',
    hostScopeReviewed: false,
  }
  const evidence = (keys: string[]) =>
    keys.map((fieldKey) => ({ sourceVersionId: source, fieldKey, locator: 'Evidence', excerpt }))
  await transaction(async (c) => {
    await importRegistry(c, {
      actor: admin,
      records: [
        ...campaigns.map((id, i) => ({
          ...common,
          id,
          logicalId: id,
          kind: 'campaign',
          organizationId: randomUUID(),
          organizationName: `Synthetic organization ${i}`,
          campaignName: 'Synthetic campaign',
          officialChannelUrl: common.matchValue,
          primaryEvidenceConfirmed: true,
          reviewExpiresAt,
          effectiveFrom: null,
          effectiveUntil: null,
          limitations: [],
          needs: [],
          evidence: evidence(['identity', 'channel', 'match']),
        })),
        {
          ...common,
          id: warning,
          logicalId: warning,
          kind: 'warning',
          title: 'Synthetic dated warning',
          publicationDate: '2024-11-01',
          retracted: false,
          supersedes: null,
          evidence: evidence(['warning', 'match', 'dates']),
        },
      ],
    })
  })
  for (const id of campaigns)
    await owner.query('INSERT INTO relief.release_campaigns VALUES($1,$2)', [release, id])
  await owner.query('INSERT INTO relief.release_warnings VALUES($1,$2)', [release, warning])
  await owner.query("UPDATE relief.releases SET status='ready' WHERE id=$1", [release])
  await owner.query('SELECT relief.publish_corpus($1,0,$2)', [release, admin])
})

test('US08 restricted production adapter yields warning priority, genuine per-source metadata, and consistent snapshots', async () => {
  const appeal = await reviewAppeal(corpus.appealRegistry, {
    requestId: randomUUID(),
    disasterId: disaster,
    input: 'https://synthetic.test/relief',
  })
  assert.equal(appeal.kind, 'reviewed')
  if (appeal.kind !== 'reviewed') return
  assert.equal(appeal.response.result.status, 'published_warning_found')
  assert.equal(appeal.response.result.conflict, true)
  assert.equal(
    appeal.response.targets[0]?.matches.find((m) => m.kind === 'warning')?.publicationDate,
    '2024-11-01',
  )
  const result = await compareChannels(corpus.comparison, {
    disasterId: disaster,
    campaignVersionIds: campaigns,
    includeHistorical: false,
  })
  assert.equal(result.kind, 'ok')
  if (result.kind !== 'ok') return
  assert.equal(result.response.snapshot.releaseId, release)
  assert.ok(
    result.response.citations.every((c) => c.sourceVersionId === source && c.title === 'Synthetic source'),
  )
  assert.equal(
    (await corpus.comparison.listChannels({ disasterId: randomUUID(), includeHistorical: false })).channels
      .length,
    0,
  )
  await assert.rejects(app.query('SELECT * FROM relief.warning_versions'), /permission denied/)
  await assert.rejects(
    app.query("UPDATE relief.campaign_versions SET campaign_name='bad'"),
    /permission denied/,
  )
})
test('US08 reload/publish/rollback preserves registry membership, evidence dates and atomic clear semantics', async () => {
  const mutate = async (action: Parameters<typeof recovery.execute>[0], data: Record<string, unknown>) =>
    recovery.execute(action, admin, { requestId: randomUUID(), ...data }) as Promise<any>
  const reload = await mutate('reload', { releaseId: release, expectedEpoch: 1 })
  assert.equal(
    (
      await owner.query('SELECT count(*) FROM relief.release_campaigns WHERE release_id=$1', [
        reload.job.targetReleaseId,
      ])
    ).rows[0].count,
    '2',
  )
  await mutate('advance', { jobId: reload.job.id })
  await mutate('publish', {
    releaseId: reload.job.targetReleaseId,
    expectedEpoch: 1,
    confirmation: 'PUBLISH',
  })
  assert.equal((await corpus.appealRegistry.lookup(disaster)).records.length, 3)
  await mutate('clear', { expectedEpoch: 2, confirmation: 'CLEAR' })
  assert.equal((await corpus.appealRegistry.lookup(disaster)).snapshot, null)
  await mutate('rollback', { releaseId: release, expectedEpoch: 3, confirmation: 'ROLLBACK' })
  assert.equal(
    (await corpus.appealRegistry.lookup(disaster)).records.find((r) => r.kind === 'warning')?.publicationDate,
    '2024-11-01',
  )
})
test('US08 freezes retained records, evidence and membership, including referenced names', async () => {
  for (const [sql, values] of [
    ["UPDATE relief.campaign_versions SET campaign_name='changed' WHERE id=$1", [campaigns[0]]],
    ['UPDATE relief.warning_versions SET retracted=true WHERE id=$1', [warning]],
    ['DELETE FROM relief.record_evidence WHERE campaign_version_id=$1', [campaigns[0]]],
    ['DELETE FROM relief.release_campaigns WHERE release_id=$1', [release]],
    [
      "UPDATE relief.organizations SET display_name='Changed' WHERE id=(SELECT organization_id FROM relief.campaign_versions WHERE id=$1)",
      [campaigns[0]],
    ],
  ] as const)
    await assert.rejects(owner.query(sql, [...values]), /RETAINED_EVIDENCE_IMMUTABLE/)
})

test('US08 pre-LIMIT retrieval eligibility excludes unselected sources in every search path', async () => {
  const profile = (
    await owner.query('SELECT embedding_profile_id FROM relief.releases WHERE id=$1', [release])
  ).rows[0].embedding_profile_id
  assert.deepEqual(
    await corpus.retrieval.semanticSearch({
      releaseId: release,
      disasterId: disaster,
      profileId: profile,
      vector: [1, ...Array(767).fill(0)],
      limit: 20,
      sourceVersionIds: [],
    }),
    [],
  )
  assert.deepEqual(
    await corpus.retrieval.lexicalSearch({
      releaseId: release,
      disasterId: disaster,
      question: 'Synthetic reviewed',
      limit: 20,
      sourceVersionIds: [],
    }),
    [],
  )
  assert.deepEqual(
    await corpus.retrieval.overviewPassages({
      releaseId: release,
      disasterId: disaster,
      limit: 20,
      sourceVersionIds: [],
    }),
    [],
  )
})

test('US08 database publication rejects wrong-disaster registry evidence and preserves the active release', async () => {
  const bad = randomUUID(),
    version = randomUUID()
  await owner.query(
    `INSERT INTO relief.releases(id,parent_release_id,embedding_profile_id,manifest_hash,created_by)
    SELECT $1,id,embedding_profile_id,repeat('d',64),created_by FROM relief.releases WHERE id=$2`,
    [bad, release],
  )
  await owner.query(
    'INSERT INTO relief.release_sources SELECT $1,source_version_id FROM relief.release_sources WHERE release_id=$2',
    [bad, release],
  )
  await owner.query(
    'INSERT INTO relief.release_chunks SELECT $1,chunk_id,source_version_id,disaster_id FROM relief.release_chunks WHERE release_id=$2',
    [bad, release],
  )
  await owner.query(
    `INSERT INTO relief.campaign_versions(id,campaign_id,disaster_id,organization_id,campaign_name,
    reviewed_at,review_expires_at,state,reviewed_by)
    SELECT $1,$1,disaster_id,organization_id,campaign_name,reviewed_at,review_expires_at,state,reviewed_by
    FROM relief.campaign_versions WHERE id=$2`,
    [version, campaigns[0]],
  )
  const wrong = (
    await owner.query('SELECT source_version_id FROM relief.source_disasters WHERE disaster_id<>$1 LIMIT 1', [
      disaster,
    ])
  ).rows[0].source_version_id
  for (const key of ['identity', 'channel'])
    await owner.query(
      `INSERT INTO relief.record_evidence(campaign_version_id,source_version_id,field_key,locator,excerpt)
    VALUES($1,$2,$3,'Evidence',$4)`,
      [version, wrong, key, excerpt],
    )
  await owner.query('INSERT INTO relief.release_campaigns VALUES($1,$2)', [bad, version])
  await owner.query("UPDATE relief.releases SET status='ready' WHERE id=$1", [bad])
  await assert.rejects(
    owner.query('SELECT relief.publish_corpus($1,1,$2)', [bad, admin]),
    /REGISTRY_EVIDENCE_INVALID/,
  )
  assert.equal((await corpus.retrieval.currentSnapshot())?.releaseId, release)
})
