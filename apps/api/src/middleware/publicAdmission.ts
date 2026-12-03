import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from 'express'
import { chatRequestSchema, appealReviewRequestSchema, comparisonRequestSchema } from '@reliefcheck/contracts'
import { sendError } from '../http/errors.js'
import { bucket, type AdmissionResult, type OperationsRepository } from '../services/operations.js'

/** Signed random session, daily IP HMAC only when the host has explicitly trusted its proxy. */
export function publicAdmission(repository: OperationsRepository | null, secret: string | null, trustClientIp = false, secureCookies = false): RequestHandler {
  return async (request, response, next) => {
    const chat = request.path === '/chat' && request.method === 'POST'
    const appeal = request.path === '/appeals/review' && request.method === 'POST'
    const comparison = request.path === '/channels/compare' && request.method === 'POST'
    const listing = request.path === '/channels' && request.method === 'GET'
    if (!chat && !appeal && !comparison && !listing) { next(); return }
    // Let the existing route produce its precise validation error without consuming admission.
    const parsed = chat ? chatRequestSchema.safeParse(request.body) : appeal ? appealReviewRequestSchema.safeParse(request.body) : comparison ? comparisonRequestSchema.safeParse(request.body) : null
    if (parsed && !parsed.success) { next(); return }
    if (!repository || !secret) { sendError(response, 503, 'ADMISSION_UNAVAILABLE', 'Request admission is not configured.', true); return }
    const digest = (text: string) => createHmac('sha256', secret).update(text).digest('hex')
    let signed = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('relief_session='))?.slice(15)
    const [id = '', signature = ''] = signed?.split('.') ?? []
    const expected = digest(`session:${id}`)
    if (!/^[a-f0-9-]{36}$/i.test(id) || !/^[a-f0-9]{64}$/.test(signature) || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      const fresh = randomUUID(); signed = `${fresh}.${digest(`session:${fresh}`)}`
      response.appendHeader('Set-Cookie', `relief_session=${signed}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${secureCookies || request.secure ? '; Secure' : ''}`)
    }
    const scope = digest(`scope:${signed}`)
    const kind = chat ? 'chat' : 'deterministic'
    const buckets = [bucket(`session:${scope}:${kind}:minute`, 1, chat ? 5 : 10, 60_000)]
    if (chat) buckets.push(bucket(`session:${scope}:chat:hour`, 1, 30, 3_600_000))
    if (trustClientIp && request.ip) {
      const ip = digest(`ip:${new Date().toISOString().slice(0,10)}:${request.ip}`)
      // Shared IP ceiling allows several classroom users without replacing the global budget.
      buckets.push(bucket(`ip:${ip}:${kind}`, 1, chat ? 300 : 1000, 86_400_000))
    }
    const token = randomUUID()
    const requestId = parsed?.success && 'requestId' in parsed.data ? parsed.data.requestId : undefined
    const data = { scope, requestId, token, inputHash: digest(JSON.stringify([request.path, parsed?.success ? parsed.data : null])), buckets }
    try {
      const result = await repository.command(requestId ? 'request_claim' : 'rate', null, data) as AdmissionResult
      if (!result.ok) {
        const rate = result.code === 'RATE_LIMITED'
        sendError(response, rate ? 429 : 409, result.code ?? 'REQUEST_RUNNING', rate ? 'Request limit reached. Try again after the cooldown.' : 'This request was already submitted. Keep its original result or submit a new request.', result.code !== 'ALREADY_COMPLETED', result.retryAfter)
        return
      }
      response.once('finish', () => {
        // Failed/uncertain work keeps its running lease; it cannot immediately duplicate provider work.
        void repository.command('request_finish', null, { ...data, complete: response.statusCode < 500 }).catch(() => {})
      })
      next()
    } catch { sendError(response, 503, 'ADMISSION_UNAVAILABLE', 'Request admission is temporarily unavailable.', true) }
  }
}
