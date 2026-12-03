import { z } from 'zod'
import type { QuotaConfig } from '../services/operations.js'

const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional()

const optionalUrl = optionalString.pipe(z.url().optional())

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: optionalString,
  /** Optional PEM CA bundle for the database TLS chain (for example the Supabase pooler CA). */
  DATABASE_CA_CERT: optionalString,
  SUPABASE_AUTH_ISSUER: optionalUrl,
  SUPABASE_AUTH_JWKS_URL: optionalUrl,
  /** US03: server-only Gemini Developer API key. Never exposed to the browser bundle. */
  GEMINI_API_KEY: optionalString,
  GEMINI_GENERATION_MODEL: optionalString,
  GEMINI_EMBEDDING_MODEL: optionalString,
  APPROVED_SOURCE_HOSTS: optionalString,
  PUBLIC_ORIGIN: optionalUrl,
  SESSION_HMAC_SECRET: optionalString,
  TRUSTED_PROXY_CIDRS: optionalString,
  QUOTA_GENERATION_RPM: optionalString,
  QUOTA_GENERATION_TPM: optionalString,
  QUOTA_GENERATION_RPD: optionalString,
  QUOTA_EMBEDDING_RPM: optionalString,
  QUOTA_EMBEDDING_TPM: optionalString,
  QUOTA_EMBEDDING_RPD: optionalString,
})

export type GeminiConfig = { apiKey: string; generationModel: string; embeddingModel: string }

export type ServerConfig = {
  port: number
  database: { url: string; caCert: string | undefined } | null
  staffAuth: { issuer: string; jwksUrl: URL; audience: string } | null
  /** null when no key is set: chat degrades to excerpts and makes no provider calls. */
  gemini: GeminiConfig | null
  approvedSourceHosts: ReadonlySet<string>
  publicOrigin: string | null
  sessionSecret: string | null
  trustedProxies: string[]
  quotas: QuotaConfig | null
}

/**
 * Parses server-only configuration. Optional integrations stay disabled when unset so the
 * local starter runs without an .env; the features that need them fail closed (ai.md §15.11).
 * Values are never echoed back in errors.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')
    throw new Error(`Invalid server configuration: ${fields}`)
  }
  const values = parsed.data
  const limitNames = ['QUOTA_GENERATION_RPM','QUOTA_GENERATION_TPM','QUOTA_GENERATION_RPD','QUOTA_EMBEDDING_RPM','QUOTA_EMBEDDING_TPM','QUOTA_EMBEDDING_RPD'] as const
  const configuredLimits = limitNames.map(name => values[name])
  if (configuredLimits.some(Boolean) && !configuredLimits.every(value => value && /^\d+$/.test(value) && Number(value) >= 2 && Number.isSafeInteger(Number(value)))) {
    throw new Error('Invalid server configuration: configure all six positive QUOTA limits, each at least 2.')
  }
  if (values.SESSION_HMAC_SECRET && values.SESSION_HMAC_SECRET.length < 32) throw new Error('Invalid server configuration: SESSION_HMAC_SECRET must have at least 32 characters.')
  if (values.PUBLIC_ORIGIN && new URL(values.PUBLIC_ORIGIN).origin !== values.PUBLIC_ORIGIN) throw new Error('Invalid server configuration: PUBLIC_ORIGIN must be an exact origin without a path.')
  const quotas: QuotaConfig | null = configuredLimits.every(Boolean) ? {
    generation: { rpm: Number(values.QUOTA_GENERATION_RPM), tpm: Number(values.QUOTA_GENERATION_TPM), rpd: Number(values.QUOTA_GENERATION_RPD) },
    embedding: { rpm: Number(values.QUOTA_EMBEDDING_RPM), tpm: Number(values.QUOTA_EMBEDDING_TPM), rpd: Number(values.QUOTA_EMBEDDING_RPD) },
  } : null

  const issuer = values.SUPABASE_AUTH_ISSUER
  const jwksUrl = values.SUPABASE_AUTH_JWKS_URL
  if (Boolean(issuer) !== Boolean(jwksUrl)) {
    throw new Error(
      'Invalid server configuration: set both SUPABASE_AUTH_ISSUER and SUPABASE_AUTH_JWKS_URL, or neither.',
    )
  }
  if (jwksUrl && !jwksUrl.startsWith('https://')) {
    throw new Error('Invalid server configuration: SUPABASE_AUTH_JWKS_URL must use https.')
  }

  // Models are explicit configuration; never silently fall back to another model (ai.md §2).
  const gemini = values.GEMINI_API_KEY
    ? {
        apiKey: values.GEMINI_API_KEY,
        generationModel: values.GEMINI_GENERATION_MODEL ?? '',
        embeddingModel: values.GEMINI_EMBEDDING_MODEL ?? '',
      }
    : null
  if (gemini && (!gemini.generationModel || !gemini.embeddingModel)) {
    throw new Error(
      'Invalid server configuration: set GEMINI_GENERATION_MODEL and GEMINI_EMBEDDING_MODEL with GEMINI_API_KEY.',
    )
  }

  return {
    port: values.PORT,
    gemini,
    quotas,
    publicOrigin: values.PUBLIC_ORIGIN ?? null,
    sessionSecret: values.SESSION_HMAC_SECRET ?? null,
    trustedProxies: (values.TRUSTED_PROXY_CIDRS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    approvedSourceHosts: new Set((values.APPROVED_SOURCE_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase().replace(/\.$/u, '')).filter(Boolean)),
    database: values.DATABASE_URL
      ? { url: values.DATABASE_URL, caCert: values.DATABASE_CA_CERT }
      : null,
    staffAuth:
      issuer && jwksUrl ? { issuer, jwksUrl: new URL(jwksUrl), audience: 'authenticated' } : null,
  }
}
