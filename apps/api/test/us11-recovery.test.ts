import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { StaffAuthDeps } from '../src/middleware/staffAuth.js'
import { startServer } from './helpers.js'

const admin = randomUUID()
const validToken = 'header.payload.signature'
const auth = (role: 'admin' | 'developer' | null = 'admin'): StaffAuthDeps => ({
  verifyToken: async token => { if (token !== validToken) throw new Error('Expired'); return admin },
  roles: { findEnabledRole: async () => role },
})
const headers = { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' }
const body = () => ({ requestId: randomUUID(), expectedEpoch: 2, confirmation: 'CLEAR' })

describe('US11 protected recovery HTTP boundary', () => {
  it('rejects anonymous, expired, developer and disabled accounts on every recovery path', async () => {
    for (const [deps, authorization, expected] of [
      [auth(), '', 401], [auth(), 'Bearer expired.token.signature', 401],
      [auth('developer'), headers.Authorization, 403], [auth(null), headers.Authorization, 403],
    ] as const) {
      const server = await startServer({ staffAuth: deps, recovery: { execute: async () => { throw new Error('Must not execute') } } })
      try {
        const id = randomUUID()
        for (const [method, path] of [
          ['GET', 'kb'], ['GET', 'releases'], ['GET', `jobs/${id}`], ['POST', 'kb/clear'], ['POST', 'kb/reload'],
          ['POST', 'kb/rollback'], ['POST', `jobs/${id}/advance`], ['POST', `jobs/${id}/cancel`], ['POST', `releases/${id}/publish`],
        ]) {
          const response = await fetch(`${server.url}/api/v1/admin/${path}`, {
            method, headers: { ...headers, Authorization: authorization }, ...(method === 'POST' ? { body: JSON.stringify(body()) } : {}),
          })
          assert.equal(response.status, expected, `${method} ${path}`)
          assert.equal(response.headers.get('cache-control'), 'no-store')
        }
      } finally { await server.close() }
    }
  })

  it('validates input and uses the authenticated actor; sanitizes unexpected errors', async () => {
    let calls = 0
    const server = await startServer({ staffAuth: auth(), recovery: {
      async execute(action, actor, input) {
        calls++; assert.equal(actor, admin); assert.equal(action, 'clear')
        assert.equal(input.confirmation, 'CLEAR')
        if (calls === 2) throw new Error('postgres://secret:password@private-host/raw-source')
        return { epoch: 3, activeReleaseId: null }
      },
    } })
    try {
      for (const invalid of [{ ...body(), actor: randomUUID() }, { ...body(), confirmation: 'clear' }, { ...body(), expectedEpoch: -1 }]) {
        assert.equal((await fetch(`${server.url}/api/v1/admin/kb/clear`, { method: 'POST', headers, body: JSON.stringify(invalid) })).status, 400)
      }
      assert.equal(calls, 0)
      const first = await fetch(`${server.url}/api/v1/admin/kb/clear`, { method: 'POST', headers, body: JSON.stringify(body()) })
      assert.equal(first.status, 200)
      const failed = await fetch(`${server.url}/api/v1/admin/kb/clear`, { method: 'POST', headers, body: JSON.stringify(body()) })
      assert.equal(failed.status, 503)
      assert.doesNotMatch(await failed.text(), /secret|password|private-host|raw-source/)
    } finally { await server.close() }
  })

  it('returns conflict errors and missing-configuration states', async () => {
    for (const repository of [null, { execute: async () => { throw Object.assign(new Error('KB_CHANGED'), { code: 'P0011' }) } }]) {
      const server = await startServer({ staffAuth: auth(), recovery: repository })
      try {
        const result = await fetch(`${server.url}/api/v1/admin/kb/clear`, { method: 'POST', headers, body: JSON.stringify(body()) })
        assert.equal(result.status, repository ? 409 : 503)
      } finally { await server.close() }
    }
  })
})
