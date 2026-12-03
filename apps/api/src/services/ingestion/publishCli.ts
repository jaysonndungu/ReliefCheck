import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import type pg from 'pg'
import { z } from 'zod'
import { createGeminiClient } from '../../adapters/gemini/geminiClient.js'
import { loadConfig } from '../../config/env.js'
import { createPool } from '../../db/pool.js'
import { extractionSchema } from './extractionSchema.js'
import { preprocessDocument } from './preprocess.js'
import { createPgOperations, createProviderAdmission } from '../operations.js'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const bundleSchema = z.strictObject({
  actor: z.uuid(),
  expectedEpoch: z.number().int().nonnegative(),
  campaignVersionIds: z.array(z.uuid()).max(100).optional(),
  warningVersionIds: z.array(z.uuid()).max(100).optional(),
  sources: z
    .array(
      extractionSchema.extend({
        reviewedCleanedHash: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .min(2)
    .max(100),
})

export async function publishReviewedBundle(
  raw: unknown,
  pool: pg.Pool,
  gemini: {
    embedDocument(text: string, signal: AbortSignal): Promise<number[]>
  },
  embeddingModel = 'gemini-embedding-001',
) {
  const bundle = bundleSchema.parse(raw)
  const ids = new Set<string>()
  const disasters = new Set<string>()
  const prepared = bundle.sources.map(
    ({ source, document, reviewedCleanedHash }) => {
      if (ids.has(source.id.toLowerCase()))
        throw new Error('Duplicate source ID')
      ids.add(source.id.toLowerCase())
      disasters.add(source.disaster)
      if (
        source.reviewStatus !== 'approved' ||
        !z.uuid().safeParse(source.reviewedBy).success
      ) {
        throw new Error(
          'Each source needs explicit approval and a reviewer UUID',
        )
      }
      const preparation = preprocessDocument(document, source)
      if (
        !preparation.chunks.length ||
        preparation.cleanedHash !== reviewedCleanedHash
      ) {
        throw new Error(
          'An extraction has no usable passages or differs from the reviewed preview',
        )
      }
      return { source, document, preparation }
    },
  )
  if (disasters.size !== 2)
    throw new Error('The release must cover both disasters')
  if (
    prepared.reduce(
      (count, entry) => count + entry.preparation.chunks.length,
      0,
    ) > 2000
  ) {
    throw new Error('The release exceeds the 2,000-passage limit')
  }
  prepared.sort((a, b) => a.source.id.localeCompare(b.source.id))

  const slot = randomUUID()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let datasetSchema = false
  try {
    datasetSchema = (
      await pool.query(
        "SELECT to_regprocedure('relief.dataset_slot_claim(text,uuid)') IS NOT NULL AS available",
      )
    ).rows[0].available
    if (datasetSchema) {
      await pool.query("SELECT relief.dataset_slot_claim('cli',$1)", [slot])
      heartbeat = setInterval(() => {
        void pool
          .query(
            "UPDATE relief.dataset_build_slot SET expires_at=clock_timestamp()+interval '60 seconds' WHERE kind='cli' AND owner_id=$1",
            [slot],
          )
          .catch(() => {})
      }, 20_000)
    }
    const {
      rows: [state],
    } = await pool.query<{ epoch: number; activeReleaseId: string | null }>(
      `
      SELECT epoch, active_release_id AS "activeReleaseId" FROM relief.kb_state
      WHERE singleton AND EXISTS (
        SELECT 1 FROM relief.staff_roles WHERE user_id = $1 AND role = 'admin' AND enabled
      )`,
      [bundle.actor],
    )
    if (!state || state.epoch !== bundle.expectedEpoch)
      throw new Error('Admin access or release epoch check failed')
    const reviewers = [
      ...new Set(prepared.map((entry) => entry.source.reviewedBy)),
    ]
    const { rowCount } = await pool.query(
      `
      SELECT user_id FROM relief.staff_roles WHERE enabled AND user_id = ANY($1::uuid[])`,
      [reviewers],
    )
    if (rowCount !== reviewers.length) {
      throw new Error('Each reviewer must be an enabled staff member')
    }

    // Complete provider calls before taking any database lock.
    const inputs = new Map<string, string>()
    for (const entry of prepared) {
      for (const chunk of entry.preparation.chunks) {
        const input = embeddingInput(
          entry.source.title,
          entry.source.language,
          chunk.heading,
          chunk.text,
        )
        inputs.set(hash(input), input)
      }
    }
    const { rows: cached } = await pool.query<{ hash: string; vector: string }>(
      `
      SELECT DISTINCT ON (c.embedding_input_hash) c.embedding_input_hash AS hash, e.embedding::text AS vector
      FROM relief.chunks c
      JOIN relief.chunk_embeddings e ON e.chunk_id = c.id
      JOIN relief.embedding_profiles p ON p.id = e.profile_id
      WHERE p.provider = 'gemini' AND p.model = $1 AND p.dimensions = 768
        AND p.input_format_version = 'title-heading-language-body-v1'
        AND c.embedding_input_hash = ANY($2::text[])
      ORDER BY c.embedding_input_hash, c.id`,
      [embeddingModel, [...inputs.keys()]],
    )
    const vectors = new Map(cached.map((row) => [row.hash, row.vector]))
    for (const [inputHash, input] of inputs) {
      if (!vectors.has(inputHash)) {
        vectors.set(
          inputHash,
          JSON.stringify(
            await gemini.embedDocument(input, AbortSignal.timeout(15_000)),
          ),
        )
      }
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        'SELECT epoch FROM relief.kb_state WHERE singleton FOR UPDATE',
      )
      if (
        datasetSchema &&
        !(
          await client.query(
            "SELECT 1 FROM relief.dataset_build_slot WHERE kind='cli' AND owner_id=$1 AND expires_at>clock_timestamp()",
            [slot],
          )
        ).rowCount
      )
        throw new Error('Build lease expired')
      const profileId = await insertId(
        client,
        `
        INSERT INTO relief.embedding_profiles (provider, model, dimensions, input_format_version)
        VALUES ('gemini', $1, 768, 'title-heading-language-body-v1')
        ON CONFLICT (provider, model, dimensions, input_format_version)
        DO UPDATE SET model = EXCLUDED.model RETURNING id`,
        [embeddingModel],
      )
      const membership = async (
        table: 'release_campaigns' | 'release_warnings',
        field: string,
        explicit: string[] | undefined,
      ) =>
        explicit ??
        (state.activeReleaseId
          ? (
              await client.query(
                `SELECT ${field} AS id FROM relief.${table} WHERE release_id=$1 ORDER BY ${field}`,
                [state.activeReleaseId],
              )
            ).rows.map((r) => r.id as string)
          : [])
      const campaigns = [
        ...new Set(
          await membership(
            'release_campaigns',
            'campaign_version_id',
            bundle.campaignVersionIds,
          ),
        ),
      ].sort()
      const warnings = [
        ...new Set(
          await membership(
            'release_warnings',
            'warning_version_id',
            bundle.warningVersionIds,
          ),
        ),
      ].sort()
      if (campaigns.length + warnings.length > 100)
        throw new Error('Registry release limit exceeded')
      const registryContent = (
        await client.query(
          `
        SELECT 'campaign' AS kind,c.id,to_jsonb(c) AS version,to_jsonb(o) AS organization,
          (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM relief.record_evidence e WHERE e.campaign_version_id=c.id) AS evidence,
          (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM relief.campaign_needs cn JOIN relief.needs n ON n.id=cn.need_id WHERE cn.campaign_version_id=c.id) AS needs
        FROM relief.campaign_versions c JOIN relief.organizations o ON o.id=c.organization_id WHERE c.id=ANY($1::uuid[])
        UNION ALL SELECT 'warning',w.id,to_jsonb(w),NULL,
          (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM relief.record_evidence e WHERE e.warning_version_id=w.id),NULL
        FROM relief.warning_versions w WHERE w.id=ANY($2::uuid[]) ORDER BY kind,id`,
          [campaigns, warnings],
        )
      ).rows
      const releaseId = await insertId(
        client,
        `
        INSERT INTO relief.releases (parent_release_id, embedding_profile_id, manifest_hash, created_by)
        VALUES ($1, $2, $3, $4) RETURNING id`,
        [
          state.activeReleaseId,
          profileId,
          hash(
            JSON.stringify({
              profileId,
              campaigns,
              warnings,
              registryContent,
              sources: prepared.map(({ source, preparation }) => ({
                source,
                content: preparation.sourceContentHash,
                cleaned: preparation.cleanedHash,
                version: preparation.preprocessingVersion,
              })),
            }),
          ),
          bundle.actor,
        ],
      )

      for (const { source, document, preparation } of prepared) {
        const canonicalUrl =
          source.reference.kind === 'web' ? source.reference.url : null
        const sourceId = await insertId(
          client,
          `
          INSERT INTO relief.sources AS stored (manifest_id, canonical_url, method)
          VALUES ($1, $2, $3)
          ON CONFLICT (manifest_id) DO UPDATE SET manifest_id = EXCLUDED.manifest_id
          WHERE ${datasetSchema ? 'true' : 'stored.canonical_url IS NOT DISTINCT FROM EXCLUDED.canonical_url AND stored.method = EXCLUDED.method'}
          RETURNING id`,
          [source.id, canonicalUrl, source.reference.kind],
        )
        const versionId = await insertId(
          client,
          `
          WITH inserted AS (INSERT INTO relief.source_versions AS stored
            (source_id, content_hash, extraction_version, cleaned_text, title, publisher, language,
             publication_date, retrieved_at, review_state, reviewed_by, reviewed_at${datasetSchema ? ',provenance_url,disaster_tags,artifact_hash' : ''})
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'approved', $10, $11${datasetSchema ? `,$12,ARRAY(SELECT id FROM relief.disasters WHERE slug=$13),relief.source_identity($1,$2,$3,$4,$5,$6,$7,$8,$10,$11,$12,'context',ARRAY(SELECT id FROM relief.disasters WHERE slug=$13))` : ''})
          ON CONFLICT (source_id, content_hash, extraction_version${datasetSchema ? ',artifact_hash' : ''})
          DO NOTHING RETURNING id)
          SELECT id FROM inserted UNION ALL SELECT id FROM relief.source_versions stored
          WHERE source_id=$1 AND content_hash=$2 AND extraction_version=$3
          AND (cleaned_text,title,publisher,language,publication_date,review_state,reviewed_by,reviewed_at)
            IS NOT DISTINCT FROM ($4::text,$5::text,$6::text,$7::text,$8::date,'approved'::text,$10::uuid,$11::timestamptz)
          ${datasetSchema ? "AND artifact_hash=relief.source_identity($1,$2,$3,$4,$5,$6,$7,$8,$10,$11,$12,'context',ARRAY(SELECT id FROM relief.disasters WHERE slug=$13))" : ''}
          LIMIT 1`,
          [
            sourceId,
            preparation.sourceContentHash,
            preparation.preprocessingVersion,
            preparation.blocks.map((block) => block.text).join('\n\n'),
            source.title,
            source.publisher,
            source.language,
            source.publicationDate,
            document.retrievedAt,
            source.reviewedBy,
            source.reviewedAt,
            ...(datasetSchema ? [canonicalUrl, source.disaster] : []),
          ],
        )
        const {
          rows: [disaster],
        } = await client.query<{ id: string }>(
          'SELECT id FROM relief.disasters WHERE slug = $1',
          [source.disaster],
        )
        if (!disaster) throw new Error('Unknown disaster')
        await client.query(
          'INSERT INTO relief.source_disasters VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [versionId, disaster.id],
        )
        await client.query(
          'INSERT INTO relief.release_sources VALUES ($1, $2)',
          [releaseId, versionId],
        )

        for (const chunk of preparation.chunks) {
          const locator =
            [chunk.page === null ? null : `Page ${chunk.page}`, chunk.heading]
              .filter(Boolean)
              .join(' / ') || `Passage ${chunk.ordinal + 1}`
          const inputHash = hash(
            embeddingInput(
              source.title,
              source.language,
              chunk.heading,
              chunk.text,
            ),
          )
          const chunkId = await insertId(
            client,
            `
            WITH inserted AS (INSERT INTO relief.chunks AS stored
              (source_version_id, chunker_version, ordinal, text, text_hash, locator, embedding_input_hash)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (source_version_id, chunker_version, ordinal)
            DO NOTHING RETURNING id)
            SELECT id FROM inserted UNION ALL SELECT id FROM relief.chunks
            WHERE source_version_id=$1 AND chunker_version=$2 AND ordinal=$3
            AND (text_hash,locator,embedding_input_hash) IS NOT DISTINCT FROM ($5::text,$6::text,$7::text)
            LIMIT 1`,
            [
              versionId,
              preparation.preprocessingVersion,
              chunk.ordinal,
              chunk.text,
              chunk.textHash,
              locator,
              inputHash,
            ],
          )
          await client.query(
            `
            INSERT INTO relief.chunk_embeddings (chunk_id, profile_id, embedding)
            VALUES ($1, $2, $3::extensions.vector) ON CONFLICT (chunk_id, profile_id) DO NOTHING`,
            [chunkId, profileId, vectors.get(inputHash)],
          )
          await client.query(
            'INSERT INTO relief.release_chunks VALUES ($1, $2, $3, $4)',
            [releaseId, chunkId, versionId, disaster.id],
          )
        }
      }
      for (const id of campaigns)
        await client.query(
          'INSERT INTO relief.release_campaigns VALUES($1,$2)',
          [releaseId, id],
        )
      for (const id of warnings)
        await client.query(
          'INSERT INTO relief.release_warnings VALUES($1,$2)',
          [releaseId, id],
        )
      const registry = await client.query(
        `SELECT relief.registry_release_valid($1) AS valid`,
        [releaseId],
      )
      if (!registry.rows[0]?.valid)
        throw new Error(
          'Registry evidence is incomplete in this source release',
        )
      await client.query(
        "UPDATE relief.releases SET status = 'ready' WHERE id = $1",
        [releaseId],
      )
      await client.query('SELECT relief.publish_corpus($1, $2, $3)', [
        releaseId,
        bundle.expectedEpoch,
        bundle.actor,
      ])
      await client.query('COMMIT')
      console.log(`Published release ${releaseId}.`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat)
    if (datasetSchema)
      await pool
        .query(
          "DELETE FROM relief.dataset_build_slot WHERE kind='cli' AND owner_id=$1",
          [slot],
        )
        .catch(() => {})
  }
}

function embeddingInput(
  title: string,
  language: string | null,
  heading: string | null,
  text: string,
) {
  return [title, heading ?? '', language ?? '', text].join('\n')
}

async function insertId(client: pg.PoolClient, sql: string, values: unknown[]) {
  const {
    rows: [row],
  } = await client.query<{ id: string }>(sql, values)
  if (!row)
    throw new Error('Published record conflicts with an existing version')
  return row.id
}

async function publish(path: string) {
  const raw = JSON.parse((await readFile(path, 'utf8')).replace(/^\ufeff/u, ''))
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: process.env.CORPUS_OPERATOR_DATABASE_URL,
  })
  if (
    !config.database ||
    !config.gemini ||
    !config.quotas ||
    config.gemini.embeddingModel !== 'gemini-embedding-001'
  )
    throw new Error('Set operator database and supported Gemini profile')
  const pool = createPool(config.database)
  try {
    const operations=createPgOperations(pool)
    const capacity=await operations.command('capacity',null) as {capacityBlocked:boolean}
    if(capacity.capacityBlocked) throw new Error('DATASET_CAPACITY')
    await publishReviewedBundle(
      raw,
      pool,
      createGeminiClient(config.gemini,createProviderAdmission(operations,config.quotas!)),
      config.gemini.embeddingModel,
    )
  } finally {
    await pool.end()
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [path, ...extra] = process.argv.slice(2)
  if (!path || extra.length) {
    console.error('Usage: npm run dataset:publish -- <approved-release.json>')
    process.exitCode = 1
  } else {
    publish(path).catch((error: unknown) => {
      const code =
        typeof error === 'object' && error && 'code' in error
          ? error.code
          : null
      // Do not log raw database/provider errors, which can contain source text or secrets.
      console.error(
        'Publication failed. Check approved metadata, Gemini quota, migration and release epoch.',
        typeof code === 'string' && /^[A-Z0-9_]{3,30}$/.test(code) ? code : '',
      )
      process.exitCode = 1
    })
  }
}
