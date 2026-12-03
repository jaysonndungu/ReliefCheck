import { existsSync } from 'node:fs'
import { join } from 'node:path'
import express, { type Express } from 'express'
import { API_PREFIX, CORPUS_SNAPSHOT_PATH, DISASTERS_PATH, corpusSnapshotSchema, type DisastersResponse } from '@reliefcheck/contracts'
import { errorHandler, requestId, sendError } from './http/errors.js'
import { healthRouter, type ReadinessProbe } from './routes/health.js'
import { adminRouter } from './routes/admin.js'
import { sourcesRouter } from './routes/sources.js'
import { appealsRouter } from './routes/appeals.js'
import { chatRouter } from './routes/chat.js'
import { recoveryRouter } from './routes/recovery.js'
import { channelsRouter } from './routes/channels.js'
import { datasetRouter } from './routes/dataset.js'
import type { DatasetService } from './services/dataset/datasetService.js'
import type { RecoveryRepository } from './db/recovery.js'
import type { SourceEvidenceRepository } from './services/sources/sourceEvidence.js'
import type { AppealRegistryRepository } from './services/registry/reviewAppeal.js'
import type { StaffAuthDeps } from './middleware/staffAuth.js'
import type { AnswerDeps } from './services/generation/answerQuestion.js'
import type { RequestTelemetry } from './services/observability/requestTelemetry.js'
import type { RequestMetricsRepository } from './services/observability/requestMetrics.js'
import type { RequestLogsRepository } from './services/observability/requestLogs.js'
import type { ComparisonRepository } from './services/registry/compareChannels.js'
import { operationsRouter } from './routes/operations.js'
import type { OperationsRepository } from './services/operations.js'
import { publicAdmission } from './middleware/publicAdmission.js'
import { browserSecurity } from './middleware/browserSecurity.js'

export type AppDeps = {
  operations?: OperationsRepository | null
  admission?: { secret: string | null; trustClientIp: boolean }
  publicOrigin?: string | null
  trustedProxies?: string[]
  dataset?: DatasetService | null
  recovery?: RecoveryRepository | null
  listDisasters?: (() => Promise<DisastersResponse>) | null
  /** null when no database is configured: readiness reports DATABASE_UNCONFIGURED. */
  readiness: ReadinessProbe | null
  /** null when auth or the database is not configured: staff routes fail closed. */
  staffAuth: StaffAuthDeps | null
  /** Null until a reviewed published source repository is connected. */
  sourceEvidence?: SourceEvidenceRepository | null
  /** Null until Anson/Jayson's published registry is connected. */
  appealRegistry?: AppealRegistryRepository | null
  /** US03: null until the published-release retrieval repository is connected. */
  chat?: AnswerDeps | null
  /** US10: null when no database is configured; requests are then not recorded. */
  telemetry?: RequestTelemetry | null
  /** US10: null when no database is configured; /admin/metrics then returns 503. */
  requestMetrics?: RequestMetricsRepository | null
  /** US12: safe request metadata repository for the admin usage-log screen. */
  requestLogs?: RequestLogsRepository | null
  approvedSourceHosts?: ReadonlySet<string>
  /** US14: reviewed campaign registry for deterministic channel filtering/comparison. */
  comparison?: ComparisonRepository | null
  /** Built web assets directory; the UI is served only when it contains index.html. */
  webDist: string | null
}

export function createApp(deps: AppDeps): Express {
  const app = express()
  app.use(express.json({ limit: '32kb' }))
  app.disable('x-powered-by')
  app.set('trust proxy', false)
  if (deps.trustedProxies?.length) app.set('trust proxy', deps.trustedProxies)

  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Frame-Options', 'DENY')
    next()
  })
  app.use(requestId)
  app.use(browserSecurity(deps.publicOrigin ?? null))

  const processStartedAt = new Date()
  const api = express.Router()
  if (deps.telemetry) api.use(deps.telemetry.middleware)
  if (deps.admission) api.use(publicAdmission(deps.operations ?? null, deps.admission.secret, deps.admission.trustClientIp, deps.publicOrigin?.startsWith('https:')))
  api.use(operationsRouter(deps.staffAuth, deps.operations ?? null))
  api.use(healthRouter(deps.readiness))
  api.get(CORPUS_SNAPSHOT_PATH, async (_request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    if (!deps.chat) {
      sendError(response, 503, 'DATABASE_UNCONFIGURED', 'The reviewed knowledge base is not configured.', false)
      return
    }
    try {
      const snapshot = await deps.chat.retrieval.currentSnapshot()
      if (!snapshot) {
        sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
        return
      }
      response.json(corpusSnapshotSchema.parse(snapshot))
    } catch {
      sendError(response, 503, 'DATABASE_UNAVAILABLE', 'The reviewed knowledge base could not be checked.', true)
    }
  })
  api.get(DISASTERS_PATH, async (_request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    try {
      if (deps.listDisasters) {
        response.json(await deps.listDisasters())
        return
      }
    } catch {
      // The database may be temporarily unavailable or awaiting migration.
    }
    sendError(response, 503, 'DISASTERS_UNAVAILABLE', 'The disaster list is temporarily unavailable.', true)
  })
  api.use(adminRouter(deps.staffAuth, {
    repository: deps.requestMetrics ?? null,
    telemetryStatus: () => ({
      processStartedAt: deps.telemetry?.processStartedAt ?? processStartedAt,
      droppedEvents: deps.telemetry?.droppedEvents() ?? 0,
    }),
  }, { repository: deps.requestLogs ?? null }, { approvedSourceHosts: deps.approvedSourceHosts ?? new Set() }))
  api.use(recoveryRouter(deps.staffAuth, deps.recovery ?? null))
  api.use(datasetRouter(deps.staffAuth, deps.dataset ?? null))
  api.use(channelsRouter(deps.comparison ?? null))
  api.use(sourcesRouter(deps.sourceEvidence ?? null))
  api.use(appealsRouter(deps.appealRegistry ?? null))
  api.use(chatRouter(deps.chat ?? null))
  api.use((_request, response) => {
    sendError(response, 404, 'NOT_FOUND', 'API route not found.', false)
  })
  app.use(API_PREFIX, api)

  const indexPath = deps.webDist ? join(deps.webDist, 'index.html') : null
  if (deps.webDist && indexPath && existsSync(indexPath)) {
    app.use(express.static(deps.webDist, { index: false }))
    // SPA fallback so deep links such as /compare work on the hosted URL.
    app.get('/{*page}', (request, response, next) => {
      if (request.accepts('html')) {
        response.setHeader('Cache-Control', 'no-cache')
        response.sendFile(indexPath)
        return
      }
      next()
    })
  }

  app.use(errorHandler)
  return app
}
