import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, dirname, basename, join } from 'node:path'

test('hosted evaluation resumes a matching checkpoint without resending its uncertain request', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reliefcheck-hosted-eval-'))
  const labels = JSON.parse(await readFile(new URL('../../../evals/ai-reviewed-labels.json', import.meta.url), 'utf8'))
  for (const label of labels.cases) {
    label.workflow = { kind: 'chat', request: { requestId: randomUUID(), disasterId: label.workflow.request.disasterId, question: `Synthetic request ${label.id}` } }
    Object.assign(label, { answerable: false, expectedStatus: 'insufficient_evidence', expectedPassages: [], allowedSourceVersionIds: [] })
  }
  labels.cases[2].answerable = true
  labels.cases[2].expectedPassages = [{ sourceVersionId: '11111111-1111-4111-8111-111111111111', locator: 'Synthetic passage' }]
  labels.cases[2].allowedSourceVersionIds = ['11111111-1111-4111-8111-111111111111']
  const snapshot = { releaseId: labels.releaseId, epoch: labels.epoch }
  const requested: string[] = []
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('X-Request-Id', randomUUID())
    if (request.url === '/api/v1/corpus/snapshot') return void response.end(JSON.stringify(snapshot))
    let body = ''
    for await (const chunk of request) body += chunk
    const input = JSON.parse(body)
    requested.push(input.question)
    response.end(JSON.stringify({ requestId: input.requestId, snapshot: { ...snapshot, asOf: new Date().toISOString() }, mode: 'factual', status: 'insufficient_evidence', retrievalMode: 'hybrid', claims: [], citations: [], limitations: [] }))
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    const raw = JSON.stringify(labels), input = join(dir, 'labels.json'), prior = join(dir, 'interrupted.json'), output = join(dir, 'continued.json')
    await writeFile(input, raw)
    await writeFile(prior, JSON.stringify({ origin, split: 'development', ...snapshot, labelHash: createHash('sha256').update(raw).digest('hex'), completed: false, failure: 'fetch failed', rows: [{ id: 'D01', statusPass: true, total: 0 }, { id: 'D02', statusPass: true, total: 0 }] }))
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/services/evaluation/hostedCli.ts', origin, input, output, '--split=development', `--resume-from=${prior}`], { timeout: 45_000, stdio: 'pipe' })
      child.stdout.resume(); child.stderr.resume()
      child.once('error', reject); child.once('exit', resolve)
    })
    assert.equal(exitCode, 1, 'uncertainty must keep machine acceptance false')
    const report = JSON.parse(await readFile(output, 'utf8'))
    assert.equal(report.completed, true)
    assert.equal(report.caseCount, 20)
    assert.equal(report.uncertainCaseCount, 1)
    assert.equal(report.factualExpectedCaseCount, 1)
    assert.equal(report.factualObservedCaseCount, 0)
    assert.equal(report.returnedFactualEvidenceRecallAt6, 0)
    assert.equal(report.rows[2].errorCode, 'UNCERTAIN_REQUEST_NOT_RETRIED')
    assert.equal(report.rows[2].id, 'D03')
    assert.equal(requested.length, 17)
    assert.ok(requested.every(question => !['D01', 'D02', 'D03'].some(id => question.endsWith(id))))
    assert.ok(report.rows.slice(3).every((row: { transportRequestId: string }) => row.transportRequestId))
    assert.equal(JSON.parse(await readFile(prior, 'utf8')).rows.length, 2, 'original checkpoint remains unchanged')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    assert.ok(basename(dir).startsWith('reliefcheck-hosted-eval-'))
    await rm(dir, { recursive: true, force: true })
  }
})

test('a supplemental held-out set runs only against the development baseline its labels bind to', { timeout: 90_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reliefcheck-hosted-eval-'))
  const source = '11111111-1111-4111-8111-111111111111'
  const snapshot = { releaseId: '9a52f112-7ad1-4843-ae58-741e8089536d', epoch: 6 }
  const developmentHash = 'b'.repeat(64)
  const disasters = ['298cbd0a-3be9-4a86-8e9d-9a6b273b0346', 'fa63e5ce-8311-4b0b-9c0d-3fc7478971f7']
  const labels = {
    kind: 'supplemental-heldout', ...snapshot, profileId: 'ff9659a1-26af-4e4a-9aab-a4b5ef9f57dd', embeddingModel: 'gemini-embedding-001',
    generationModel: 'gemini-3.5-flash-lite', semanticSimilarityFloor: 0.65, developmentLabelsSha256: developmentHash,
    cases: Array.from({ length: 10 }, (_, i) => ({
      id: `H${21 + i}`, split: 'heldout', category: 'factual',
      workflow: { kind: 'chat', request: { requestId: randomUUID(), disasterId: disasters[i % 2], question: `Synthetic ${i}` } },
      answerable: true, expectedStatus: 'supported',
      expectedPassages: [{ sourceVersionId: source, locator: `Passage ${i}`, excerptSha256: createHash('sha256').update(`Excerpt ${i}`).digest('hex') }],
      allowedSourceVersionIds: [source], requiredFacts: ['Synthetic fact'], prohibitedClaims: [], acceptableAbstention: false,
      review: { reviewer: 'Human reviewer', reviewedAt: '2026-12-07T00:00:00.000Z', humanReviewed: true },
    })),
  }
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('X-Request-Id', randomUUID())
    if (request.url === '/api/v1/corpus/snapshot') return void response.end(JSON.stringify(snapshot))
    let body = ''
    for await (const chunk of request) body += chunk
    const input = JSON.parse(body)
    const i = Number(String(input.question).split(' ')[1])
    // The last question misses its passage, so recall is measured rather than assumed.
    const citations = i === 9 ? [] : [{ id: 'S1', sourceVersionId: source, title: 'Synthetic', sourceUrl: null, publicationDate: null, reviewedAt: '2026-12-07T00:00:00.000Z', locator: `Passage ${i}`, excerpt: `Excerpt ${i}` }]
    response.end(JSON.stringify({ evidenceOnly: input.evidenceOnly, requestId: input.requestId, snapshot: { ...snapshot, asOf: new Date().toISOString() }, mode: 'factual', status: 'extractive_fallback', retrievalMode: 'hybrid', claims: [], citations, limitations: [] }))
  })
  const run = (origin: string, ...args: string[]) => new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/services/evaluation/hostedCli.ts', origin, ...args], { timeout: 45_000, stdio: 'pipe' })
    child.stdout.resume(); child.stderr.resume()
    child.once('error', reject); child.once('exit', resolve)
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    const input = join(dir, 'unseen.json'), baseline = join(dir, 'baseline.json'), wrong = join(dir, 'wrong.json')
    await writeFile(input, JSON.stringify(labels))
    const base = { origin, split: 'development', ...snapshot, completed: true, independentRetrievalMeasured: true }
    await writeFile(baseline, JSON.stringify({ ...base, labelHash: developmentHash }))
    await writeFile(wrong, JSON.stringify({ ...base, labelHash: 'c'.repeat(64) }))
    assert.equal(await run(origin, input, join(dir, 'dev.json'), '--split=development', '--retrieval-only'), 1, 'supplement is held-out only')
    assert.equal(await run(origin, input, join(dir, 'wrong-out.json'), '--split=heldout', '--retrieval-only', `--baseline=${wrong}`), 1, 'baseline must match the bound labels')
    assert.equal(await run(origin, input, join(dir, 'out.json'), '--split=heldout', '--retrieval-only', `--baseline=${baseline}`), 1, 'one miss keeps machine pass false')
    const report = JSON.parse(await readFile(join(dir, 'out.json'), 'utf8'))
    assert.equal(report.completed, true)
    assert.equal(report.labelReview, 'human')
    assert.equal(report.developmentLabelsSha256, developmentHash)
    assert.equal(report.caseCount, 10)
    assert.equal(report.returnedEvidenceRecallAt6, 0.9)
    assert.equal(report.allRequiredReturned, 9)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
