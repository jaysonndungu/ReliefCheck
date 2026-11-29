import { API_PREFIX } from '@reliefcheck/contracts'
import { ApiError, handleResponse } from '../../lib/api'

export async function recoveryRequest(token: string, path: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  try {
    const response = await fetch(`${API_PREFIX}/admin/${path}`, {
      method: body ? 'POST' : 'GET', cache: 'no-store', signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return await handleResponse(response)
  } catch (error) {
    if (error instanceof ApiError || signal?.aborted) throw error
    throw new ApiError('NETWORK_ERROR', 'Recovery could not be reached. Refresh status or retry the same action.', true)
  }
}
