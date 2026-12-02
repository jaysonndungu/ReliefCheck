import {
  API_PREFIX, CHANNELS_COMPARE_PATH, CHANNELS_PATH, comparisonListResponseSchema, comparisonRequestSchema,
  comparisonResponseSchema, type ComparisonListResponse, type ComparisonRequest, type ComparisonResponse,
} from '@reliefcheck/contracts'
import { ApiError, handleResponse } from '../../lib/api'

export async function listChannels(query: { disasterId: string; needId?: string; includeHistorical: boolean }, signal: AbortSignal): Promise<ComparisonListResponse> {
  const params = new URLSearchParams({ disasterId: query.disasterId, includeHistorical: String(query.includeHistorical) })
  if (query.needId) params.set('needId', query.needId)
  try {
    const response = await fetch(`${API_PREFIX}${CHANNELS_PATH}?${params}`, { signal, cache: 'no-store' })
    const parsed = comparisonListResponseSchema.safeParse(await handleResponse(response))
    if (!parsed.success) throw new ApiError('INVALID_RESPONSE', 'The channel response is invalid.', true)
    return parsed.data
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error
    throw new ApiError('NETWORK_ERROR', 'The channel comparison service could not be reached.', true)
  }
}

export async function compareChannels(request: ComparisonRequest, signal: AbortSignal): Promise<ComparisonResponse> {
  const payload = comparisonRequestSchema.parse(request)
  try {
    const response = await fetch(`${API_PREFIX}${CHANNELS_COMPARE_PATH}`, {
      method: 'POST', signal, cache: 'no-store', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const parsed = comparisonResponseSchema.safeParse(await handleResponse(response))
    if (!parsed.success || parsed.data.channels.some((channel) => channel.disasterId !== payload.disasterId)) {
      throw new ApiError('INVALID_RESPONSE', 'The comparison response is invalid.', true)
    }
    return parsed.data
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error
    throw new ApiError('NETWORK_ERROR', 'The channel comparison service could not be reached.', true)
  }
}
