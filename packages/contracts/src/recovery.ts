import { z } from 'zod'

export const recoveryMutationSchema = z.strictObject({
  requestId: z.uuid(), expectedEpoch: z.number().int().nonnegative(),
  releaseId: z.uuid().optional(), confirmation: z.enum(['CLEAR', 'PUBLISH', 'ROLLBACK']).optional(),
})
export const recoveryJobMutationSchema = z.strictObject({ requestId: z.uuid() })
export const recoveryListQuerySchema = z.strictObject({ cursor: z.uuid().optional() })
export const recoveryJobSchema = z.object({
  id: z.uuid(), sourceReleaseId: z.uuid(), targetReleaseId: z.uuid(),
  expectedEpoch: z.number().int().nonnegative(),
  status: z.enum(['building', 'ready', 'failed', 'cancelled', 'published']),
  completed: z.number().int().nonnegative(), total: z.number().int().nonnegative().max(2000),
  registryCompleted: z.number().int().nonnegative().max(100).optional(),
  registryTotal: z.number().int().nonnegative().max(100).optional(),
  errorCode: z.string().max(80).nullable(), createdAt: z.iso.datetime({ offset: true }),
})
export const recoveryReleaseSchema = z.object({
  id: z.uuid(), status: z.enum(['building', 'ready', 'published', 'retired', 'failed', 'archived']),
  createdAt: z.iso.datetime({ offset: true }), manifestHash: z.string().length(64),
  sourceCount: z.number().int().nonnegative(), chunkCount: z.number().int().nonnegative(),
  eligible: z.boolean(),
})
export const recoveryReleasesSchema = z.object({
  releases: z.array(recoveryReleaseSchema).max(20), nextCursor: z.uuid().nullable(),
})
export const recoveryStateSchema = z.object({
  epoch: z.number().int().nonnegative(), activeReleaseId: z.uuid().nullable(),
  jobs: z.array(recoveryJobSchema).max(10),
  history: z.array(z.object({
    action: z.enum(['clear', 'reload', 'publish', 'rollback', 'cancel']),
    actorId: z.uuid(), releaseId: z.uuid().nullable(),
    previousEpoch: z.number().int().nonnegative(), epoch: z.number().int().nonnegative(),
    occurredAt: z.iso.datetime({ offset: true }),
  })).max(20),
})
export const recoveryResultSchema = z.object({
  epoch: z.number().int().nonnegative(), activeReleaseId: z.uuid().nullable(),
  job: recoveryJobSchema.optional(),
})
export type RecoveryJob = z.infer<typeof recoveryJobSchema>
export type RecoveryState = z.infer<typeof recoveryStateSchema>
export type RecoveryReleases = z.infer<typeof recoveryReleasesSchema>
