import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import https from 'node:https'
import { createApp } from '../src/application.js'
import {
  approvedHttps,
  publicAddress,
  fetchApprovedPage,
} from '../src/services/dataset/safeFetch.js'
import { extractSnapshot } from '../src/services/dataset/extract.js'
import {
  DatasetService,
  type DatasetRepository,
} from '../src/services/dataset/datasetService.js'
import { validateRegistryDraft } from '../src/services/registry/validateDraft.js'
// @ts-expect-error Pure JavaScript local fixture helper, also used by the package smoke check.
import { syntheticPdf } from '../../../scripts/synthetic-pdf.mjs'

const meta = {
  title: 'Synthetic source',
  publisher: null,
  language: 'en',
  publicationDate: null,
  disasterIds: [randomUUID()],
  authority: 'context' as const,
  provenanceUrl: null,
}
test('SSRF policy rejects IPs, private/reserved/transition addresses, credentials, ports and unsafe schemes', () => {
  for (const value of [
    'http://example.org',
    'https://127.0.0.1',
    'https://[::1]',
    'https://example.org:8443',
    'https://user:pass@example.org',
    'file:///etc/passwd',
    'https://example.org/#fragment',
    'https://example.org\\@localhost',
  ])
    assert.throws(() => approvedHttps(value), value)
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '192.168.0.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '2001:db8::1',
    '2002:7f00:1::',
  ])
    assert.equal(publicAddress(address), false, address)
  assert.equal(publicAddress('8.8.8.8'), true)
  assert.equal(
    approvedHttps('https://example.org/article?a=1').pathname,
    '/article',
  )
})
test('HTTPS transport pins DNS, preserves TLS hostname, bounds redirects/expansion and fences revocation', async () => {
  let calls = 0,
    checks = 0
  let mode: 'ok' | 'redirect' | 'bomb' | 'private' | 'mixed' = 'ok'
  const get = ((
    url: URL,
    options: Record<string, unknown>,
    callback: (response: unknown) => void,
  ) => {
    calls++
    assert.equal(options.agent, false)
    assert.equal(options.servername, 'example.org')
    assert.equal(options.rejectUnauthorized, true)
    const pinned = options.lookup as (
      host: string,
      options: unknown,
      cb: (error: unknown, addresses: unknown) => void,
    ) => void
    pinned(url.hostname, {}, (error, addresses) => {
      assert.equal(error, null)
      assert.deepEqual(addresses, [{ address: '8.8.8.8', family: 4 }])
    })
    const request = Object.assign(new EventEmitter(), {
      setTimeout() {
        return this
      },
      destroy() {
        return this
      },
    })
    setImmediate(() => {
      const bytes =
        mode === 'bomb'
          ? gzipSync(Buffer.alloc(2_097_153, 120))
          : Buffer.from('<html>Evidence</html>')
      const response = Object.assign(Readable.from([bytes]), {
        statusCode: mode === 'redirect' ? 302 : 200,
        headers:
          mode === 'redirect'
            ? { location: '/again' }
            : {
                'content-type': 'text/html',
                ...(mode === 'bomb' ? { 'content-encoding': 'gzip' } : {}),
              },
      })
      callback(response)
    })
    return request
  }) as unknown as typeof https.get
  const transport = {
    lookup: async () =>
      mode === 'private'
        ? [{ address: '127.0.0.1', family: 4 }]
        : mode === 'mixed'
          ? [
              { address: '8.8.8.8', family: 4 },
              { address: '10.0.0.1', family: 4 },
            ]
          : [{ address: '8.8.8.8', family: 4 }],
    get,
  }
  const check = async () => {
    checks++
  }
  const result = await fetchApprovedPage(
    'https://example.org/article',
    ['example.org'],
    check,
    AbortSignal.timeout(3000),
    transport,
  )
  assert.equal(Buffer.from(result).toString(), '<html>Evidence</html>')
  assert.equal(checks, 2)
  mode = 'redirect'
  calls = 0
  await assert.rejects(
    fetchApprovedPage(
      'https://example.org/article',
      ['example.org'],
      check,
      AbortSignal.timeout(3000),
      transport,
    ),
    /REDIRECT_LIMIT/,
  )
  assert.equal(calls, 4)
  mode = 'bomb'
  await assert.rejects(
    fetchApprovedPage(
      'https://example.org/article',
      ['example.org'],
      check,
      AbortSignal.timeout(3000),
      transport,
    ),
    /FILE_TOO_LARGE/,
  )
  for (const selected of ['private', 'mixed'] as const) {
    mode = selected
    calls = 0
    await assert.rejects(
      fetchApprovedPage(
        'https://example.org/article',
        ['example.org'],
        check,
        AbortSignal.timeout(3000),
        transport,
      ),
      /URL_NOT_ALLOWED/,
    )
    assert.equal(calls, 0)
  }
  mode = 'ok'
  checks = 0
  await assert.rejects(
    fetchApprovedPage(
      'https://example.org/article',
      ['example.org'],
      async () => {
        if (++checks === 2) throw new Error('URL_APPROVAL_CHANGED')
      },
      AbortSignal.timeout(3000),
      transport,
    ),
    /URL_APPROVAL_CHANGED/,
  )
})
test('worker text extraction preserves Unicode and rejects excess text and unreadable PDFs', async () => {
  const result = await extractSnapshot(
    Buffer.from(
      'Synthetic relief evidence.\n\nValencia: información pública para organizaciones de ayuda.',
    ),
    'text/plain',
    randomUUID(),
    meta,
  )
  assert.ok(result.document.blocks.some((b) => b.text.includes('información')))
  assert.ok(result.preparation.chunks.length > 0)
  await assert.rejects(
    extractSnapshot(
      Buffer.from('x'.repeat(100001)),
      'text/plain',
      randomUUID(),
      meta,
    ),
    /TEXT_LIMIT/,
  )
  await assert.rejects(
    extractSnapshot(
      Buffer.from('%PDF-1.7 invalid'),
      'application/pdf',
      randomUUID(),
      meta,
    ),
    /EXTRACTION_FAILED/,
  )
})
test('HTML extraction never executes embedded scripts or includes navigation', async () => {
  const text =
    'Synthetic official relief services provide documented shelter and supplies. '.repeat(
      30,
    )
  const result = await extractSnapshot(
    Buffer.from(
      `<html><head><title>Relief</title></head><body><nav>Buy unrelated products</nav><article><h1>Relief</h1><p>${text}</p><script>throw new Error('must never run')</script></article></body></html>`,
    ),
    'text/html',
    randomUUID(),
    meta,
  )
  assert.ok(result.preparation.chunks.length)
  assert.ok(
    !result.document.blocks.some((b) => b.text.includes('must never run')),
  )
})
test('donation page extraction preserves relief and guidance without checkout text', async () => {
  const path = new URL('./fixtures/ifrc-donation-page.html', import.meta.url)
  const result = await extractSnapshot(await readFile(path), 'text/html', randomUUID(), meta)
  const extracted = result.document.blocks.map((block) => block.text).join('\n')
  const cleaned = result.preparation.blocks.map((block) => block.text).join('\n')
  const chunked = result.preparation.chunks.map((chunk) => chunk.text).join('\n')
  for (const text of [extracted, cleaned, chunked]) {
    assert.match(text, /emergency shelter, food, clean water, and cash assistance/)
    assert.match(text, /Your donation can help families/)
    assert.match(text, /visit the emergency appeal on IFRC\.org/)
    assert.match(text, /contact the donation team/)
    assert.match(text, /check with your tax authority/)
    assert.doesNotMatch(text, /Your donation\s+Choose|Personal Information|Email address|Address 1|Data protection|store my personal data|Required Fields|Credit card number|\*/)
  }
})

test('PDF worker preserves page locators and enforces the page/text-only boundary', async () => {
  const extracted = await extractSnapshot(
    syntheticPdf(2),
    'application/pdf',
    randomUUID(),
    meta,
  )
  assert.deepEqual(
    extracted.document.blocks.map((b) => b.page),
    [1, 2],
  )
  assert.ok(
    extracted.document.blocks.every((b) =>
      b.text.includes('Synthetic relief evidence'),
    ),
  )
  await assert.rejects(
    extractSnapshot(syntheticPdf(31), 'application/pdf', randomUUID(), meta),
    /PDF_PAGE_LIMIT/,
  )
  await assert.rejects(
    extractSnapshot(syntheticPdf(1, ''), 'application/pdf', randomUUID(), meta),
    /PDF_NO_TEXT/,
  )
})
test('schema capability gate does not call migration-dependent functions before rollout', async () => {
  let commands = 0
  const repo: DatasetRepository = {
    async available() {
      return false
    },
    async command() {
      commands++
      throw new Error('unexpected')
    },
  }
  const service = new DatasetService(repo, null, null)
  const caps = await service.capabilities(randomUUID())
  assert.equal(caps.schema, false)
  assert.equal(commands, 0)
  await assert.rejects(
    service.call('create', randomUUID(), {}),
    /DATASET_SCHEMA_UNAVAILABLE/,
  )
})
test('dataset routes enforce missing/expired/disabled authentication before touching drafts', async () => {
  const actor = randomUUID()
  const app = createApp({
    readiness: null,
    staffAuth: {
      async verifyToken(token) {
        if (token === 'expired.x.x') throw new Error('expired')
        return actor
      },
      roles: {
        async findEnabledRole() {
          return null
        },
      },
    },
    webDist: null,
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address() as { port: number },
      url = `http://127.0.0.1:${address.port}/api/v1/admin/dataset/items`
    for (const headers of [
      {},
      { Authorization: 'Bearer expired.x.x' },
      { Authorization: 'Bearer valid.x.x' },
    ] as Record<string, string>[]) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'source', actor: randomUUID() }),
      })
      assert.ok([401, 403].includes(response.status))
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
