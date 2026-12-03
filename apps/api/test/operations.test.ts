import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startServer } from './helpers.js'
import { loadConfig } from '../src/config/env.js'
import { createGeminiClient } from '../src/adapters/gemini/geminiClient.js'
import { DatasetService } from '../src/services/dataset/datasetService.js'

test('provider calls fail closed without durable admission and quota configuration', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({}) })
  const client = createGeminiClient({ apiKey: 'synthetic', generationModel: 'test-generation', embeddingModel: 'test-embedding' })
  await assert.rejects(client.embedder.embedQuery('synthetic', new AbortController().signal))
  assert.equal(calls,0)
  assert.equal(loadConfig({}).quotas,null)
  assert.throws(() => loadConfig({ QUOTA_GENERATION_RPM: '15' }), /six/)
  assert.throws(() => loadConfig({ SESSION_HMAC_SECRET: 'short' }), /32/)
})

test('browser writes reject foreign and missing origins; configured origin receives CSP', async () => {
  const server = await startServer({ publicOrigin: 'https://relief.example.org' })
  try {
    for (const headers of [{ origin: 'https://attacker.test' }, { 'sec-fetch-site': 'same-origin' }] as Array<Record<string,string>>) {
      const response = await fetch(`${server.url}/api/v1/chat`, { method: 'POST', headers })
      assert.equal(response.status,403)
    }
    const response = await fetch(`${server.url}/api/v1/chat`, { method:'POST', headers:{ origin:'https://relief.example.org' } })
    assert.equal(response.status,400)
    assert.match(response.headers.get('content-security-policy')!, /script-src 'self'/)
  } finally { await server.close() }
})

test('public admission signs sessions, hashes payloads and IPs, and propagates durable duplicate decisions', async () => {
  const received: Array<Record<string,unknown>> = []
  let duplicate = false
  const server = await startServer({
    admission: { secret:'s'.repeat(40), trustClientIp:false },
    operations: { async command(operation,_actor,data = {}) {
      if (operation === 'request_claim') { received.push(data); return duplicate ? { ok:false, code:'ALREADY_COMPLETED' } : { ok:true } }
      return { ok:true }
    } },
  })
  try {
    const body = { requestId:randomUUID(), disasterId:randomUUID(), question:'PRIVATE_QUESTION_MARKER' }
    const response = await fetch(`${server.url}/api/v1/chat`,{ method:'POST',headers:{'content-type':'application/json','x-forwarded-for':'1.2.3.4'},body:JSON.stringify(body) })
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    assert.match(cookie,/relief_session=/)
    assert.doesNotMatch(JSON.stringify(received),/PRIVATE_QUESTION_MARKER|1\.2\.3\.4/)
    duplicate = true
    const retry = await fetch(`${server.url}/api/v1/chat`,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(body)})
    assert.equal(retry.status,409)
    assert.equal(received[0]!.scope,received[1]!.scope)
    assert.equal((await retry.json()).error.code,'ALREADY_COMPLETED')
  } finally { await server.close() }
})

test('operational endpoints enforce staff role and derive the actor from the verified session',async()=>{
 const admin=randomUUID(),developer=randomUUID(),calls:Array<{operation:string;actor:string|null}>=[]
 const status={lastMaintenanceAt:null,overdue:true,databaseBytes:100,storageBytes:0,capacityWarning:false,capacityBlocked:false,activeProviderCalls:0,quotas:[],cooldowns:[]}
 const server=await startServer({staffAuth:{verifyToken:async token=>token==='admin.token.sig'?admin:developer,roles:{findEnabledRole:async id=>id===admin?'admin':'developer'}},operations:{async command(operation,actor){calls.push({operation,actor});return operation==='maintain'?{deletedLogs:0,deletedAudit:0,more:false,status}:status}}})
 try{
   for(const path of ['/admin/operations','/admin/maintenance','/admin/releases/archive']){
     const method=path==='/admin/operations'?'GET':'POST'
     const anonymous=await fetch(`${server.url}/api/v1${path}`,{method})
     assert.equal(anonymous.status,401)
     const forbidden=await fetch(`${server.url}/api/v1${path}`,{method,headers:{authorization:'Bearer developer.token.sig'}})
     assert.equal(forbidden.status,403)
   }
   assert.equal(calls.length,0)
   const bad=await fetch(`${server.url}/api/v1/admin/maintenance`,{method:'POST',headers:{authorization:'Bearer admin.token.sig','content-type':'application/json'},body:JSON.stringify({requestId:randomUUID(),actor:developer})})
   assert.equal(bad.status,400)
   const good=await fetch(`${server.url}/api/v1/admin/maintenance`,{method:'POST',headers:{authorization:'Bearer admin.token.sig','content-type':'application/json'},body:JSON.stringify({requestId:randomUUID()})})
   assert.equal(good.status,200);assert.deepEqual(calls,[{operation:'maintain',actor:admin}])
 }finally{await server.close()}
})

test('over-capacity builds stop before mutation, while completed durable retries still replay',async()=>{
 let replay:unknown=null,capacityReads=0,buildWrites=0
 const service=new DatasetService({available:async()=>true,async command(operation){if(operation==='mutation_replay')return replay;if(operation==='build')buildWrites++;return null}},null,null,undefined,{async command(){capacityReads++;return {capacityBlocked:true}}})
 await assert.rejects(service.call('build',randomUUID(),{requestId:randomUUID()}),/DATASET_CAPACITY/)
 assert.equal(buildWrites,0);assert.equal(capacityReads,1)
 replay={id:'synthetic-completed-build'}
 assert.deepEqual(await service.call('build',randomUUID(),{requestId:randomUUID()}),replay)
 assert.equal(capacityReads,1)
})
