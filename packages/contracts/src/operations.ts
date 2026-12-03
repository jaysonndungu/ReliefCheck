import { z } from 'zod'

export const ADMIN_OPERATIONS_PATH = '/admin/operations'
export const ADMIN_MAINTENANCE_PATH = '/admin/maintenance'
export const ADMIN_ARCHIVE_PATH = '/admin/releases/archive'
export const archiveRequestSchema = z.strictObject({ requestId: z.uuid(), expectedEpoch: z.number().int().nonnegative(), confirmation: z.literal('ARCHIVE') })
export const maintenanceRequestSchema = z.strictObject({ requestId: z.uuid() })
export const operationsStatusSchema = z.object({
  lastMaintenanceAt: z.iso.datetime({ offset: true }).nullable(),
  overdue: z.boolean(),
  databaseBytes: z.number().nonnegative(),
  storageBytes: z.number().nonnegative().nullable(),
  capacityWarning: z.boolean(),
  capacityBlocked: z.boolean(),
  activeProviderCalls: z.number().int().nonnegative(),
  quotas: z.array(z.object({ key: z.string().max(180), used: z.number().nonnegative(), resetAt: z.iso.datetime({ offset: true }) })).max(100),
  cooldowns: z.array(z.object({ model: z.string().max(100), until: z.iso.datetime({ offset: true }) })).max(10),
})
export type OperationsStatus = z.infer<typeof operationsStatusSchema>
export const maintenanceResponseSchema = z.object({
  deletedLogs: z.number().int().nonnegative(),
  deletedAudit: z.number().int().nonnegative(),
  more: z.boolean(),
  status: operationsStatusSchema,
})
export const archiveResponseSchema = z.object({ archivedReleaseIds: z.array(z.uuid()).max(5), deletedEmbeddings: z.number().int().nonnegative().max(500), status: operationsStatusSchema })
