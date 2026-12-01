import { Router, json, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  recoveryMutationSchema, recoveryJobMutationSchema, recoveryListQuerySchema,
  recoveryStateSchema, recoveryReleasesSchema, recoveryJobSchema, recoveryResultSchema,
} from '@reliefcheck/contracts'
import type { RecoveryAction, RecoveryRepository } from '../db/recovery.js'
import { requireStaff, type StaffAuthDeps, type StaffIdentity } from '../middleware/staffAuth.js'
import { sendError } from '../http/errors.js'

const ERRORS: Record<string, [number, string, boolean]> = {
  FORBIDDEN: [403, 'This account cannot manage recovery.', false],
  NOT_FOUND: [404, 'This recovery job was not found.', false],
  KB_CHANGED: [409, 'Published evidence changed. Refresh and start a new reload against the current epoch.', true],
  REQUEST_CONFLICT: [409, 'This request ID has already been used for another action.', false],
  RECOVERY_BUSY: [409, 'Finish or cancel the existing recovery build first.', true],
  JOB_BUSY: [409, 'Another request is advancing this job. Retry after its lease expires.', true],
  LEASE_EXPIRED: [409, 'The recovery lease expired. Resume the job.', true],
  JOB_NOT_CANCELLABLE: [409, 'This job can no longer be cancelled.', false],
  RELEASE_INCOMPLETE: [422, 'This release is incomplete, incompatible, or not ready for this action.', false],
  CONFIRMATION_REQUIRED: [400, 'Type the required confirmation to continue.', false],
}

export function recoveryRouter(auth: StaffAuthDeps | null, repository: RecoveryRepository | null): Router {
  const router = Router()
  // Apply only to US11 endpoints; existing admin stories retain their own handlers.
  const run = (action: RecoveryAction, schema: z.ZodType, input: (req: Request) => unknown) =>
    [requireStaff(auth, ['admin']), async (request: Request, response: Response) => {
      const parsed = schema.safeParse(input(request))
      if (!parsed.success) {
        sendError(response, 400, 'INVALID_RECOVERY_INPUT', 'Check the recovery request fields and confirmation.', false)
        return
      }
      if (!repository) {
        sendError(response, 503, 'RECOVERY_UNAVAILABLE', 'Knowledge-base recovery needs a configured database.', false)
        return
      }
      try {
        const actor = (response.locals.staff as StaffIdentity).userId
        const result = await repository.execute(action, actor, parsed.data as Record<string, unknown>)
        const output = action === 'state' ? recoveryStateSchema : action === 'releases' ? recoveryReleasesSchema
          : action === 'job' ? recoveryJobSchema : recoveryResultSchema
        response.json(output.parse(result))
      } catch (error) {
        const known = typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0011'
          && 'message' in error && typeof error.message === 'string' ? error.message : ''
        const detail = ERRORS[known]
        if (detail) sendError(response, detail[0], known, detail[1], detail[2])
        else sendError(response, 503, 'RECOVERY_UNAVAILABLE', 'Recovery is temporarily unavailable. Refresh status before retrying.', true)
      }
    }] as const

  router.get('/admin/kb', ...run('state', z.strictObject({}), () => ({})))
  router.get('/admin/releases', ...run('releases', recoveryListQuerySchema, req => req.query))
  router.get('/admin/jobs/:id', ...run('job', z.strictObject({ jobId: z.uuid() }), req => ({ jobId: req.params.id })))
  for (const action of ['clear', 'reload', 'rollback'] as const) {
    const schema = recoveryMutationSchema.superRefine((value, ctx) => {
      if (action !== 'clear' && !value.releaseId) ctx.addIssue({ code: 'custom', message: 'Select a release' })
      if (action !== 'reload' && value.confirmation !== action.toUpperCase()) ctx.addIssue({ code: 'custom', message: 'Confirm the action' })
    })
    router.post(`/admin/kb/${action}`, json({ limit: '4kb' }), ...run(action, schema, req => req.body))
  }
  router.post('/admin/releases/:id/publish', json({ limit: '4kb' }), ...run('publish',
    recoveryMutationSchema.extend({ releaseId: z.uuid(), confirmation: z.literal('PUBLISH') }),
    req => ({ ...req.body, releaseId: req.params.id })))
  for (const action of ['advance', 'cancel'] as const) {
    router.post(`/admin/jobs/:id/${action}`, json({ limit: '4kb' }), ...run(action,
      recoveryJobMutationSchema.extend({ jobId: z.uuid() }), req => ({ ...req.body, jobId: req.params.id })))
  }
  return router
}
