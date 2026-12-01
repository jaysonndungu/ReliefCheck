import express, { Router } from 'express'
import { ADMIN_ME_PATH, adminMeSchema, type StaffRole } from '@reliefcheck/contracts'
import { ADMIN_INGESTIONS_FILE_PATH, ingestionPreviewResponseSchema } from '@reliefcheck/contracts'
import { requireStaff, type StaffAuthDeps, type StaffIdentity } from '../middleware/staffAuth.js'
import { sourceRecordSchema } from '../services/ingestion/manifest.js'
import { ingestSource } from '../adapters/ingestSource.js'
import { parseSingleFileMultipart } from '../adapters/multipart.js'
import { IngestionInputError, MAX_SOURCE_BYTES } from '../adapters/ingestionTypes.js'
import type { IngestionPreviewResponse } from '@reliefcheck/contracts'
import { sendError } from '../http/errors.js'
import {
  buildMetricsResponse, resolveWindow,
  type RequestMetricsRepository, type TelemetryStatus,
} from '../services/observability/requestMetrics.js'
import { ADMIN_METRICS_PATH, adminMetricsQuerySchema } from '@reliefcheck/contracts'

/** Capability names mirror the role column of the ai.md §9 route table. */
const CAPABILITIES: Record<StaffRole, string[]> = {
  developer: ['ingest', 'review', 'build_release'],
  admin: ['ingest', 'review', 'build_release', 'publish', 'kb_recovery', 'metrics', 'logs'],
}

export type AdminMetricsDeps = {
  /** null when no database is configured. */
  repository: RequestMetricsRepository | null
  telemetryStatus: () => TelemetryStatus
  now?: () => Date
}

export function adminRouter(staffAuth: StaffAuthDeps | null, metrics: AdminMetricsDeps | null = null): Router {
  const router = Router()

  // US01 protected test endpoint: proves JWT verification + role lookup end to end.
  router.get(ADMIN_ME_PATH, requireStaff(staffAuth), (_request, response) => {
    const staff = response.locals.staff as StaffIdentity
    response.json(
      adminMeSchema.parse({ userId: staff.userId, role: staff.role, capabilities: CAPABILITIES[staff.role] }),
    )
  })

  router.post(
    ADMIN_INGESTIONS_FILE_PATH,
    requireStaff(staffAuth),
    express.raw({ type: 'multipart/form-data', limit: `${MAX_SOURCE_BYTES + 256 * 1024}b` }),
    async (request, response) => {
      try {
        if (!Buffer.isBuffer(request.body)) throw new IngestionInputError('INVALID_MULTIPART', 'Use a multipart form upload.')
        const parts = parseSingleFileMultipart(request.body, request.get('content-type') ?? '')
        const sourcePart = parts.find((part) => part.name === 'source' && !part.filename)
        const filePart = parts.find((part) => part.name === 'file' && part.filename)
        if (!sourcePart || !filePart) {
          throw new IngestionInputError('INVALID_UPLOAD_FIELDS', 'Upload both a source JSON field and a file field.')
        }
        let source: unknown
        try {
          source = JSON.parse(sourcePart.data.toString('utf8'))
        } catch {
          throw new IngestionInputError('INVALID_SOURCE_METADATA', 'The source field must contain valid JSON.')
        }
        const parsedSource = sourceRecordSchema.safeParse(source)
        if (!parsedSource.success) {
          throw new IngestionInputError('INVALID_SOURCE_METADATA', 'The source metadata does not match the reviewed source contract.')
        }
        if (parsedSource.data.reference.kind !== 'file') {
          throw new IngestionInputError('INVALID_SOURCE_METADATA', 'File uploads require a file source reference.')
        }
        const result = await ingestSource({
          source: parsedSource.data,
          bytes: new Uint8Array(filePart.data),
          filename: filePart.filename ?? 'upload.txt',
          mimeType: filePart.contentType ?? 'application/octet-stream',
        })
        const body: IngestionPreviewResponse = ingestionPreviewResponseSchema.parse({
          sourceId: result.document.sourceId,
          status: 'awaiting_review',
          contentHash: result.document.contentHash,
          title: result.document.title,
          chunkCount: result.chunks.length,
          needsReview: result.preparation.needsReview,
          flags: result.preparation.flags,
          adapterWarnings: result.preparation.adapterWarnings,
          preview: result.chunks.slice(0, 2000).map((chunk) => ({
            ordinal: chunk.ordinal,
            text: chunk.text,
            page: chunk.page,
            heading: chunk.heading,
          })),
        })
        response.status(202).json(body)
      } catch (error) {
        if (error instanceof IngestionInputError) {
          sendError(response, 422, error.code, error.message, false)
          return
        }
        if (error instanceof SyntaxError || error instanceof RangeError) {
          sendError(response, 422, 'INVALID_UPLOAD', error.message, false)
          return
        }
        sendError(response, 503, 'INGESTION_UNAVAILABLE', 'The upload could not be prepared right now.', true)
      }
    },
  )

  // US10 monitoring. Admin only (ai.md §9); developers receive 403.
  router.get(ADMIN_METRICS_PATH, requireStaff(staffAuth, ['admin']), async (request, response) => {
    const query = adminMetricsQuerySchema.safeParse({
      from: typeof request.query.from === 'string' ? request.query.from : undefined,
      to: typeof request.query.to === 'string' ? request.query.to : undefined,
    })
    if (!query.success) {
      sendError(response, 400, 'INVALID_METRICS_WINDOW',
        'Use ISO 8601 timestamps with `from` before `to`, at most 14 days apart.', false)
      return
    }
    const now = metrics?.now?.() ?? new Date()
    const window = resolveWindow(query.data, now)
    if (!window.ok) {
      sendError(response, 400, 'INVALID_METRICS_WINDOW', window.message, false)
      return
    }
    if (!metrics?.repository) {
      sendError(response, 503, 'METRICS_UNAVAILABLE', 'Request metrics need a configured database.', false)
      return
    }
    try {
      response.json(await buildMetricsResponse(metrics.repository, window, metrics.telemetryStatus(), now))
    } catch {
      sendError(response, 503, 'METRICS_UNAVAILABLE', 'Request metrics are temporarily unavailable.', true)
    }
  })

  return router
}
