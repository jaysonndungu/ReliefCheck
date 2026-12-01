import { Router } from 'express'
import { CHANNELS_COMPARE_PATH, CHANNELS_PATH, comparisonQuerySchema, comparisonRequestSchema } from '@reliefcheck/contracts'
import { sendError } from '../http/errors.js'
import { compareChannels, listComparisonChannels, type ComparisonRepository } from '../services/registry/compareChannels.js'

export function channelsRouter(repository: ComparisonRepository | null): Router {
  const router = Router()
  router.get(CHANNELS_PATH, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const parsed = comparisonQuerySchema.safeParse(request.query)
    if (!parsed.success) { sendError(response, 400, 'BAD_REQUEST', 'Invalid channel filters.', false); return }
    if (!repository) { sendError(response, 503, 'CHANNEL_COMPARISON_UNAVAILABLE', 'Reviewed channel comparisons are not configured.', true); return }
    try {
      const result = await listComparisonChannels(repository, parsed.data)
      if (result.kind === 'unavailable') sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
      else if (result.kind === 'ok') response.json(result.response)
    } catch { sendError(response, 503, 'CHANNEL_COMPARISON_UNAVAILABLE', 'Reviewed channel comparisons are temporarily unavailable.', true) }
  })
  router.post(CHANNELS_COMPARE_PATH, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const parsed = comparisonRequestSchema.safeParse(request.body)
    if (!parsed.success) { sendError(response, 400, 'BAD_REQUEST', 'Select 2–4 campaign versions to compare.', false); return }
    if (!repository) { sendError(response, 503, 'CHANNEL_COMPARISON_UNAVAILABLE', 'Reviewed channel comparisons are not configured.', true); return }
    try {
      const result = await compareChannels(repository, parsed.data)
      if (result.kind === 'unavailable') sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
      else if (result.kind === 'invalid') sendError(response, 422, result.code, 'The selected channels cannot be compared.', false)
      else response.json(result.response)
    } catch { sendError(response, 503, 'CHANNEL_COMPARISON_UNAVAILABLE', 'Reviewed channel comparisons are temporarily unavailable.', true) }
  })
  return router
}
