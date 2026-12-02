import { Router } from 'express'
import {
  CHANNELS_COMPARE_PATH,
  CHANNELS_PATH,
  comparisonQuerySchema,
  comparisonRequestSchema,
} from '@reliefcheck/contracts'
import { sendError } from '../http/errors.js'
import {
  compareChannels,
  listComparisonChannels,
  type ComparisonRepository,
} from '../services/registry/compareChannels.js'
import { RegistryError } from '../services/registry/context.js'

export function channelsRouter(repository: ComparisonRepository | null): Router {
  const router = Router()
  router.get(CHANNELS_PATH, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const parsed = comparisonQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      sendError(response, 400, 'BAD_REQUEST', 'Invalid channel filters.', false)
      return
    }
    if (!repository) {
      sendError(
        response,
        503,
        'CHANNEL_COMPARISON_UNAVAILABLE',
        'Reviewed channel comparisons are not configured.',
        true,
      )
      return
    }
    try {
      const result = await listComparisonChannels(repository, parsed.data)
      if (result.kind === 'unavailable')
        sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
      else if (result.kind === 'changed')
        sendError(response, 409, 'KB_CHANGED', 'Reviewed evidence changed. Refresh channels.', true)
      else if (result.kind === 'ok') response.json(result.response)
    } catch (error) {
      sendError(
        response,
        503,
        error instanceof RegistryError ? error.code : 'CHANNEL_COMPARISON_UNAVAILABLE',
        'Reviewed channel comparisons are unavailable. Check the selection or ask staff to review the evidence.',
        !(error instanceof RegistryError),
      )
    }
  })
  router.post(CHANNELS_COMPARE_PATH, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const parsed = comparisonRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      sendError(response, 400, 'BAD_REQUEST', 'Select 2–4 campaign versions to compare.', false)
      return
    }
    if (!repository) {
      sendError(
        response,
        503,
        'CHANNEL_COMPARISON_UNAVAILABLE',
        'Reviewed channel comparisons are not configured.',
        true,
      )
      return
    }
    try {
      const result = await compareChannels(repository, parsed.data)
      if (result.kind === 'unavailable')
        sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
      else if (result.kind === 'changed')
        sendError(response, 409, 'KB_CHANGED', 'Reviewed evidence changed. Refresh channels.', true)
      else if (result.kind === 'invalid')
        sendError(response, 422, result.code, 'The selected channels cannot be compared.', false)
      else response.json(result.response)
    } catch (error) {
      sendError(
        response,
        503,
        error instanceof RegistryError ? error.code : 'CHANNEL_COMPARISON_UNAVAILABLE',
        'Reviewed channel comparisons are unavailable. Check the selection or ask staff to review the evidence.',
        !(error instanceof RegistryError),
      )
    }
  })
  return router
}
