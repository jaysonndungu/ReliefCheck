// Disposable-runner fixture: exercise 0008 against a populated, frozen 0007 corpus.
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
export async function seedDatasetUpgrade(pool) {
  const actor = randomUUID(),
    release = randomUUID(),
    organization = randomUUID(),
    campaign = randomUUID(),
    need = randomUUID()
  await pool.query(
    "INSERT INTO relief.staff_roles(user_id,role) VALUES($1,'admin')",
    [actor],
  )
  const profile = (
    await pool.query(
      "INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version) VALUES('gemini','gemini-embedding-001',768,'title-heading-language-body-v1') RETURNING id",
    )
  ).rows[0].id
  await pool.query(
    "INSERT INTO relief.releases(id,embedding_profile_id,manifest_hash,created_by) VALUES($1,$2,repeat('a',64),$3)",
    [release, profile, actor],
  )
  const text =
    'Synthetic legacy relief evidence documents the organization identity, channel, match and food needs.'
  let evidenceSource, disaster
  for (const d of (
    await pool.query('SELECT id,slug FROM relief.disasters ORDER BY id')
  ).rows) {
    const source = (
      await pool.query(
        "INSERT INTO relief.sources(manifest_id,canonical_url,method) VALUES($1,'https://legacy.example.org/evidence','web') RETURNING id",
        [randomUUID()],
      )
    ).rows[0].id
    const version = (
      await pool.query(
        "INSERT INTO relief.source_versions(source_id,content_hash,extraction_version,cleaned_text,title,retrieved_at,review_state,reviewed_by,reviewed_at,publication_date) VALUES($1,repeat('b',64),'1',$2,'Legacy reviewed source',now()-interval '2 days','approved',$3,now()-interval '1 day','2026-10-01') RETURNING id",
        [source, text, actor],
      )
    ).rows[0].id
    evidenceSource = version
    disaster = d.id
    await pool.query('INSERT INTO relief.source_disasters VALUES($1,$2)', [
      version,
      d.id,
    ])
    await pool.query('INSERT INTO relief.release_sources VALUES($1,$2)', [
      release,
      version,
    ])
    const chunk = (
      await pool.query(
        "INSERT INTO relief.chunks(source_version_id,chunker_version,ordinal,text,text_hash,locator,embedding_input_hash) VALUES($1,'1',0,$2,repeat('b',64),'Passage 1',repeat('c',64)) RETURNING id",
        [version, text],
      )
    ).rows[0].id
    await pool.query('INSERT INTO relief.release_chunks VALUES($1,$2,$3,$4)', [
      release,
      chunk,
      version,
      d.id,
    ])
    await pool.query(
      'INSERT INTO relief.chunk_embeddings VALUES($1,$2,$3::extensions.vector)',
      [chunk, profile, JSON.stringify([1, ...Array(767).fill(0)])],
    )
  }
  await pool.query(
    "INSERT INTO relief.organizations(id,slug,display_name) VALUES($1,'legacy-org','Legacy organization')",
    [organization],
  )
  await pool.query(
    "INSERT INTO relief.needs(id,slug,label) VALUES($1,'legacy-food','Original food label')",
    [need],
  )
  await pool.query(
    "INSERT INTO relief.campaign_versions(id,campaign_id,disaster_id,organization_id,campaign_name,official_channel_url,reviewed_at,review_expires_at,state,reviewed_by,match_scope,match_value,normalized_hostname) VALUES($1,$1,$2,$3,'Legacy campaign','https://legacy.example.org/relief',now()-interval '1 day',now()+interval '5 days','approved',$4,'exact_url','https://legacy.example.org/relief','legacy.example.org')",
    [campaign, disaster, organization, actor],
  )
  await pool.query('INSERT INTO relief.campaign_needs VALUES($1,$2)', [
    campaign,
    need,
  ])
  for (const field of ['identity', 'channel', 'match', 'needs'])
    await pool.query(
      "INSERT INTO relief.record_evidence(campaign_version_id,source_version_id,field_key,locator,excerpt) VALUES($1,$2,$3,'Passage 1',$4)",
      [campaign, evidenceSource, field, text],
    )
  await pool.query('INSERT INTO relief.release_campaigns VALUES($1,$2)', [
    release,
    campaign,
  ])
  await pool.query("UPDATE relief.releases SET status='ready' WHERE id=$1", [
    release,
  ])
  await pool.query('SELECT relief.publish_corpus($1,0,$2)', [release, actor])
  const before = (
    await pool.query(
      'SELECT id,reviewed_at,retrieved_at,publication_date FROM relief.source_versions ORDER BY id',
    )
  ).rows
  return async () => {
    assert.deepEqual(
      (
        await pool.query(
          'SELECT id,reviewed_at,retrieved_at,publication_date FROM relief.source_versions ORDER BY id',
        )
      ).rows,
      before,
    )
    const items = (
      await pool.query(
        'SELECT relief.dataset_command(\'list\',$1,\'{"kind":"source"}\') AS value',
        [actor],
      )
    ).rows[0].value.items
    assert.equal(items.length, 2)
    assert.ok(
      items.every(
        (i) => i.status === 'approved' && i.artifactId && i.approvedVersionId,
      ),
    )
    const record = (
      await pool.query(
        'SELECT relief.dataset_command(\'list\',$1,\'{"kind":"record"}\') AS value',
        [actor],
      )
    ).rows[0].value.items[0]
    assert.equal(record.metadata.logicalId, campaign)
    assert.equal(record.metadata.organizationId, organization)
    const published = (
      await pool.query(
        'SELECT organization_name,needs FROM relief.published_campaigns',
      )
    ).rows[0]
    assert.equal(published.organization_name, 'Legacy organization')
    assert.equal(published.needs[0].label, 'Original food label')
    assert.equal(
      (
        await pool.query(
          'SELECT source_url FROM relief.published_chunks LIMIT 1',
        )
      ).rows[0].source_url,
      'https://legacy.example.org/evidence',
    )
    console.log(
      'Populated 0007 → 0008 upgrade preserved frozen sources, dates, identities and public views.',
    )
  }
}
