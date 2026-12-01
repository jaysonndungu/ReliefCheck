import { z } from 'zod'

export const API_PREFIX = '/api/v1'
export const LIVENESS_PATH = '/health/live'
export const READINESS_PATH = '/health/ready'
export const ADMIN_ME_PATH = '/admin/me'
export const ADMIN_INGESTIONS_FILE_PATH = '/admin/ingestions/file'

export const livenessSchema = z.object({ status: z.literal('ok') })

/** Shared error envelope for every non-2xx API response (ai.md §9). */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  }),
  requestId: z.uuid(),
})
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>

export const READINESS_ERROR_CODES = [
  'DATABASE_UNCONFIGURED',
  'DATABASE_UNAVAILABLE',
  'CORPUS_UNAVAILABLE',
] as const
export type ReadinessErrorCode = (typeof READINESS_ERROR_CODES)[number]

/** 200 body of GET /health/ready. Failures use the error envelope with HTTP 503. */
export const readinessSchema = z.object({
  status: z.literal('ready'),
  checks: z.object({ database: z.literal('ok'), corpus: z.literal('ok') }),
})
export type Readiness = z.infer<typeof readinessSchema>

export const STAFF_ROLES = ['developer', 'admin'] as const
export const staffRoleSchema = z.enum(STAFF_ROLES)
export type StaffRole = z.infer<typeof staffRoleSchema>

/** 200 body of GET /admin/me: the verified staff identity (US01 protected test endpoint). */
export const adminMeSchema = z.object({
  userId: z.uuid(),
  role: staffRoleSchema,
  capabilities: z.array(z.string().min(1)).max(32),
})
export type AdminMe = z.infer<typeof adminMeSchema>

export const ingestionPreviewResponseSchema = z.object({
  sourceId: z.string().min(1),
  status: z.literal('awaiting_review'),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
  title: z.string().min(1),
  chunkCount: z.number().int().nonnegative(),
  needsReview: z.boolean(),
  flags: z.array(z.string().min(1)),
  adapterWarnings: z.array(z.string()),
  preview: z.array(z.object({
    ordinal: z.number().int().nonnegative(),
    text: z.string().min(1),
    page: z.number().int().positive().nullable(),
    heading: z.string().nullable(),
  })).max(2000),
})
export type IngestionPreviewResponse = z.infer<typeof ingestionPreviewResponseSchema>
