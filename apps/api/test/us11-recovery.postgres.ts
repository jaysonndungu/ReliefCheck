import { after, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { recoveryResultSchema, recoveryStateSchema, recoveryJobSchema, recoveryReleasesSchema } from '@reliefcheck/contracts'
import { createPgRecovery } from '../src/db/recovery.js'
import { createPublishedCorpus } from '../src/db/publishedCorpus.js'
import { createPgReadinessProbe } from '../src/routes/health.js'
import { startServer } from './helpers.js'

const address = new URL(process.env.US11_TEST_DATABASE_URL ?? 'http://invalid')
if (address.hostname !== '127.0.0.1' || address.pathname !== '/reliefcheck_us11_test') {
  throw new Error('Use npm run recovery:test; tests require the disposable local database.')
}
const owner = new pg.Pool({ connectionString: address.href })
const restricted = new URL(address); restricted.username = 'reliefcheck_app'; restricted.password = 'us11-app-local-only'
const appPool = new pg.Pool({ connectionString: restricted.href })
const repo = createPgRecovery(appPool)
const admin = randomUUID()
const developer = randomUUID()
let original = ''
after(async () => { await appPool.end(); await owner.end() })

const action = async (name: Parameters<typeof repo.execute>[0], data: Record<string, unknown> = {}) =>
  repo.execute(name, admin, data)
const mutate = async (name: Parameters<typeof repo.execute>[0], data: Record<string, unknown> = {}) =>
  recoveryResultSchema.parse(await action(name, { requestId: randomUUID(), ...data }))
const command = async (name: string, data: Record<string, unknown>) =>
  (await owner.query('SELECT relief.recovery_command($1,$2,$3) AS result', [name, admin, JSON.stringify(data)])).rows[0].result
const state = async () => recoveryStateSchema.parse(await action('state'))

beforeEach(async () => {
  // This destructive fixture reset is confined by the disposable URL guard above.
  await owner.query('TRUNCATE relief.staff_roles, relief.sources, relief.embedding_profiles CASCADE')
  await owner.query('INSERT INTO relief.kb_state DEFAULT VALUES')
  await owner.query("INSERT INTO relief.staff_roles(user_id,role) VALUES($1,'admin'),($2,'developer')", [admin, developer])
  const { rows: [profile] } = await owner.query(`INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version)
    VALUES('gemini','gemini-embedding-001',768,'title-heading-language-body-v1') RETURNING id`)
  const { rows: [release] } = await owner.query(`INSERT INTO relief.releases(embedding_profile_id,manifest_hash,created_by)
    VALUES($1,repeat('a',64),$2) RETURNING id`, [profile.id, admin])
  original = release.id
  const { rows: disasters } = await owner.query('SELECT id FROM relief.disasters ORDER BY id')
  for (const disaster of disasters) {
    const { rows: [source] } = await owner.query("INSERT INTO relief.sources(manifest_id,method) VALUES($1,'file') RETURNING id", [randomUUID()])
    const { rows: [version] } = await owner.query(`INSERT INTO relief.source_versions(source_id,content_hash,extraction_version,
      cleaned_text,title,retrieved_at,review_state,reviewed_by,reviewed_at)
      VALUES($1,repeat('a',64),'test-v1','Synthetic reviewed evidence','Synthetic recovery fixture',now(),'approved',$2,'2026-11-01') RETURNING id`, [source.id, admin])
    await owner.query('INSERT INTO relief.source_disasters VALUES($1,$2)', [version.id, disaster.id])
    await owner.query('INSERT INTO relief.release_sources VALUES($1,$2)', [original, version.id])
    await owner.query(`WITH inserted AS (
      INSERT INTO relief.chunks(source_version_id,chunker_version,ordinal,text,text_hash,locator,embedding_input_hash)
      SELECT $1,'test-v1',n,'Synthetic evidence passage '||n,repeat(md5(n::text),2),'Passage '||n,repeat(md5(n::text),2)
      FROM generate_series(0,59) n RETURNING id,source_version_id
    ) INSERT INTO relief.release_chunks SELECT $2,id,source_version_id,$3 FROM inserted`, [version.id, original, disaster.id])
  }
  const vector = JSON.stringify([1, ...Array<number>(767).fill(0)])
  await owner.query('INSERT INTO relief.chunk_embeddings SELECT id,$1,$2::extensions.vector,now() FROM relief.chunks', [profile.id, vector])
  await owner.query("UPDATE relief.releases SET status='ready' WHERE id=$1", [original])
  await owner.query('SELECT relief.publish_corpus($1,0,$2)', [original, admin])
})

async function reload() {
  const result = await mutate('reload', { releaseId: original, expectedEpoch: (await state()).epoch })
  assert.equal(result.job?.status, 'building')
  return result.job!
}
async function finish(jobId: string) {
  let result = await mutate('advance', { jobId })
  while (result.job?.status === 'building') result = await mutate('advance', { jobId })
  assert.equal(result.job?.status, 'ready')
  return result.job!
}

describe('US11 actual PostgreSQL recovery and privileges', () => {
  it('clears, resumes through a new repository, publishes explicitly, and rolls back', async () => {
    const before = (await owner.query('SELECT count(*) FROM relief.chunks')).rows[0].count
    const reviewedAt = (await owner.query('SELECT reviewed_at FROM relief.source_versions LIMIT 1')).rows[0].reviewed_at
    const cleared = await mutate('clear', { expectedEpoch: 1, confirmation: 'CLEAR' })
    assert.equal(cleared.activeReleaseId, null)
    assert.equal(await createPgReadinessProbe(appPool).check(), 'corpus_unavailable')
    assert.equal(await createPublishedCorpus(appPool).retrieval.activeCorpus(), null)
    assert.equal((await owner.query('SELECT count(*) FROM relief.chunks')).rows[0].count, before)
    const job = await reload()
    const first = await mutate('advance', { jobId: job.id })
    assert.equal(first.job?.completed, 100)
    const restarted = createPgRecovery(appPool)
    assert.equal(recoveryJobSchema.parse(await restarted.execute('job', admin, { jobId: job.id })).completed, 100)
    await assert.rejects(mutate('publish', { releaseId: job.targetReleaseId, expectedEpoch: 2, confirmation: 'PUBLISH' }), /RELEASE_INCOMPLETE/)
    await finish(job.id)
    const alreadyReady = await mutate('advance', { jobId: job.id })
    assert.equal(alreadyReady.job?.status, 'ready')
    assert.equal(alreadyReady.epoch, 2)
    assert.equal(alreadyReady.activeReleaseId, null)
    assert.equal((await state()).activeReleaseId, null)
    await mutate('publish', { releaseId: job.targetReleaseId, expectedEpoch: 2, confirmation: 'PUBLISH' })
    assert.equal(await createPgReadinessProbe(appPool).check(), 'ok')
    await mutate('rollback', { releaseId: original, expectedEpoch: 3, confirmation: 'ROLLBACK' })
    assert.equal((await state()).activeReleaseId, original)
    assert.deepEqual((await owner.query('SELECT reviewed_at FROM relief.source_versions LIMIT 1')).rows[0].reviewed_at, reviewedAt)
  })

  it('deduplicates mutations including advances and rejects payload/actor reuse', async () => {
    const request = { requestId: randomUUID(), expectedEpoch: 1, confirmation: 'CLEAR' }
    assert.deepEqual(await action('clear', request), await action('clear', request))
    await assert.rejects(action('clear', { ...request, expectedEpoch: 2 }), /REQUEST_CONFLICT/)
    const job = await reload()
    const advance = { requestId: randomUUID(), jobId: job.id }
    assert.deepEqual(await action('advance', advance), await action('advance', advance))
    assert.equal(recoveryJobSchema.parse(await action('job', { jobId: job.id })).completed, 100)
    await assert.rejects(repo.execute('state', developer, {}), /FORBIDDEN/)
    await owner.query('UPDATE relief.staff_roles SET enabled=false WHERE user_id=$1', [admin])
    await assert.rejects(action('clear', request), /FORBIDDEN/)
  })

  it('allows only one staging build and preserves the active corpus on cancellation', async () => {
    const job = await reload()
    await assert.rejects(reload(), /RECOVERY_BUSY/)
    await mutate('cancel', { jobId: job.id })
    assert.equal((await state()).activeReleaseId, original)
    assert.equal(recoveryJobSchema.parse(await action('job', { jobId: job.id })).status, 'cancelled')
    await reload()
  })

  it('fences expired lease holders and competing advance requests', async () => {
    const job = await reload()
    const old = await command('claim', { jobId: job.id, requestId: randomUUID() })
    await assert.rejects(mutate('advance', { jobId: job.id }), /JOB_BUSY/)
    await owner.query("UPDATE relief.recovery_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", [job.id])
    const fresh = await command('claim', { jobId: job.id, requestId: randomUUID() })
    await assert.rejects(command('advance', { jobId: job.id, requestId: randomUUID(), leaseToken: old.leaseToken }), /LEASE_EXPIRED/)
    await command('advance', { jobId: job.id, requestId: randomUUID(), leaseToken: fresh.leaseToken })
    assert.equal(recoveryJobSchema.parse(await action('job', { jobId: job.id })).completed, 100)
  })

  it('detects concurrent clear and allows another build after failed reload', async () => {
    const job = await reload()
    await mutate('clear', { expectedEpoch: 1, confirmation: 'CLEAR' })
    const failed = await mutate('advance', { jobId: job.id })
    assert.equal(failed.job?.status, 'failed')
    assert.equal(failed.job?.errorCode, 'KB_CHANGED')
    assert.equal((await state()).activeReleaseId, null)
    await reload()
  })

  it('fails closed on missing retained embeddings without changing the active release', async () => {
    const job = await reload()
    // Simulate operator/storage damage; ordinary app writes cannot bypass this trigger.
    await owner.query('ALTER TABLE relief.chunk_embeddings DISABLE TRIGGER freeze_embeddings')
    try { await owner.query('DELETE FROM relief.chunk_embeddings WHERE chunk_id=(SELECT chunk_id FROM relief.chunk_embeddings LIMIT 1)') }
    finally { await owner.query('ALTER TABLE relief.chunk_embeddings ENABLE TRIGGER freeze_embeddings') }
    const failed = await mutate('advance', { jobId: job.id })
    assert.equal(failed.job?.status, 'failed')
    assert.equal(failed.job?.errorCode, 'RELEASE_INCOMPLETE')
    assert.equal((await state()).activeReleaseId, original)
    await assert.rejects(mutate('rollback', { releaseId: original, expectedEpoch: 1, confirmation: 'ROLLBACK' }), /RELEASE_INCOMPLETE/)
  })

  it('allows only one concurrent epoch mutation to win', async () => {
    const results = await Promise.allSettled([
      mutate('clear', { expectedEpoch: 1, confirmation: 'CLEAR' }),
      mutate('clear', { expectedEpoch: 1, confirmation: 'CLEAR' }),
    ])
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    const rejected = results.find(result => result.status === 'rejected')
    assert.ok(rejected?.status === 'rejected' && /KB_CHANGED/.test(String(rejected.reason)))
    assert.equal((await state()).epoch, 2)
    assert.equal((await state()).history.length, 1)
  })

  it('rejects a stale publish after the legacy CLI publisher changes the epoch', async () => {
    const first = await reload(); const ready = await finish(first.id)
    const { rows: [legacy] } = await owner.query(`INSERT INTO relief.releases(parent_release_id,embedding_profile_id,manifest_hash,created_by)
      SELECT $1,embedding_profile_id,manifest_hash,$2 FROM relief.releases WHERE id=$1 RETURNING id`, [original, admin])
    await owner.query('INSERT INTO relief.release_sources SELECT $1,source_version_id FROM relief.release_sources WHERE release_id=$2', [legacy.id, original])
    await owner.query('INSERT INTO relief.release_chunks SELECT $1,chunk_id,source_version_id,disaster_id FROM relief.release_chunks WHERE release_id=$2', [legacy.id, original])
    await owner.query("UPDATE relief.releases SET status='ready' WHERE id=$1", [legacy.id])
    await owner.query('SELECT relief.publish_corpus($1,1,$2)', [legacy.id, admin])
    await assert.rejects(mutate('publish', { releaseId: ready.targetReleaseId, expectedEpoch: 1, confirmation: 'PUBLISH' }), /KB_CHANGED/)
    await assert.rejects(mutate('publish', { releaseId: ready.targetReleaseId, expectedEpoch: 2, confirmation: 'PUBLISH' }), /KB_CHANGED/)
    assert.equal((await state()).activeReleaseId, legacy.id)
    await mutate('cancel', { jobId: ready.id })
  })

  it('denies raw writes, freezes retained evidence, and paginates without repeating releases', async () => {
    await assert.rejects(appPool.query('UPDATE relief.kb_state SET epoch=99'), /permission denied/)
    await assert.rejects(appPool.query('SELECT * FROM relief.recovery_operations'), /permission denied/)
    await assert.rejects(owner.query("UPDATE relief.source_versions SET title='Changed'"), /RETAINED_EVIDENCE_IMMUTABLE/)
    await assert.rejects(owner.query('DELETE FROM relief.release_chunks WHERE release_id=$1', [original]), /RETAINED_EVIDENCE_IMMUTABLE/)
    await owner.query(`INSERT INTO relief.releases(embedding_profile_id,manifest_hash,created_by)
      SELECT embedding_profile_id,manifest_hash,created_by FROM relief.releases CROSS JOIN generate_series(1,22) WHERE id=$1`, [original])
    const first = recoveryReleasesSchema.parse(await action('releases'))
    const second = recoveryReleasesSchema.parse(await action('releases', { cursor: first.nextCursor }))
    assert.equal(first.releases.length, 20)
    assert.equal(second.releases.length, 3)
    assert.equal(new Set([...first.releases, ...second.releases].map(value => value.id)).size, 23)
  })

  it('invalidates public snapshots and source pages when clearing', async () => {
    const corpus = createPublishedCorpus(appPool)
    const snapshot = await corpus.retrieval.currentSnapshot()
    const server = await startServer({ chat: { retrieval: corpus.retrieval, embedder: null, generator: null }, sourceEvidence: corpus.sourceEvidence })
    try {
      assert.ok(snapshot)
      await mutate('clear', { expectedEpoch: 1, confirmation: 'CLEAR' })
      assert.equal(await corpus.retrieval.currentSnapshot(), null)
      const response = await fetch(`${server.url}/api/v1/corpus/snapshot`)
      assert.equal(response.status, 503)
      const { rows: [source] } = await owner.query('SELECT id FROM relief.source_versions LIMIT 1')
      assert.notEqual((await fetch(`${server.url}/api/v1/sources/${source.id}`)).status, 200)
    } finally { await server.close() }
  })
})
