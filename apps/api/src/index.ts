import { fileURLToPath } from 'node:url'
import { createApp } from './application.js'
import { loadConfig } from './config/env.js'
import { createPool } from './db/pool.js'
import { createPgRecovery } from './db/recovery.js'
import { createPublishedCorpus } from './db/publishedCorpus.js'
import { createPgReadinessProbe } from './routes/health.js'
import { createJwtVerifier, createPgStaffRoleRepository } from './middleware/staffAuth.js'
import { createGeminiClient } from './adapters/gemini/geminiClient.js'
import { createPgRequestEventSink } from './db/requestEvents.js'
import { createPgRequestMetrics } from './db/requestMetrics.js'
import { createPgRequestLogs } from './db/requestLogs.js'
import { createRequestTelemetry } from './services/observability/requestTelemetry.js'
import { DatasetService, createPgDataset } from './services/dataset/datasetService.js'
import { createSnapshotStorage } from './services/dataset/storage.js'
import { createPgOperations, createProviderAdmission } from './services/operations.js'

const config = loadConfig()
const pool = config.database ? createPool(config.database) : null
const operations = pool ? createPgOperations(pool) : null
const providerAdmission = operations && config.quotas ? createProviderAdmission(operations, config.quotas) : null
const gemini = config.gemini && providerAdmission ? createGeminiClient(config.gemini, providerAdmission) : null
const corpus = pool ? createPublishedCorpus(pool) : null
const telemetry = pool ? createRequestTelemetry(createPgRequestEventSink(pool)) : null

const app = createApp({
  operations,
  admission: { secret: config.sessionSecret, trustClientIp: config.trustedProxies.length > 0 },
  publicOrigin: config.publicOrigin,
  trustedProxies: config.trustedProxies,
  dataset: pool ? new DatasetService(createPgDataset(pool),createSnapshotStorage(process.env),gemini?.embedDocument ?? null, undefined, operations) : null,
  recovery: pool ? createPgRecovery(pool) : null,
  readiness: pool ? createPgReadinessProbe(pool) : null,
  staffAuth:
    pool && config.staffAuth
      ? { verifyToken: createJwtVerifier(config.staffAuth), roles: createPgStaffRoleRepository(pool) }
      : null,
  sourceEvidence: corpus?.sourceEvidence ?? null,
  comparison: corpus?.comparison ?? null,
  listDisasters: corpus?.listDisasters ?? null,
  appealRegistry: corpus?.appealRegistry ?? null,
  chat: corpus ? {
    retrieval: corpus.retrieval,
      appealRegistry: corpus.appealRegistry,
      comparison: corpus.comparison,
    embedder: gemini?.embedder ?? null,
    generator: gemini?.generator ?? null,
  } : null,
  telemetry,
  requestMetrics: pool ? createPgRequestMetrics(pool) : null,
  requestLogs: pool ? createPgRequestLogs(pool) : null,
  webDist: fileURLToPath(new URL('../../web/dist/', import.meta.url)),
  approvedSourceHosts: config.approvedSourceHosts,
})

if (!config.database) console.log('DATABASE_URL not set: readiness will report DATABASE_UNCONFIGURED and requests are not recorded.')
if (!config.gemini) console.log('GEMINI_API_KEY not set: chat will return excerpts only, with no generated answers.')
if (config.gemini && !providerAdmission) console.log('Provider calls disabled: configure database-backed admission and all six verified quota limits.')
if (!config.staffAuth) console.log('Supabase Auth not configured: staff routes return 503 AUTH_UNCONFIGURED.')

const server = app.listen(config.port, () => {
  console.log(`ReliefCheck API listening on port ${config.port}`)
})

function shutdown() {
  server.close(() => {
    if (!pool) process.exit(0)
    void (telemetry?.flush() ?? Promise.resolve()).then(() => pool.end()).finally(() => process.exit(0))
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
