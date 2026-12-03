import { Router, raw, type Request } from 'express'
import { z } from 'zod'
import {
  DATASET_PATH,
  datasetCreateSchema,
  datasetEditSchema,
  datasetReviewSchema,
  datasetIntakeSchema,
  datasetJobMutationSchema,
  datasetBuildSchema,
  datasetPublishSchema,
  datasetListSchema,
  datasetCapabilitiesSchema,
  datasetCatalogSchema,
  datasetListResponseSchema,
  datasetItemSchema,
  datasetJobSchema,
  datasetArtifactSchema,
  datasetHistorySchema,
  urlDraftSchema,
} from '@reliefcheck/contracts'
import {
  requireStaff,
  type StaffAuthDeps,
  type StaffIdentity,
} from '../middleware/staffAuth.js'
import { sendError } from '../http/errors.js'
import type { DatasetService } from '../services/dataset/datasetService.js'
import { approvedHttps } from '../services/dataset/safeFetch.js'

const conflicts = new Set([
  'KB_CHANGED',
  'REVISION_CHANGED',
  'REQUEST_CONFLICT',
  'JOB_BUSY',
  'BUILD_BUSY',
  'LEASE_EXPIRED',
  'RETRY_LATER',
  'INVALID_STATE',
  'URL_APPROVAL_CHANGED',
])
const invalid = new Set([
  'URL_NOT_ALLOWED',
  'URL_NOT_APPROVED',
  'REGISTRY_TARGET_INVALID',
  'REGISTRY_EVIDENCE_INVALID',
  'RELEASE_INCOMPLETE',
  'UNAPPROVED_SOURCE',
  'DUPLICATE_SOURCE_VERSION',
  'DATASET_CAPACITY',
  'REVIEW_WARNINGS',
  'ARTIFACT_UNAVAILABLE',
  'UNSUPPORTED_CONTENT',
  'FILE_TOO_LARGE',
])
const guidance: Record<string, string> = {
  KB_CHANGED:
    'The published corpus changed. Cancel this build, refresh, and build against the new release.',
  REVISION_CHANGED:
    'This draft changed. Reopen it and review the current revision before saving.',
  BUILD_BUSY:
    'Another build owns the staging slot. Resume or cancel it before starting another.',
  JOB_BUSY:
    'This job is already advancing. Refresh status; an interrupted worker’s lease expires after one minute.',
  LEASE_EXPIRED:
    'This worker lost its lease. Refresh the job and resume its saved progress.',
  REGISTRY_EVIDENCE_INVALID:
    'Check each material field’s approved, same-disaster evidence and include its source version in the release.',
  REGISTRY_TARGET_INVALID:
    'Check the reviewed destination, scope, future expiry, and date range. Shared platforms require exact URLs.',
  DATASET_CAPACITY:
    'Check operational storage capacity and usage availability. A build also needs 2–100 sources, at most 100 registry versions, and at most 2,000 passages.',
  ARTIFACT_UNAVAILABLE:
    'The original or extracted artifact is unavailable. Re-upload the source or use retained text where explicitly shown.',
  URL_NOT_APPROVED:
    'An administrator must approve this exact webpage URL before intake.',
  URL_APPROVAL_CHANGED:
    'The webpage permission changed. Refresh and queue a newly approved fetch.',
  FORBIDDEN:
    'Your enabled staff role cannot perform this action. URL permissions and publication require an administrator.',
}
export function datasetRouter(
  auth: StaffAuthDeps | null,
  service: DatasetService | null,
) {
  const router = Router()
  router.use(DATASET_PATH, requireStaff(auth))
  const run =
    (
      operation: string,
      schema: z.ZodType,
      input: (req: Request) => unknown,
      output?: z.ZodType,
    ) =>
    async (request: Request, response: import('express').Response) => {
      try {
        if (!service) throw new Error('DATASET_SCHEMA_UNAVAILABLE')
        const parsed = schema.safeParse(input(request))
        if (!parsed.success) {
          sendError(
            response,
            400,
            'BAD_REQUEST',
            'Check the fields and retry.',
            false,
          )
          return
        }
        const actor = (response.locals.staff as StaffIdentity).userId
        const data = parsed.data as Record<string, unknown>
        if (operation === 'create' || operation === 'edit') {
          const url = urlDraftSchema.safeParse(data.metadata)
          if (url.success) {
            const target = approvedHttps(url.data.url)
            if (!url.data.redirectHosts.includes(target.hostname))
              throw new Error('URL_NOT_ALLOWED')
            for (const host of url.data.redirectHosts) {
              if (approvedHttps(`https://${host}`).hostname !== host)
                throw new Error('URL_NOT_ALLOWED')
            }
          }
        }
        let result: unknown
        if (operation === 'capabilities')
          result = await service.capabilities(actor)
        else if (operation === 'advance')
          result = await service.advance(
            actor,
            String(data.id),
            String(data.requestId),
          )
        else if (operation === 'upload') {
          const filename = decodeURIComponent(
            request.get('x-filename') ?? 'document.txt',
          )
          const mime = filename.toLowerCase().endsWith('.pdf')
            ? 'application/pdf'
            : /\.md$/i.test(filename)
              ? 'text/markdown'
              : /\.txt$/i.test(filename)
                ? 'text/plain'
                : ''
          result = await service.intake(actor, data, {
            bytes: request.body as Buffer,
            filename,
            mime,
          })
        } else if (operation === 'intake')
          result = await service.intake(actor, data)
        else if (operation === 'original') {
          const bytes = await service.original(actor, String(data.id))
          response.setHeader('Content-Type', 'application/octet-stream')
          response.setHeader(
            'Content-Disposition',
            'attachment; filename="source-snapshot.bin"',
          )
          response.send(Buffer.from(bytes))
          return
        } else result = await service.call(operation, actor, data)
        response.json(output ? output.parse(result) : result)
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        const code =
          conflicts.has(message) ||
          invalid.has(message) ||
          [
            'FORBIDDEN',
            'NOT_FOUND',
            'STORAGE_UNAVAILABLE',
            'DATASET_SCHEMA_UNAVAILABLE',
          ].includes(message)
            ? message
            : 'DATASET_UNAVAILABLE'
        const status =
          code === 'FORBIDDEN'
            ? 403
            : code === 'NOT_FOUND'
              ? 404
              : conflicts.has(code)
                ? 409
                : invalid.has(code)
                  ? 422
                  : 503
        sendError(
          response,
          status,
          code,
          guidance[code] ??
            `${code.replaceAll('_', ' ')}. Refresh status before retrying; saved work is retained.`,
          status === 503,
        )
      }
    }
  const id = z.strictObject({ id: z.uuid() })
  const base = DATASET_PATH
  router.get(
    `${base}/capabilities`,
    run('capabilities', z.object({}), () => ({}), datasetCapabilitiesSchema),
  )
  router.get(
    `${base}/catalog`,
    run('catalog', z.object({}), () => ({}), datasetCatalogSchema),
  )
  router.get(
    `${base}/items`,
    run('list', datasetListSchema, (r) => r.query, datasetListResponseSchema),
  )
  router.post(
    `${base}/items`,
    run('create', datasetCreateSchema, (r) => r.body, datasetItemSchema),
  )
  router.get(
    `${base}/items/:id`,
    run('get', id, (r) => r.params, datasetItemSchema),
  )
  router.post(
    `${base}/items/:id/edit`,
    run(
      'edit',
      datasetEditSchema.extend({ id: z.uuid() }),
      (r) => ({ ...r.body, id: r.params.id }),
      datasetItemSchema,
    ),
  )
  router.post(
    `${base}/items/:id/review`,
    run(
      'review',
      datasetReviewSchema.extend({ id: z.uuid() }),
      (r) => ({ ...r.body, id: r.params.id }),
      datasetItemSchema,
    ),
  )
  router.get(
    `${base}/items/:id/artifact`,
    run('artifact', id, (r) => r.params, datasetArtifactSchema),
  )
  router.get(
    `${base}/items/:id/history`,
    run('history', id, (r) => r.params, datasetHistorySchema),
  )
  router.get(
    `${base}/items/:id/original`,
    run('original', id, (r) => r.params),
  )
  router.get(
    `${base}/evidence/:id`,
    run(
      'evidence',
      id,
      (r) => r.params,
      z
        .array(
          z.object({
            id: z.uuid(),
            text: z.string().max(2400),
            locator: z.string().max(500),
          }),
        )
        .max(2000),
    ),
  )
  router.post(
    `${base}/intakes`,
    run('intake', datasetIntakeSchema, (r) => r.body, datasetJobSchema),
  )
  router.post(
    `${base}/uploads`,
    raw({ type: 'application/octet-stream', limit: '2mb' }),
    run(
      'upload',
      datasetIntakeSchema,
      (r) => ({
        requestId: r.get('x-operation-id'),
        sourceId: r.get('x-source-id'),
        expectedRevision: Number(r.get('x-revision')),
      }),
      datasetJobSchema,
    ),
  )
  router.post(
    `${base}/builds`,
    run('build', datasetBuildSchema, (r) => r.body, datasetJobSchema),
  )
  router.get(
    `${base}/jobs/:id`,
    run('job', id, (r) => r.params, datasetJobSchema),
  )
  for (const operation of ['advance', 'cancel'] as const)
    router.post(
      `${base}/jobs/:id/${operation}`,
      run(
        operation,
        datasetJobMutationSchema.extend({ id: z.uuid() }),
        (r) => ({ ...r.body, id: r.params.id }),
        datasetJobSchema,
      ),
    )
  router.post(
    `${base}/jobs/:id/publish`,
    run(
      'publish',
      datasetPublishSchema.extend({ id: z.uuid() }),
      (r) => ({ ...r.body, id: r.params.id }),
      datasetJobSchema,
    ),
  )
  return router
}
