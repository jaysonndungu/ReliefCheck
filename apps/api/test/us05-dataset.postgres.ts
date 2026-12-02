import { beforeEach, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import {
  datasetCatalogSchema,
  datasetHistorySchema,
  datasetItemSchema,
  datasetJobSchema,
  type DatasetItem,
} from '@reliefcheck/contracts'
import {
  createPgDataset,
  DatasetService,
} from '../src/services/dataset/datasetService.js'
import type { SnapshotStorage } from '../src/services/dataset/storage.js'
import { createPgRecovery } from '../src/db/recovery.js'
import { publishReviewedBundle } from '../src/services/ingestion/publishCli.js'
import { preprocessDocument } from '../src/services/ingestion/preprocess.js'
import type { SourceRecord } from '../src/services/ingestion/manifest.js'

const address = new URL(process.env.US11_TEST_DATABASE_URL ?? 'http://invalid')
if (
  address.hostname !== '127.0.0.1' ||
  address.pathname !== '/reliefcheck_us11_test'
)
  throw new Error('Use disposable local runner')
const owner = new pg.Pool({ connectionString: address.href })
const restricted = new URL(address)
restricted.username = 'reliefcheck_app'
restricted.password = 'us11-app-local-only'
const app = new pg.Pool({ connectionString: restricted.href }),
  repository = createPgDataset(app)
const snapshots = new Map<string, Uint8Array>()
let storageFails = false,
  admin: string,
  developer: string,
  disabled: string,
  disasters: string[]
const storage: SnapshotStorage = {
  async available() {
    return true
  },
  async put(k, b) {
    if (storageFails) throw new Error('STORAGE_UNAVAILABLE')
    snapshots.set(k, b)
  },
  async get(k) {
    const b = snapshots.get(k)
    if (!b) throw new Error('STORAGE_UNAVAILABLE')
    return b
  },
}
const service = new DatasetService(repository, storage, async () => [
  1,
  ...Array(767).fill(0),
])
const call = (op: string, data: Record<string, unknown> = {}, actor = admin) =>
  repository.command(op, actor, { requestId: randomUUID(), ...data })
const parse = (v: unknown) => datasetItemSchema.parse(v)
beforeEach(async () => {
  await owner.query(
    'TRUNCATE relief.staff_roles,relief.sources,relief.embedding_profiles,relief.dataset_operations,relief.dataset_audit,relief.dataset_build_slot CASCADE',
  )
  await owner.query('INSERT INTO relief.kb_state DEFAULT VALUES')
  admin = randomUUID()
  developer = randomUUID()
  disabled = randomUUID()
  await owner.query(
    "INSERT INTO relief.staff_roles(user_id,role,enabled) VALUES($1,'admin',true),($2,'developer',true),($3,'admin',false)",
    [admin, developer, disabled],
  )
  disasters = (
    await owner.query('SELECT id FROM relief.disasters ORDER BY id')
  ).rows.map((r) => r.id)
  snapshots.clear()
  storageFails = false
})
after(async () => {
  await app.end()
  await owner.end()
})
async function source(disaster: string, title = 'Synthetic source') {
  let item = parse(
    await call('create', {
      kind: 'source',
      metadata: {
        title,
        publisher: 'Synthetic',
        language: 'en',
        publicationDate: '2026-11-01',
        disasterIds: [disaster],
        authority: 'primary',
        provenanceUrl: null,
      },
    }),
  )
  const bytes = Buffer.from(
    'Synthetic reviewed evidence documents relief services, the identity of the organization, and the official channel. This paragraph is classroom test evidence only.',
  )
  const job = await service.intake(
    admin,
    {
      requestId: randomUUID(),
      sourceId: item.id,
      expectedRevision: item.revision,
    },
    { bytes, filename: 'source.txt', mime: 'text/plain' },
  )
  const result = datasetJobSchema.parse(
    await service.advance(admin, job.id, randomUUID()),
  )
  assert.equal(result.status, 'awaiting_review', result.errorCode ?? '')
  item = parse(await call('get', { id: item.id }))
  item = parse(
    await service.call('review', admin, {
      id: item.id,
      requestId: randomUUID(),
      expectedRevision: item.revision,
      expectedHash: item.hash,
      decision: 'approve',
      acknowledgeWarnings: true,
    }),
  )
  return item
}
async function build(sources: DatasetItem[]) {
  return datasetJobSchema.parse(
    await call('build', {
      expectedEpoch: 0,
      sourceVersionIds: sources.map((s) => s.approvedVersionId),
      campaignVersionIds: [],
      warningVersionIds: [],
    }),
  )
}
test('restricted grants, enabled roles, UUID replay and stale revisions', async () => {
  assert.equal(await repository.available(), true)
  assert.equal(
    datasetCatalogSchema.parse(await call('catalog')).disasters.length,
    2,
  )
  await assert.rejects(
    app.query('SELECT * FROM relief.dataset_items'),
    /permission denied/,
  )
  await assert.rejects(
    call('create', { kind: 'url', metadata: {} }, disabled),
    /FORBIDDEN/,
  )
  const requestId = randomUUID(),
    data = {
      requestId,
      kind: 'url',
      metadata: {
        url: 'https://example.org/page',
        redirectHosts: ['example.org'],
      },
    }
  const item = parse(await repository.command('create', developer, data))
  assert.deepEqual(await repository.command('create', developer, data), item)
  await assert.rejects(
    repository.command('create', developer, { ...data, kind: 'source' }),
    /REQUEST_CONFLICT/,
  )
  await assert.rejects(
    call(
      'review',
      {
        id: item.id,
        expectedRevision: 1,
        expectedHash: item.hash,
        decision: 'approve',
      },
      developer,
    ),
    /FORBIDDEN/,
  )
  const approved = parse(
    await call('review', {
      id: item.id,
      expectedRevision: 1,
      expectedHash: item.hash,
      decision: 'approve',
    }),
  )
  assert.equal(approved.status, 'approved')
  await assert.rejects(
    call('edit', { id: item.id, expectedRevision: 1, metadata: item.metadata }),
    /REVISION_CHANGED/,
  )
})
test('cursor pages and revision history are bounded and filtered without exposing drafts publicly', async () => {
  for (let index = 0; index < 28; index++)
    await call('create', {
      kind: 'url',
      metadata: {
        url: `https://example.org/${index}`,
        redirectHosts: ['example.org'],
      },
    })
  const first = (await call('list', { kind: 'url' })) as {
    items: DatasetItem[]
    nextCursor: string
  }
  assert.equal(first.items.length, 25)
  assert.ok(first.nextCursor)
  const second = (await call('list', {
    kind: 'url',
    cursor: first.nextCursor,
  })) as { items: DatasetItem[]; nextCursor: null }
  assert.equal(second.items.length, 3)
  assert.equal(second.nextCursor, null)
  assert.equal(
    new Set([...first.items, ...second.items].map((i) => i.id)).size,
    28,
  )
  const item = first.items[0]!
  assert.equal(
    ((await call('history', { id: item.id })) as unknown[]).length,
    1,
  )
  assert.equal(
    (await owner.query('SELECT count(*) FROM relief.published_chunks')).rows[0]
      .count,
    '0',
  )
  const archived = parse(
    await call('review', {
      id: item.id,
      expectedRevision: item.revision,
      expectedHash: item.hash,
      decision: 'archive',
      reason: 'Superseded proposed URL',
    }),
  )
  const history = datasetHistorySchema.parse(
    await call('history', { id: archived.id }),
  )
  assert.equal(history[0].actorId, admin)
  assert.equal(history[0].reason, 'Superseded proposed URL')
})
test('CLI publisher reuses immutable versions and supports metadata-only corrections after 0008', async () => {
  const rows = (
    await owner.query('SELECT slug FROM relief.disasters ORDER BY slug')
  ).rows
  const entries = rows.map((d, index) => {
    const source: SourceRecord = {
      id: `cli-source-${index}`,
      title: `CLI source ${index}`,
      reference: { kind: 'file', path: `cli-${index}.txt` },
      publisher: 'Synthetic',
      disaster: d.slug,
      sourceType: 'background',
      language: 'en',
      publicationDate: '2026-11-01',
      reviewStatus: 'approved',
      reviewedBy: admin,
      reviewedAt: '2026-11-20T12:00:00Z',
      notes: 'Synthetic local fixture',
    }
    const document = {
      sourceId: source.id,
      contentHash: 'b'.repeat(64),
      title: source.title,
      language: source.language,
      publicationDate: source.publicationDate,
      retrievedAt: '2026-11-19T12:00:00Z',
      blocks: [
        {
          text: 'Synthetic CLI relief evidence documents food, shelter and local community services.',
          page: null,
          heading: null,
        },
      ],
      warnings: [],
    }
    return {
      source,
      document,
      reviewedCleanedHash: preprocessDocument(document, source).cleanedHash,
    }
  })
  let calls = 0
  const provider = {
    async embedDocument() {
      calls++
      return [1, ...Array(767).fill(0)]
    },
  }
  await publishReviewedBundle(
    { actor: admin, expectedEpoch: 0, sources: entries },
    owner,
    provider,
  )
  assert.equal(calls, 2)
  await publishReviewedBundle(
    { actor: admin, expectedEpoch: 1, sources: entries },
    owner,
    provider,
  )
  assert.equal(calls, 2)
  assert.equal(
    (await owner.query('SELECT count(*) FROM relief.source_versions')).rows[0]
      .count,
    '2',
  )
  entries[0].source.title = 'Corrected CLI title'
  await publishReviewedBundle(
    { actor: admin, expectedEpoch: 2, sources: entries },
    owner,
    provider,
  )
  assert.equal(calls, 3)
  assert.equal(
    (await owner.query('SELECT count(*) FROM relief.source_versions')).rows[0]
      .count,
    '3',
  )
  assert.equal(
    (await owner.query('SELECT count(*) FROM relief.dataset_build_slot'))
      .rows[0].count,
    '0',
  )
})
test('durable upload intent survives storage interruption; semantic retry does not renew approval', async () => {
  const item = parse(
    await call('create', {
      kind: 'source',
      metadata: {
        title: 'Test',
        publisher: null,
        language: null,
        publicationDate: null,
        disasterIds: [disasters[0]],
        authority: 'context',
        provenanceUrl: null,
      },
    }),
  )
  const data = {
      requestId: randomUUID(),
      sourceId: item.id,
      expectedRevision: 1,
    },
    file = {
      bytes: Buffer.from(
        'Synthetic source evidence with enough readable language for a reviewed extraction preview.',
      ),
      filename: 'test.txt',
      mime: 'text/plain',
    }
  storageFails = true
  await assert.rejects(service.intake(admin, data, file), /STORAGE_UNAVAILABLE/)
  storageFails = false
  const first = await service.intake(admin, data, file),
    second = await service.intake(
      admin,
      { ...data, requestId: randomUUID() },
      file,
    )
  assert.equal(first.id, second.id)
  const reopened = new DatasetService(createPgDataset(app), storage, null)
  const resumed = datasetJobSchema.parse(
    await reopened.advance(admin, first.id, randomUUID()),
  )
  assert.equal(resumed.status, 'awaiting_review', resumed.errorCode ?? '')
  const reviewed = parse(await call('get', { id: item.id }))
  assert.equal(reviewed.revision, 2)
  const again = await service.intake(
    admin,
    { ...data, requestId: randomUUID(), expectedRevision: reviewed.revision },
    file,
  )
  assert.equal(again.id, first.id)
  assert.equal(parse(await call('get', { id: item.id })).revision, 2)
})
test('metadata-only correction retains old version; stale review cannot approve current draft', async () => {
  const initial = await source(disasters[0])
  const oldVersion = initial.approvedVersionId
  const changed = parse(
    await call('edit', {
      id: initial.id,
      expectedRevision: initial.revision,
      metadata: { ...initial.metadata, title: 'Corrected title' },
    }),
  )
  await assert.rejects(
    call('review', {
      id: initial.id,
      expectedRevision: initial.revision,
      expectedHash: initial.hash,
      decision: 'approve',
    }),
    /REVISION_CHANGED/,
  )
  const corrected = parse(
    await call('review', {
      id: initial.id,
      expectedRevision: changed.revision,
      expectedHash: changed.hash,
      decision: 'approve',
      acknowledgeWarnings: true,
    }),
  )
  assert.notEqual(corrected.approvedVersionId, oldVersion)
  const versions = (
    await owner.query(
      'SELECT title,reviewed_by,content_hash FROM relief.source_versions WHERE source_id=$1 ORDER BY reviewed_at',
      [initial.id],
    )
  ).rows
  assert.equal(versions.length, 2)
  assert.equal(versions[0].title, 'Synthetic source')
  assert.equal(versions[0].content_hash, versions[1].content_hash)
  assert.equal(versions[1].reviewed_by, admin)
})
test('build resume, bounded progress, leases, publication replay and recovery slot interoperability', async () => {
  const sources = [await source(disasters[0]), await source(disasters[1])],
    job = await build(sources)
  await assert.rejects(
    call('build', {
      expectedEpoch: 0,
      sourceVersionIds: sources.map((s) => s.approvedVersionId),
      campaignVersionIds: [],
      warningVersionIds: [],
    }),
    /BUILD_BUSY/,
  )
  await assert.rejects(
    owner.query("SELECT relief.dataset_slot_claim('cli',$1)", [randomUUID()]),
    /BUILD_BUSY/,
  )
  await assert.rejects(
    call('publish', { id: job.id, expectedEpoch: 0, confirmation: 'PUBLISH' }),
    /INVALID_STATE/,
  )
  const claim = (await call('claim', { id: job.id })) as { leaseToken: string }
  await assert.rejects(call('claim', { id: job.id }), /JOB_BUSY/)
  await owner.query(
    "UPDATE relief.dataset_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
    [job.id],
  )
  const replacement = (await call('claim', { id: job.id })) as {
    leaseToken: string
  }
  await assert.rejects(
    call('complete', {
      id: job.id,
      leaseToken: claim.leaseToken,
      embeddings: [],
    }),
    /LEASE_EXPIRED/,
  )
  await owner.query(
    "UPDATE relief.dataset_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
    [job.id],
  )
  assert.notEqual(claim.leaseToken, replacement.leaseToken)
  const advanceId = randomUUID()
  const ready = datasetJobSchema.parse(
    await new DatasetService(createPgDataset(app), storage, async () => [
      1,
      ...Array(767).fill(0),
    ]).advance(admin, job.id, advanceId),
  )
  assert.deepEqual(await service.advance(admin, job.id, advanceId), ready)
  assert.equal(ready.status, 'ready', ready.errorCode ?? '')
  const mutation = {
    id: job.id,
    requestId: randomUUID(),
    expectedEpoch: 0,
    confirmation: 'PUBLISH',
  }
  await assert.rejects(
    repository.command('publish', developer, mutation),
    /FORBIDDEN/,
  )
  const result = await repository.command('publish', admin, mutation)
  assert.deepEqual(await repository.command('publish', admin, mutation), result)
  assert.equal(
    (await owner.query('SELECT epoch FROM relief.kb_state')).rows[0].epoch,
    1,
  )
  const recovery = createPgRecovery(app)
  const reload = (await recovery.execute('reload', admin, {
    requestId: randomUUID(),
    expectedEpoch: 1,
    releaseId: job.targetReleaseId,
  })) as { job: { id: string } }
  await assert.rejects(
    owner.query("SELECT relief.dataset_slot_claim('cli',$1)", [randomUUID()]),
    /BUILD_BUSY/,
  )
  await recovery.execute('cancel', admin, {
    requestId: randomUUID(),
    jobId: reload.job.id,
  })
  await owner.query("SELECT relief.dataset_slot_claim('cli',$1)", [
    randomUUID(),
  ])
})
test('cancel and provider failure preserve active state; changed epoch fences build completion', async () => {
  const sources = [await source(disasters[0]), await source(disasters[1])],
    job = await build(sources)
  const failing = new DatasetService(repository, storage, async () => {
    throw new Error('provider error containing private text')
  })
  const failed = datasetJobSchema.parse(
    await failing.advance(admin, job.id, randomUUID()),
  )
  assert.equal(failed.status, 'retryable_failed')
  assert.equal(failed.errorCode, 'DEPENDENCY_UNAVAILABLE')
  await call('cancel', { id: job.id })
  assert.equal(
    ((await call('state')) as { activeReleaseId: null }).activeReleaseId,
    null,
  )
  const next = await build(sources)
  await owner.query('UPDATE relief.kb_state SET epoch=epoch+1')
  const result = datasetJobSchema.parse(
    await service.advance(admin, next.id, randomUUID()),
  )
  assert.equal(result.status, 'failed')
  assert.equal(result.errorCode, 'KB_CHANGED')
})
test('campaign evidence uses exact approved chunks; missing primary authority and dependencies fail closed', async () => {
  const first = await source(disasters[0]),
    second = await source(disasters[1])
  const chunk = (
    (await call('evidence', { id: first.approvedVersionId })) as {
      id: string
    }[]
  )[0]!
  const metadata = {
    kind: 'campaign',
    logicalId: randomUUID(),
    disasterId: disasters[0],
    matchScope: 'exact_url',
    matchValue: 'https://example.org/relief',
    hostScopeReviewed: false,
    evidence: ['identity', 'channel', 'match'].map((fieldKey) => ({
      sourceVersionId: first.approvedVersionId,
      chunkId: chunk.id,
      fieldKey,
    })),
    organizationId: randomUUID(),
    organizationName: 'Test organization',
    campaignName: 'Test campaign',
    officialChannelUrl: 'https://example.org/relief',
    primaryEvidenceConfirmed: true,
    reviewExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    effectiveFrom: null,
    effectiveUntil: null,
    limitations: [],
    needs: [],
  }
  let item = parse(await call('create', { kind: 'record', metadata }))
  item = parse(
    await service.call('review', admin, {
      id: item.id,
      requestId: randomUUID(),
      expectedRevision: item.revision,
      expectedHash: item.hash,
      decision: 'approve',
    }),
  )
  const evidence = (
    await owner.query(
      'SELECT excerpt FROM relief.record_evidence WHERE campaign_version_id=$1',
      [item.approvedVersionId],
    )
  ).rows
  assert.equal(evidence.length, 3)
  assert.ok(
    evidence.every((e) => e.excerpt.startsWith('Synthetic reviewed evidence')),
  )
  await assert.rejects(
    call('build', {
      expectedEpoch: 0,
      sourceVersionIds: [second.approvedVersionId],
      campaignVersionIds: [item.approvedVersionId],
      warningVersionIds: [],
    }),
    /DATASET_CAPACITY/,
  )
  const built = datasetJobSchema.parse(
    await call('build', {
      expectedEpoch: 0,
      sourceVersionIds: [first.approvedVersionId, second.approvedVersionId],
      campaignVersionIds: [item.approvedVersionId],
      warningVersionIds: [],
    }),
  )
  assert.equal(built.status, 'embedding')
})
test('new webpage fetches can detect updates; unchanged content keeps approval dates and revocation fences acceptance', async () => {
  let permission = parse(
    await call('create', {
      kind: 'url',
      metadata: {
        url: 'https://example.org/page',
        redirectHosts: ['example.org'],
      },
    }),
  )
  permission = parse(
    await call('review', {
      id: permission.id,
      expectedRevision: 1,
      expectedHash: permission.hash,
      decision: 'approve',
    }),
  )
  let item = parse(
    await call('create', {
      kind: 'source',
      metadata: {
        title: 'Web evidence',
        publisher: null,
        language: 'en',
        publicationDate: null,
        disasterIds: [disasters[0]],
        authority: 'primary',
        provenanceUrl: 'https://example.org/page',
      },
    }),
  )
  let revoked = false
  const web = new DatasetService(
    repository,
    storage,
    null,
    async (_url, _hosts, check) => {
      await check()
      if (revoked)
        await call('review', {
          id: permission.id,
          expectedRevision: permission.revision,
          expectedHash: permission.hash,
          decision: 'revoke',
        })
      return Buffer.from(
        `<article><p>${'Synthetic webpage relief evidence documents shelter and official supplies. '.repeat(25)}</p></article>`,
      )
    },
  )
  async function fetch() {
    const job = await web.intake(admin, {
      requestId: randomUUID(),
      sourceId: item.id,
      expectedRevision: item.revision,
      approvedUrlId: permission.id,
    })
    return datasetJobSchema.parse(
      await web.advance(admin, job.id, randomUUID()),
    )
  }
  const fetched = await fetch()
  assert.equal(fetched.status, 'awaiting_review', fetched.errorCode ?? '')
  item = parse(await call('get', { id: item.id }))
  item = parse(
    await call('review', {
      id: item.id,
      expectedRevision: item.revision,
      expectedHash: item.hash,
      decision: 'approve',
      acknowledgeWarnings: true,
    }),
  )
  const before = item
  assert.equal((await fetch()).status, 'awaiting_review')
  assert.deepEqual(parse(await call('get', { id: item.id })), before)
  revoked = true
  const failed = await fetch()
  assert.equal(failed.status, 'failed')
  assert.equal(failed.errorCode, 'URL_APPROVAL_CHANGED')
  assert.deepEqual(parse(await call('get', { id: item.id })), before)
})
test('partial provider success is checkpointed and failed replacement leaves the old corpus active', async () => {
  const sources = [await source(disasters[0]), await source(disasters[1])],
    first = await build(sources)
  await service.advance(admin, first.id, randomUUID())
  await call('publish', {
    id: first.id,
    expectedEpoch: 0,
    confirmation: 'PUBLISH',
  })
  const replacement = await source(disasters[0], 'Replacement source'),
    other = await source(disasters[1], 'Other replacement')
  const next = datasetJobSchema.parse(
    await call('build', {
      expectedEpoch: 1,
      sourceVersionIds: [
        replacement.approvedVersionId,
        other.approvedVersionId,
      ],
      campaignVersionIds: [],
      warningVersionIds: [],
    }),
  )
  let calls = 0
  const provider = new DatasetService(repository, storage, async () => {
    if (++calls > 1) throw new Error('provider unavailable')
    return [1, ...Array(767).fill(0)]
  })
  const partial = datasetJobSchema.parse(
    await provider.advance(admin, next.id, randomUUID()),
  )
  assert.equal(partial.status, 'retryable_failed')
  assert.equal(partial.completed, 1)
  assert.equal(calls, 2)
  await owner.query(
    "UPDATE relief.dataset_jobs SET retry_at=now()-interval '1 second' WHERE id=$1",
    [next.id],
  )
  let resumedCalls = 0
  const resumed = new DatasetService(repository, storage, async () => {
    resumedCalls++
    return [1, ...Array(767).fill(0)]
  })
  assert.equal(
    datasetJobSchema.parse(await resumed.advance(admin, next.id, randomUUID()))
      .status,
    'ready',
  )
  assert.equal(resumedCalls, 1)
  assert.equal(
    ((await call('state')) as { activeReleaseId: string }).activeReleaseId,
    first.targetReleaseId,
  )
  await call('cancel', { id: next.id })
  assert.equal(
    ((await call('state')) as { activeReleaseId: string }).activeReleaseId,
    first.targetReleaseId,
  )
})
