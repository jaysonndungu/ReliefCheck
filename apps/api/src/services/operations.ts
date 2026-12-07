import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { ProviderError, type ProviderErrorDetail, type ProviderFailure } from './generation/provider.js'
import type { ValidationCode } from './generation/outputValidator.js'

export type OperationsRepository = { command(operation: string, actor: string | null, data?: Record<string, unknown>): Promise<unknown> }
export function createPgOperations(pool: Pick<pg.Pool, 'query'>): OperationsRepository {
  return { async command(operation, actor, data = {}) {
    const { rows } = await pool.query('SELECT relief.operations_command($1,$2,$3::jsonb) AS result', [operation, actor, JSON.stringify(data)])
    return rows[0]?.result
  } }
}
export type ModelLimits = { rpm: number; tpm: number; rpd: number }
export type QuotaConfig = { generation: ModelLimits; embedding: ModelLimits }
export type ProviderAdmission = {
  reserve(model: string, operation: 'generation' | 'embedding', units: number, priority: 'interactive' | 'ingestion'): Promise<string>
  release(token: string): Promise<void>
  cooldown(model: string, seconds: number): Promise<void>
}
export type AdmissionResult = { ok: boolean; code?: string; retryAfter?: number }
/**
 * Why a request returned without a generated answer. Telemetry writes `GENERATION_<CODE>`.
 * Skips are deliberate (no provider call was due); failures are provider or validation outcomes.
 */
export type GenerationSkip = 'evidence_only' | 'not_configured' | 'ineligible' | 'model_insufficient'
export type GenerationFailureCode =
  | ProviderFailure
  | `${ProviderFailure}_${ProviderErrorDetail}`
  | `validation_${ValidationCode}`
  | GenerationSkip
export type RequestProviderContext = { usage: Record<string, number>; generationFailure?: GenerationFailureCode }
export const providerContext = new AsyncLocalStorage<RequestProviderContext>()
/** Only bounded categories cross into telemetry, never SDK errors or model output. */
export function recordGenerationFailure(failure: GenerationFailureCode) {
  const context = providerContext.getStore()
  if (context) context.generationFailure = failure
}
export function recordProviderUsage(usage: Record<string, number>) {
  const context = providerContext.getStore()
  if (context) for (const [key, value] of Object.entries(usage)) {
    if (Number.isFinite(value) && value >= 0) context.usage[key] = (context.usage[key] ?? 0) + value
  }
}

export function bucket(key: string, units: number, limit: number, windowMs: number, now = Date.now()) {
  const start = Math.floor(now / windowMs) * windowMs
  // Retain two adjacent windows and sum them at admission. This conservatively bounds
  // every rolling window, including bursts around minute/day boundaries.
  return { key: `${key}:${start}`, prefix: `${key}:`, units, limit, resetAt: new Date(start + 2 * windowMs).toISOString() }
}
export function createProviderAdmission(repository: OperationsRepository, config: QuotaConfig): ProviderAdmission {
  return {
    async reserve(model, operation, units, priority) {
      const limits = config[operation]
      const token = randomUUID()
      const result = await repository.command('provider_reserve', null, {
        token, model, priority, buckets: [
          bucket(`provider:${model}:rpm`, 1, Math.floor(limits.rpm * .8), 60_000),
          bucket(`provider:${model}:tpm`, units, Math.floor(limits.tpm * .8), 60_000),
          bucket(`provider:${model}:rpd`, 1, Math.floor(limits.rpd * .8), 86_400_000),
        ],
      }) as AdmissionResult
      if (!result.ok) throw new ProviderError(result.code === 'busy' ? 'busy' : 'quota', result.retryAfter)
      return token
    },
    async release(token) { await repository.command('provider_release', null, { token }) },
    async cooldown(model, seconds) { await repository.command('provider_cooldown', null, { model, seconds }) },
  }
}
