import assert from 'node:assert/strict'
import test from 'node:test'
import { extractTextFile } from '../src/adapters/fileExtract.js'
import { IngestionInputError } from '../src/adapters/ingestionTypes.js'
import { fetchApprovedHtml, type WebResponse } from '../src/adapters/webFetch.js'
import { ingestSource } from '../src/adapters/ingestSource.js'
import { parseSingleFileMultipart } from '../src/adapters/multipart.js'

test('extracts bounded UTF-8 text files with a raw snapshot hash', async () => {
  const bytes = new TextEncoder().encode('# Heading\n\nFirst paragraph.\n\nSecond paragraph.')
  const result = await extractTextFile({ sourceId: 'VAL-01', bytes, filename: 'source.md', mimeType: 'text/markdown' })
  assert.equal(result.sourceId, 'VAL-01')
  assert.equal(result.blocks.length, 3)
  assert.equal(result.blocks[0]?.text, '# Heading')
  assert.match(result.contentHash, /^[a-f0-9]{64}$/u)
})

test('rejects unsupported or oversized file input', async () => {
  await assert.rejects(
    () => extractTextFile({ sourceId: 'x', bytes: new Uint8Array([1]), filename: 'source.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    (error: unknown) => error instanceof IngestionInputError && error.code === 'UNSUPPORTED_FILE_TYPE',
  )
})

test('rejects malformed PDFs without falling back to OCR', async () => {
  await assert.rejects(
    () => extractTextFile({ sourceId: 'x', bytes: new TextEncoder().encode('not a pdf'), filename: 'source.pdf', mimeType: 'application/pdf' }),
    (error: unknown) => error instanceof IngestionInputError && error.code === 'PDF_EXTRACTION_FAILED',
  )
})

function response(html: string, status = 200, headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }): WebResponse {
  return { status, headers: new Headers(headers), arrayBuffer: async () => new TextEncoder().encode(html).buffer }
}

test('fetches only an approved HTML host and follows same-host redirects', async () => {
  const seen: string[] = []
  const result = await fetchApprovedHtml({
    approved: { id: 'JAM-01', url: 'https://example.test/start', allowedHost: 'example.test' },
    fetcher: async (url) => {
      seen.push(url)
      return seen.length === 1 ? response('', 302, { location: '/article' }) : response('<title>Relief</title><main>Help &amp; water</main>')
    },
  })
  assert.deepEqual(seen, ['https://example.test/start', 'https://example.test/article'])
  assert.equal(result.title, 'Relief')
  assert.equal(result.blocks[0]?.text, 'Relief Help & water')
})

test('rejects a redirect to a different hostname', async () => {
  await assert.rejects(
    () => fetchApprovedHtml({
      approved: { id: 'x', url: 'https://example.test/start', allowedHost: 'example.test' },
      fetcher: async () => response('', 302, { location: 'https://other.test/article' }),
    }),
    (error: unknown) => error instanceof IngestionInputError && error.code === 'SOURCE_HOST_NOT_APPROVED',
  )
})

test('dispatches a US05 file source through extraction and US07 preparation', async () => {
  const source = {
    id: 'FILE-01',
    title: 'Synthetic file',
    reference: { kind: 'file' as const, path: 'synthetic.txt' },
    publisher: null,
    disaster: 'valencia-dana' as const,
    sourceType: 'background' as const,
    language: 'en',
    publicationDate: null,
    reviewStatus: 'pending' as const,
    reviewedBy: null,
    reviewedAt: null,
    notes: 'Synthetic test source.',
  }
  const result = await ingestSource({
    source,
    bytes: new TextEncoder().encode('A reviewed source passage with enough readable content.'),
    filename: 'synthetic.txt',
    mimeType: 'text/plain',
  })
  assert.equal(result.document.sourceId, source.id)
  assert.equal(result.preparation.sourceContentHash, result.document.contentHash)
  assert.equal(result.chunks[0]?.sourceId, source.id)
})

test('parses the source metadata and file fields from a multipart upload', () => {
  const boundary = 'reliefcheck-test-boundary'
  const body = Buffer.from([
    `--${boundary}\r\nContent-Disposition: form-data; name="source"\r\n\r\n{"id":"WEB-01"}\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="source.txt"\r\nContent-Type: text/plain\r\n\r\nApproved source text\r\n`,
    `--${boundary}--\r\n`,
  ].join(''))
  const parts = parseSingleFileMultipart(body, `multipart/form-data; boundary="${boundary}"`)
  assert.equal(parts[0]?.name, 'source')
  assert.equal(parts[0]?.data.toString(), '{"id":"WEB-01"}')
  assert.equal(parts[1]?.filename, 'source.txt')
  assert.equal(parts[1]?.contentType, 'text/plain')
  assert.equal(parts[1]?.data.toString(), 'Approved source text')
})

test('reports invalid UTF-8 as an ingestion input error', async () => {
  await assert.rejects(() => extractTextFile({
    sourceId: 'FILE-01', bytes: Uint8Array.of(0xff), filename: 'file.txt', mimeType: 'text/plain',
  }), (error: unknown) => error instanceof IngestionInputError && error.code === 'INVALID_FILE_ENCODING')
})

test('times out a stalled HTML body even after headers arrive', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
  await assert.rejects(fetchApprovedHtml({
    approved: { id: 'test', url: 'https://example.test/article', allowedHost: 'example.test' },
    fetcher: async () => new Response(body, { headers: { 'content-type': 'text/html' } }),
    timeoutMs: 20,
  }), (error: unknown) => error instanceof IngestionInputError && error.code === 'SOURCE_FETCH_TIMEOUT')
  assert.equal(cancelled, true)
})

test('cancels an oversized HTML stream before reading it to completion', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)) },
    cancel() { cancelled = true },
  })
  await assert.rejects(fetchApprovedHtml({
    approved: { id: 'test', url: 'https://example.test/article', allowedHost: 'example.test' },
    fetcher: async () => new Response(body, { headers: { 'content-type': 'text/html' } }),
  }), (error: unknown) => error instanceof IngestionInputError && error.code === 'SOURCE_TOO_LARGE')
  assert.equal(cancelled, true)
})
