import { Router } from 'express'
import { ADMIN_OPERATIONS_PATH, ADMIN_MAINTENANCE_PATH, ADMIN_ARCHIVE_PATH, archiveRequestSchema, archiveResponseSchema, maintenanceRequestSchema, maintenanceResponseSchema, operationsStatusSchema } from '@reliefcheck/contracts'
import { requireStaff, type StaffAuthDeps, type StaffIdentity } from '../middleware/staffAuth.js'
import { sendError } from '../http/errors.js'
import type { OperationsRepository } from '../services/operations.js'

export function operationsRouter(auth: StaffAuthDeps | null, repository: OperationsRepository | null) {
  const router = Router()
  router.use([ADMIN_OPERATIONS_PATH, ADMIN_MAINTENANCE_PATH, ADMIN_ARCHIVE_PATH], requireStaff(auth, ['admin']), (_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store')
    if (!repository) { sendError(response, 503, 'OPERATIONS_UNAVAILABLE', 'Operational controls need a configured database and migration 0009.', true); return }
    next()
  })
  router.post(ADMIN_ARCHIVE_PATH, async (request,response) => {
    const parsed=archiveRequestSchema.safeParse(request.body)
    if(!parsed.success){sendError(response,400,'INVALID_ARCHIVE_INPUT','Provide the current epoch and ARCHIVE confirmation.',false);return}
    try {
      response.json(archiveResponseSchema.parse(await repository!.command('archive',(response.locals.staff as StaffIdentity).userId,parsed.data)))
    }catch(error){
      const changed=error instanceof Error && error.message==='KB_CHANGED'
      sendError(response,changed?409:503,changed?'KB_CHANGED':'ARCHIVE_UNAVAILABLE',changed?'Refresh recovery state before archiving.':'Archiving could not be confirmed. Retry the same operation.',true)
    }
  })
  router.get(ADMIN_OPERATIONS_PATH, async (_request, response) => {
    try {
      const actor = (response.locals.staff as StaffIdentity).userId
      response.json(operationsStatusSchema.parse(await repository!.command('status', actor)))
    } catch { sendError(response, 503, 'OPERATIONS_UNAVAILABLE', 'Operational status is temporarily unavailable.', true) }
  })
  router.post(ADMIN_MAINTENANCE_PATH, async (request, response) => {
    const parsed = maintenanceRequestSchema.safeParse(request.body)
    if (!parsed.success) { sendError(response, 400, 'INVALID_MAINTENANCE_INPUT', 'Provide a maintenance request UUID.', false); return }
    try {
      response.json(maintenanceResponseSchema.parse(await repository!.command('maintain', (response.locals.staff as StaffIdentity).userId, parsed.data)))
    } catch { sendError(response, 503, 'MAINTENANCE_UNAVAILABLE', 'Maintenance could not be confirmed. Retry the same operation.', true) }
  })
  return router
}
