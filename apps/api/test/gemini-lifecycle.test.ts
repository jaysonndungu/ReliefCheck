import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createGeminiClient } from '../src/adapters/gemini/geminiClient.js'
import { ProviderError } from '../src/services/generation/provider.js'

test('one connection retry consumes a second reservation', async t => {
  let calls=0,reserved=0,released=0
  t.mock.method(globalThis,'fetch',async()=>{
    if(++calls===1)throw new TypeError('synthetic connection failure')
    return Response.json({embeddings:[{values:Array(768).fill(1)}]})
  })
  const client=createGeminiClient({apiKey:'synthetic',generationModel:'test-generation',embeddingModel:'test-embedding'},{reserve:async()=>String(++reserved),release:async()=>{released++},cooldown:async()=>{}})
  assert.equal((await client.embedder.embedQuery('synthetic',AbortSignal.timeout(5000))).length,768)
  assert.equal(calls,2);assert.equal(reserved,2);assert.equal(released,2)
})

for (const recovers of [true, false]) test(`explicit 503 retry is bounded and separately admitted (recovers=${recovers})`, async t => {
  let calls=0, reserved=0, released=0
  t.mock.method(globalThis,'fetch',async()=>{
    calls++
    return recovers&&calls===2 ? Response.json({embeddings:[{values:Array(768).fill(1)}]}) : Response.json({error:{code:503,status:'UNAVAILABLE'}},{status:503})
  })
  const client=createGeminiClient({apiKey:'synthetic',generationModel:'test-generation',embeddingModel:'test-embedding'},{
    reserve:async()=>String(++reserved),release:async()=>{released++},cooldown:async()=>{},
  })
  const work=client.embedder.embedQuery('synthetic',AbortSignal.timeout(5000))
  if(recovers)assert.equal((await work).length,768)
  else await assert.rejects(work,error=>error instanceof ProviderError&&error.failure==='unavailable')
  assert.equal(calls,2);assert.equal(reserved,2);assert.equal(released,2)
})

test('cancelled Gemini requests keep their slots until the underlying SDK calls settle', async t => {
  const pending: Array<(response: Response) => void> = []
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>(resolve => { pending.push(resolve) }))
  const { embedder } = createGeminiClient({
    apiKey: 'synthetic-test-key', generationModel: 'synthetic-generation', embeddingModel: 'synthetic-embedding',
  }, { reserve: async () => 'synthetic-reservation', release: async () => {}, cooldown: async () => {} })
  const controllers = [new AbortController(), new AbortController()]
  const calls = controllers.map(({ signal }) => embedder.embedQuery('test question', signal))
  try {
    await setImmediate()
    assert.equal(pending.length, 2)
    const cancelled = calls.map(call => assert.rejects(call, (error: unknown) =>
      error instanceof ProviderError && error.failure === 'timeout'))
    controllers.forEach(controller => controller.abort())
    await Promise.all(cancelled)
    await assert.rejects(embedder.embedQuery('next question', new AbortController().signal), (error: unknown) =>
      error instanceof ProviderError && error.failure === 'busy')

    const response = () => Response.json({ embeddings: [{ values: Array(768).fill(1) }] })
    pending[0]!(response())
    await setImmediate()
    const resumed = embedder.embedQuery('next question', new AbortController().signal)
    await setImmediate()
    assert.equal(pending.length, 3)
    pending[2]!(response())
    assert.equal((await resumed).length, 768)
  } finally {
    for (const resolve of pending) resolve(Response.json({}))
    await Promise.allSettled(calls)
  }
})

test('Gemini 429 honors Retry-After and RetryInfo without hidden SDK retries', async t => {
  let attempts=0, released=0
  const cooldowns:Array<[string,number]>=[]
  t.mock.method(globalThis,'fetch',async()=>{
    attempts++
    return Response.json({error:{code:429,details:[{'@type':'type.googleapis.com/google.rpc.RetryInfo',retryDelay:'180s'}]}},{status:429,headers:{'retry-after':'240'}})
  })
  const client=createGeminiClient({apiKey:'synthetic',generationModel:'test-generation',embeddingModel:'test-embedding'},{
    reserve:async()=> 'synthetic-reservation',
    release:async()=>{released++},
    cooldown:async(model,seconds)=>{cooldowns.push([model,seconds])},
  })
  await assert.rejects(client.embedder.embedQuery('synthetic',new AbortController().signal),error=>error instanceof ProviderError&&error.failure==='quota'&&error.retryAfterSeconds===240)
  assert.equal(attempts,1);assert.equal(released,1)
  assert.deepEqual(cooldowns,[['test-embedding',240]])
})

// Telemetry detail for `unavailable`: only the bounded status class, never provider text.
const embedClient = (reserve: () => Promise<string>) => createGeminiClient(
  { apiKey: 'synthetic', generationModel: 'test-generation', embeddingModel: 'test-embedding' },
  { reserve, release: async () => {}, cooldown: async () => {} },
)
const unavailableWith = (detail: string) => (error: unknown) =>
  error instanceof ProviderError && error.failure === 'unavailable' && error.detail === detail

test('a non-retried 4xx reports http_4xx after one attempt', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ error: { code: 400 } }, { status: 400 }) })
  let reserved = 0
  await assert.rejects(embedClient(async () => String(++reserved)).embedder.embedQuery('synthetic', AbortSignal.timeout(5000)), unavailableWith('http_4xx'))
  assert.equal(calls, 1)
  assert.equal(reserved, 1)
})

test('two 503s report http_5xx', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code: 503 } }, { status: 503 }))
  await assert.rejects(embedClient(async () => 'r').embedder.embedQuery('synthetic', AbortSignal.timeout(5000)), unavailableWith('http_5xx'))
})

test('a retry that is not admitted keeps the original 5xx cause', async t => {
  let calls = 0, reserved = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ error: { code: 503 } }, { status: 503 }) })
  const client = embedClient(async () => {
    if (++reserved === 2) throw new ProviderError('quota', 30)
    return 'r'
  })
  await assert.rejects(client.embedder.embedQuery('synthetic', AbortSignal.timeout(5000)), unavailableWith('http_5xx'))
  assert.equal(calls, 1)
})

test('two connection failures report network', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('synthetic connection failure') })
  await assert.rejects(embedClient(async () => 'r').embedder.embedQuery('synthetic', AbortSignal.timeout(5000)), unavailableWith('network'))
})

test('an admission database error reports admission and makes no provider call', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({}) })
  await assert.rejects(embedClient(async () => { throw new Error('synthetic pg failure') }).embedder.embedQuery('synthetic', AbortSignal.timeout(5000)), unavailableWith('admission'))
  assert.equal(calls, 0)
})

test('an admission denial stays a quota failure without detail', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  await assert.rejects(embedClient(async () => { throw new ProviderError('quota', 60) }).embedder.embedQuery('synthetic', AbortSignal.timeout(5000)),
    (error: unknown) => error instanceof ProviderError && error.failure === 'quota' && error.detail === undefined)
})
