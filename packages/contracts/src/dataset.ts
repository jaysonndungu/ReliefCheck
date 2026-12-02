import { z } from 'zod'

export const DATASET_PATH = '/admin/dataset'
const text = (n: number) => z.string().trim().min(1).max(n)
const uuidList = (max: number) =>
  z
    .array(z.uuid())
    .max(max)
    .refine((v) => new Set(v).size === v.length, 'Duplicate IDs')
export const sourceMetadataSchema = z.strictObject({
  title: text(500),
  publisher: text(500).nullable(),
  language: text(30).nullable(),
  publicationDate: z.iso.date().nullable(),
  disasterIds: uuidList(2).min(1),
  authority: z.enum(['primary', 'warning', 'context']),
  provenanceUrl: z
    .url()
    .refine(
      (url) =>
        /^https?:\/\//i.test(url) &&
        !new URL(url).username &&
        !new URL(url).password,
      'Use an HTTP or HTTPS source URL without credentials',
    )
    .nullable(),
})
export type SourceMetadata = z.infer<typeof sourceMetadataSchema>
const evidenceRef = z.strictObject({
  sourceVersionId: z.uuid(),
  chunkId: z.uuid(),
  fieldKey: text(100),
})
const match = {
  disasterId: z.uuid(),
  matchScope: z.enum(['host', 'exact_url']),
  matchValue: text(4_000),
  hostScopeReviewed: z.boolean(),
  evidence: z.array(evidenceRef).max(6),
}
export const registryDraftSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...match,
    kind: z.literal('campaign'),
    logicalId: z.uuid(),
    organizationId: z.uuid(),
    organizationName: text(300),
    campaignName: text(500),
    officialChannelUrl: z
      .url()
      .refine(
        (url) => url.startsWith('https://'),
        'Use an HTTPS official channel URL',
      ),
    primaryEvidenceConfirmed: z.literal(true),
    reviewExpiresAt: z.iso.datetime({ offset: true }),
    effectiveFrom: z.iso.date().nullable(),
    effectiveUntil: z.iso.date().nullable(),
    limitations: z.array(text(1_000)).max(20),
    needs: z
      .array(
        z.strictObject({ id: z.uuid(), slug: text(100), label: text(200) }),
      )
      .max(20),
  }),
  z.strictObject({
    ...match,
    kind: z.literal('warning'),
    logicalId: z.uuid(),
    title: text(500),
    publicationDate: z.iso.date().nullable(),
    retracted: z.boolean(),
    supersedes: z.uuid().nullable(),
  }),
])
export type RegistryDraft = z.infer<typeof registryDraftSchema>
export const urlDraftSchema = z.strictObject({
  url: z.url(),
  redirectHosts: z.array(text(253)).min(1).max(5),
})
export const datasetCreateSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('source'),
    metadata: sourceMetadataSchema,
  }),
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('record'),
    metadata: registryDraftSchema,
  }),
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('url'),
    metadata: urlDraftSchema,
  }),
])
export const datasetEditSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  metadata: z.union([
    sourceMetadataSchema,
    registryDraftSchema,
    urlDraftSchema,
  ]),
})
export const datasetReviewSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(['approve', 'reject', 'renew', 'archive', 'revoke']),
  acknowledgeWarnings: z.boolean().default(false),
  reason: z.string().max(1_000).default(''),
})
export const datasetIntakeSchema = z.strictObject({
  requestId: z.uuid(),
  sourceId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  approvedUrlId: z.uuid().optional(),
})
export const datasetJobMutationSchema = z.strictObject({ requestId: z.uuid() })
export const datasetBuildSchema = z.strictObject({
  requestId: z.uuid(),
  expectedEpoch: z.number().int().nonnegative(),
  sourceVersionIds: uuidList(100),
  campaignVersionIds: uuidList(100),
  warningVersionIds: uuidList(100),
})
export const datasetPublishSchema = z.strictObject({
  requestId: z.uuid(),
  expectedEpoch: z.number().int().nonnegative(),
  confirmation: z.literal('PUBLISH'),
})
export const datasetListSchema = z.strictObject({
  kind: z.enum(['source', 'record', 'url']).optional(),
  cursor: z.uuid().optional(),
  status: z
    .enum(['draft', 'awaiting_review', 'approved', 'rejected', 'archived'])
    .optional(),
  disasterId: z.uuid().optional(),
})
export const datasetItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['source', 'record', 'url']),
  revision: z.number().int().positive(),
  status: z.enum([
    'draft',
    'awaiting_review',
    'approved',
    'rejected',
    'archived',
  ]),
  metadata: z.union([
    sourceMetadataSchema,
    registryDraftSchema,
    urlDraftSchema,
  ]),
  artifactId: z.uuid().nullable(),
  approvedVersionId: z.uuid().nullable(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  updatedAt: z.iso.datetime({ offset: true }),
})
export type DatasetItem = z.infer<typeof datasetItemSchema>
export const datasetHistorySchema = z
  .array(
    z.object({
      item: datasetItemSchema,
      actorId: z.uuid(),
      reason: z.string().max(1000),
      occurredAt: z.iso.datetime({ offset: true }),
    }),
  )
  .max(25)
export type DatasetHistoryEntry = z.infer<typeof datasetHistorySchema>[number]
export const datasetJobSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['intake', 'build']),
  itemId: z.uuid().nullable(),
  status: z.enum([
    'queued',
    'extracting',
    'awaiting_review',
    'embedding',
    'validating',
    'ready',
    'retryable_failed',
    'failed',
    'cancelled',
    'published',
  ]),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  errorCode: z.string().max(50).nullable(),
  retryAt: z.iso.datetime({ offset: true }).nullable(),
  targetReleaseId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  sourceVersionIds: uuidList(100).default([]),
  campaignVersionIds: uuidList(100).default([]),
  warningVersionIds: uuidList(100).default([]),
})
export type DatasetJob = z.infer<typeof datasetJobSchema>
export const datasetListResponseSchema = z.object({
  items: z.array(datasetItemSchema).max(25),
  nextCursor: z.uuid().nullable(),
})
export const datasetCapabilitiesSchema = z.object({
  schema: z.boolean(),
  storage: z.boolean(),
  embedding: z.boolean(),
  epoch: z.number().int().nonnegative().nullable(),
  activeReleaseId: z.uuid().nullable(),
  message: z.string().max(1000),
})
export const datasetCatalogSchema = z.object({
  disasters: z
    .array(z.object({ id: z.uuid(), name: text(200), slug: text(100) }))
    .max(100),
  sources: z
    .array(
      z.object({
        id: z.uuid(),
        sourceId: z.uuid(),
        title: text(500),
        disasterIds: uuidList(2),
        authority: z.enum(['primary', 'warning', 'context']),
      }),
    )
    .max(300),
  campaigns: uuidList(100),
  warnings: uuidList(100),
  activeSources: uuidList(100),
  records: z
    .array(
      z.object({
        id: z.uuid(),
        logicalId: z.uuid(),
        kind: z.enum(['campaign', 'warning']),
        title: text(500),
      }),
    )
    .max(200)
    .default([]),
  organizations: z.array(z.object({ id: z.uuid(), name: text(300) })).max(100),
  needs: z
    .array(z.object({ id: z.uuid(), slug: text(100), label: text(200) }))
    .max(100),
  jobs: z.array(datasetJobSchema).max(25),
})
export type DatasetCatalog = z.infer<typeof datasetCatalogSchema>
const checksum = z.string().regex(/^[a-f0-9]{64}$/)
const page = z.number().int().min(1).max(30).nullable()
const block = z.object({
  text: z.string().max(100_000),
  page,
  heading: z.string().max(500).nullable(),
})
export const datasetArtifactSchema = z.object({
  extractorVersion: text(100),
  document: z.object({
    sourceId: text(64),
    contentHash: checksum,
    title: text(500),
    language: z.string().max(30).nullable(),
    publicationDate: z.iso.date().nullable(),
    retrievedAt: z.iso.datetime({ offset: true }),
    blocks: z.array(block).max(100_000),
    warnings: z.array(z.string().max(1000)).max(100),
  }),
  preparation: z.object({
    cleanedHash: checksum,
    preprocessingVersion: text(100),
    blocks: z
      .array(
        block.extend({
          blockIndex: z.number().int().nonnegative().max(100_000),
        }),
      )
      .max(100_000),
    chunks: z
      .array(
        z.object({
          ordinal: z.number().int().nonnegative().max(2000),
          text: z.string().max(2400),
          textHash: checksum,
          page,
          heading: z.string().max(500).nullable(),
        }),
      )
      .max(2000),
    flags: z.array(z.string().max(100)).max(100),
    adapterWarnings: z.array(z.string().max(1000)).max(100),
    needsReview: z.boolean(),
  }),
  raw: z.object({
    key: text(200),
    hash: checksum,
    bytes: z.number().int().nonnegative().max(2_097_152),
    mime: z.enum([
      'text/plain',
      'text/markdown',
      'application/pdf',
      'text/html',
    ]),
    filename: text(200),
  }),
  chunks: z
    .array(
      z.object({
        id: z.uuid(),
        text: z.string().max(2400),
        locator: z.string().max(500),
      }),
    )
    .max(2000)
    .optional(),
})
