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
