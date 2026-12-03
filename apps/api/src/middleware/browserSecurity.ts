import type { RequestHandler } from 'express'
import { sendError } from '../http/errors.js'

export const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://*.supabase.co; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
export function browserSecurity(publicOrigin: string | null): RequestHandler {
  return (request, response, next) => {
    response.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    if (!['GET','HEAD','OPTIONS'].includes(request.method)) {
      const origin = request.get('origin')
      // Non-browser operator clients may omit Origin. Browser writes require the configured origin.
      const browser = request.get('sec-fetch-site') !== undefined
      const allowed = publicOrigin ? origin === publicOrigin : origin === 'http://localhost:5173' || origin === 'http://localhost:3000'
      if ((origin && !allowed) || (browser && !origin)) {
        sendError(response, 403, 'ORIGIN_FORBIDDEN', 'This browser origin cannot submit requests.', false)
        return
      }
    }
    next()
  }
}
