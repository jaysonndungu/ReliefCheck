import type pg from 'pg'
import {
  datasetItemSchema,
  datasetJobSchema,
  datasetArtifactSchema,
  sourceMetadataSchema,
} from '@reliefcheck/contracts'
import type { SnapshotStorage } from './storage.js'
import { approvedHttps, fetchApprovedPage } from './safeFetch.js'
import { extractSnapshot, extractorVersionFor, sha256 } from './extract.js'
import { PREPROCESSING_VERSION } from '../ingestion/preprocess.js'
import { validateRegistryDraft } from '../registry/validateDraft.js'
import type { OperationsRepository } from '../operations.js'
import { ProviderError } from '../generation/provider.js'

export interface DatasetRepository {
  available(): Promise<boolean>
  command(
    operation: string,
    actor: string,
    data?: Record<string, unknown>,
  ): Promise<unknown>
}
export function createPgDataset(pool: pg.Pool): DatasetRepository {
  return {
    async available() {
      const result = await pool.query(
        "SELECT to_regprocedure('relief.dataset_command(text,uuid,jsonb)') IS NOT NULL AS available",
      )
      return result.rows[0]?.available === true
    },
    async command(operation, actor, data = {}) {
      const result = await pool.query(
        'SELECT relief.dataset_command($1,$2,$3::jsonb) AS result',
        [operation, actor, JSON.stringify(data)],
      )
      return result.rows[0]?.result
    },
  }
}
export type DocumentEmbedder = (
  input: string,
  signal: AbortSignal,
) => Promise<number[]>
export class DatasetService {
  constructor(
    readonly repository: DatasetRepository,
    readonly storage: SnapshotStorage | null,
    readonly embed: DocumentEmbedder | null,
    readonly fetchPage = fetchApprovedPage,
    readonly operations: OperationsRepository | null = null,
  ) {}
  async capabilities(actor: string) {
    const schema = await this.repository.available()
    const storage = !!this.storage && (await this.storage.available())
    const state = schema
      ? ((await this.repository.command('state', actor)) as {
          epoch: number
          activeReleaseId: string | null
        })
      : null
    return {
      schema,
      storage,
      embedding: !!this.embed,
      epoch: state?.epoch ?? null,
      activeReleaseId: state?.activeReleaseId ?? null,
      message: !schema
        ? 'DATASET_SCHEMA_UNAVAILABLE: apply migration 0008 before using dataset tools.'
        : !storage
          ? 'STORAGE_UNAVAILABLE: configure a private snapshot bucket.'
          : 'Dataset tools are available. Changes require explicit publication.',
    }
  }
  async call(
    operation: string,
    actor: string,
    data: Record<string, unknown> = {},
  ) {
    if (!(await this.repository.available()))
      throw new Error('DATASET_SCHEMA_UNAVAILABLE')
    if (data.requestId) {
      const clientHash = sha256(JSON.stringify([operation, data]))
      const replay = await this.repository.command('mutation_replay', actor, {
        requestId: data.requestId,
        clientHash,
      })
      if (replay) return replay
      data = { ...data, clientHash }
    }
    if (operation === 'build' && this.operations) {
      const capacity = await this.operations.command('capacity', null) as { capacityBlocked: boolean }
      if (capacity.capacityBlocked) throw new Error('DATASET_CAPACITY')
    }
    if (operation === 'review' && data.decision === 'approve') {
      const item = datasetItemSchema.parse(
        await this.repository.command('get', actor, { id: data.id }),
      )
      if (item.kind === 'record' && 'kind' in item.metadata)
        data = {
          ...data,
          normalizedHostname: validateRegistryDraft(item.metadata),
        }
    }
    return this.repository.command(operation, actor, data)
  }
  async intake(
    actor: string,
    data: Record<string, unknown>,
    file?: { bytes: Uint8Array; filename: string; mime: string },
  ) {
    if (!(await this.repository.available()))
      throw new Error('DATASET_SCHEMA_UNAVAILABLE')
    const clientHash = sha256(
      JSON.stringify([
        'intake',
        data,
        file ? [sha256(file.bytes), file.mime, file.filename] : null,
      ]),
    )
    const replay = await this.repository.command('mutation_replay', actor, {
      requestId: data.requestId,
      clientHash,
    })
    if (replay) {
      if (file) {
        if (!this.storage || !(await this.storage.available()))
          throw new Error('STORAGE_UNAVAILABLE')
        await this.storage.put(
          `snapshots/${sha256(file.bytes)}`,
          file.bytes,
          file.mime,
        )
      }
      return datasetJobSchema.parse(replay)
    }
    if (!this.storage || !(await this.storage.available()))
      throw new Error('STORAGE_UNAVAILABLE')
    const item = datasetItemSchema.parse(
      await this.repository.command('get', actor, { id: data.sourceId }),
    )
    if (item.kind !== 'source') throw new Error('INVALID_STATE')
    let payload: Record<string, unknown>
    if (file) {
      if (
        !['text/plain', 'text/markdown', 'application/pdf'].includes(file.mime)
      )
        throw new Error('UNSUPPORTED_CONTENT')
      if (!file.bytes.length || file.bytes.length > 2_097_152)
        throw new Error('FILE_TOO_LARGE')
      const rawHash = sha256(file.bytes),
        key = `snapshots/${rawHash}`
      // Save the intent first, then the bytes. A retry uses the same immutable key/job.
      payload = {
        raw: {
          key,
          hash: rawHash,
          bytes: file.bytes.length,
          mime: file.mime,
          filename: file.filename.slice(0, 200),
        },
      }
    } else {
      const permission = datasetItemSchema.parse(
        await this.repository.command('get', actor, { id: data.approvedUrlId }),
      )
      if (
        permission.kind !== 'url' ||
        permission.status !== 'approved' ||
        !('url' in permission.metadata)
      )
        throw new Error('URL_NOT_APPROVED')
      const url = approvedHttps(permission.metadata.url)
      if (
        item.metadata &&
        'provenanceUrl' in item.metadata &&
        (!item.metadata.provenanceUrl || approvedHttps(item.metadata.provenanceUrl).href !== url.href)
      )
        throw new Error('URL_NOT_ALLOWED')
      payload = {
        approvedUrlId: permission.id,
        urlRevision: permission.revision,
        url: url.href,
        redirectHosts: permission.metadata.redirectHosts,
      }
    }
    const intakeHash = sha256(
      JSON.stringify([
        item.id,
        file
          ? [(payload.raw as { hash: string }).hash, file.mime]
          : [payload.url, payload.urlRevision, data.requestId],
        extractorVersionFor(file?.mime ?? 'text/html'),
        PREPROCESSING_VERSION,
        item.metadata,
      ]),
    )
    const job = datasetJobSchema.parse(
      await this.repository.command('intake', actor, {
        ...data,
        ...payload,
        clientHash,
        intakeHash,
        metadata: item.metadata,
      }),
    )
    if (file)
      await this.storage.put(
        (payload.raw as { key: string }).key,
        file.bytes,
        file.mime,
      )
    return job
  }
  async advance(actor: string, id: string, requestId: string) {
    const deadline = AbortSignal.timeout(20_000)
    if (!(await this.repository.available()))
      throw new Error('DATASET_SCHEMA_UNAVAILABLE')
    const clientHash = sha256(JSON.stringify(['advance', id, requestId]))
    const replay = await this.repository.command('mutation_replay', actor, {
      requestId,
      clientHash,
    })
    if (replay) return replay
    const claim = (await this.repository.command('claim', actor, {
      id,
      requestId,
      clientHash,
    })) as {
      leaseToken?: string
      job: unknown
      payload: Record<string, unknown>
    }
    if (!claim.leaseToken) return claim.job
    const finish = { id, requestId, clientHash, leaseToken: claim.leaseToken }
    const job = datasetJobSchema.parse(claim.job)
    const embeddings: { chunkId: string; vector: string }[] = []
    try {
      if (job.kind === 'intake') {
        if (!this.storage || !(await this.storage.available()))
          throw new Error('STORAGE_UNAVAILABLE')
        let raw = claim.payload.raw as
          | {
              key: string
              hash: string
              bytes: number
              mime: string
              filename: string
            }
          | undefined
        let bytes: Uint8Array
        if (claim.payload.approvedUrlId) {
          const check = async () => {
            const permission = datasetItemSchema.parse(
              await this.repository.command('get', actor, {
                id: claim.payload.approvedUrlId,
              }),
            )
            if (
              permission.status !== 'approved' ||
              permission.revision !== claim.payload.urlRevision
            )
              throw new Error('URL_APPROVAL_CHANGED')
          }
          bytes = await this.fetchPage(
            String(claim.payload.url),
            claim.payload.redirectHosts as string[],
            check,
            AbortSignal.timeout(10_000),
          )
          const hash = sha256(bytes)
          raw = {
            key: `snapshots/${hash}`,
            hash,
            bytes: bytes.length,
            mime: 'text/html',
            filename: 'webpage.html',
          }
          await this.storage.put(raw.key, bytes, raw.mime)
        } else {
          if (!raw) throw new Error('ARTIFACT_UNAVAILABLE')
          bytes = await this.storage.get(raw.key)
        }
        if (!raw || sha256(bytes) !== raw.hash)
          throw new Error('ARTIFACT_UNAVAILABLE')
        const metadata = sourceMetadataSchema.parse(claim.payload.metadata)
        const semanticHash = sha256(
          JSON.stringify([
            job.itemId,
            [raw.hash, raw.mime],
            extractorVersionFor(raw.mime),
            PREPROCESSING_VERSION,
            metadata,
          ]),
        )
        const existing = await this.repository.command('snapshot', actor, {
          id: job.itemId,
          hash: semanticHash,
        })
        const artifact = datasetArtifactSchema.parse(existing ?? {
          ...(await extractSnapshot(bytes, raw.mime, job.itemId!, metadata)),
          raw,
        })
        if(Buffer.byteLength(JSON.stringify(artifact),'utf8')>2_000_000) throw new Error('ARTIFACT_TOO_LARGE')
        return await this.repository.command('complete', actor, {
          ...finish,
          semanticHash,
          artifact,
        })
      }
      if (!this.embed) throw new Error('EMBEDDING_UNAVAILABLE')
      const pending = (await this.repository.command('build_work', actor, {
        id,
      })) as {
        chunkId: string
        input: string
        inputHash: string
        cached: string | null
      }[]
      const signal = deadline
      const batchCache = new Map<string, string>()
      for (const chunk of pending.slice(0, 5)) {
        signal.throwIfAborted()
        if (!chunk.cached && sha256(chunk.input) !== chunk.inputHash)
          throw new Error('EMBEDDING_INPUT_UNAVAILABLE')
        const vector =
          chunk.cached ??
          batchCache.get(chunk.inputHash) ??
          JSON.stringify(await this.embed(chunk.input, signal))
        batchCache.set(chunk.inputHash, vector)
        embeddings.push({ chunkId: chunk.chunkId, vector })
      }
      return await this.repository.command('complete', actor, {
        ...finish,
        embeddings,
      })
    } catch (error) {
      const safe = error instanceof ProviderError ? 'EMBEDDING_UNAVAILABLE' :
        error instanceof Error && /^[A-Z_]{3,50}$/.test(error.message)
          ? error.message
          : 'DEPENDENCY_UNAVAILABLE'
      const retryable = [
        'DEPENDENCY_UNAVAILABLE',
        'STORAGE_UNAVAILABLE',
        'EMBEDDING_UNAVAILABLE',
        'FETCH_TIMEOUT',
        'EXTRACTION_TIMEOUT',
      ].includes(safe)
      // Use the user's operation ID for the durable result; expired workers cannot write it.
      return this.repository.command('fail', actor, {
        ...finish,
        embeddings,
        errorCode: safe,
        retryable,
        retryAt: retryable ? new Date(Date.now() + (error instanceof ProviderError ? error.retryAfterSeconds ?? 60 : 60) * 1000).toISOString() : null,
      })
    }
  }
  async original(actor: string, id: string) {
    if (!this.storage) throw new Error('STORAGE_UNAVAILABLE')
    const artifact = (await this.call('original', actor, { id })) as {
      raw: { key: string; hash: string }
    }
    const bytes = await this.storage.get(artifact.raw.key)
    if (sha256(bytes) !== artifact.raw.hash)
      throw new Error('ARTIFACT_UNAVAILABLE')
    return bytes
  }
}
