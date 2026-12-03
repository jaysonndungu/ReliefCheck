import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { createPgOperations, createProviderAdmission, bucket } from '../src/services/operations.js'
import { operationsStatusSchema, maintenanceResponseSchema, archiveResponseSchema } from '@reliefcheck/contracts'
import { createPgRequestMetrics } from '../src/db/requestMetrics.js'
import { createPgRequestLogs } from '../src/db/requestLogs.js'
import { buildLogsResponse,decodeLogCursor } from '../src/services/observability/requestLogs.js'

const url = new URL(process.env.US11_TEST_DATABASE_URL ?? 'http://invalid')
if(url.hostname!=='127.0.0.1'||url.pathname!=='/reliefcheck_us11_test') throw new Error('Disposable test database required')
const owner=new pg.Pool({connectionString:url.href})
const restricted=new URL(url); restricted.username='reliefcheck_app'; restricted.password='us11-app-local-only'
const app=new pg.Pool({connectionString:restricted.href})
const repo=createPgOperations(app)
const admin=randomUUID(), developer=randomUUID()
after(async()=>{await app.end();await owner.end()})
beforeEach(async()=>{
 await owner.query('TRUNCATE relief.quota_buckets,relief.provider_leases,relief.provider_cooldowns,relief.interactive_leases,relief.request_keys,relief.maintenance_receipts,relief.release_retention_receipts,relief.request_events,relief.dataset_audit,relief.recovery_audit')
 await owner.query("INSERT INTO relief.staff_roles(user_id,role) VALUES($1,'admin'),($2,'developer') ON CONFLICT(user_id) DO NOTHING",[admin,developer])
 await owner.query('UPDATE relief.maintenance_state SET completed_at=NULL')
})
const config={generation:{rpm:10,tpm:10000,rpd:100},embedding:{rpm:10,tpm:10000,rpd:100}}

test('shared reservations survive a new client, enforce concurrency, cooldown, and preserve spent budgets',async()=>{
 const first=createProviderAdmission(repo,config), second=createProviderAdmission(createPgOperations(app),config)
 const tokens=await Promise.all([first.reserve('synthetic','generation',100,'interactive'),second.reserve('synthetic','generation',100,'interactive')])
 await assert.rejects(second.reserve('synthetic','generation',100,'interactive'),/busy/)
 await first.release(tokens[0]!)
 await assert.rejects(second.reserve('synthetic','embedding',100,'ingestion'),/busy/)
 await second.release(tokens[1]!)
 await first.cooldown('synthetic',60)
 await assert.rejects(second.reserve('synthetic','generation',100,'interactive'),/quota/)
 const usage=await owner.query("SELECT used FROM relief.quota_buckets WHERE key LIKE '%:rpd:%'")
 assert.equal(Number(usage.rows[0].used),2)
})

test('concurrent duplicate claims admit exactly one; payload conflict, completion, and stale worker fencing persist',async()=>{
 const data={scope:'a'.repeat(64),inputHash:'b'.repeat(64),requestId:randomUUID(),token:randomUUID(),buckets:[bucket('session:test',1,20,60000)]}
 const results=await Promise.all(Array.from({length:5},()=>repo.command('request_claim',null,data))) as Array<{ok:boolean}>
 assert.equal(results.filter(r=>r.ok).length,1)
 const conflict=await repo.command('request_claim',null,{...data,inputHash:'c'.repeat(64)}) as {code:string}
 assert.equal(conflict.code,'REQUEST_CONFLICT')
 await owner.query("UPDATE relief.request_keys SET lease_until=now()-interval '1 second'")
 const newer={...data,token:randomUUID()}
 assert.equal((await repo.command('request_claim',null,newer) as {ok:boolean}).ok,true)
 await repo.command('request_finish',null,data)
 assert.equal((await repo.command('request_claim',null,newer) as {code:string}).code,'REQUEST_RUNNING')
 await repo.command('request_finish',null,newer)
 assert.equal((await repo.command('request_claim',null,newer) as {code:string}).code,'ALREADY_COMPLETED')
})

test('rate limits are atomic and a denied request does not consume another bucket',async()=>{
 const data={token:randomUUID(),buckets:[bucket('limited',1,1,60000),bucket('other',1,100,60000)]}
 assert.equal((await repo.command('rate',null,data) as {ok:boolean}).ok,true)
 const denied=await repo.command('rate',null,{...data,token:randomUUID()}) as {ok:boolean}
 assert.equal(denied.ok,false)
 assert.equal(Number((await owner.query("SELECT used FROM relief.quota_buckets WHERE key LIKE 'other:%'")).rows[0].used),1)
})

test('adjacent window reservations prevent quota bursts at reset boundaries',async()=>{
 const n=Date.now(),minute=Math.floor(n/60000)*60000
 const previous=bucket('boundary',1,1,60000,minute-1)
 await owner.query('INSERT INTO relief.quota_buckets VALUES($1,1,$2)',[previous.key,previous.resetAt])
 const result=await repo.command('rate',null,{token:randomUUID(),buckets:[bucket('boundary',1,1,60000)]}) as {ok:boolean}
 assert.equal(result.ok,false)
})

test('actual metrics aggregation reports controlled successes, failures, latency and quota blocks',async()=>{
 await owner.query("INSERT INTO relief.request_events(request_id,occurred_at,endpoint,method,status_code,latency_ms) SELECT gen_random_uuid(),now(),'/chat','POST',s.code,s.latency FROM (VALUES(200,10),(503,30),(429,50)) AS s(code,latency)")
 const aggregate=await createPgRequestMetrics(app).summarize({from:new Date(Date.now()-60000),to:new Date(Date.now()+60000)}) as {totals:{requests:number;succeeded:number;infrastructureFailures:number;quotaBlocked:number};latency:{sampleCount:number;p50Ms:number}}
 assert.equal(aggregate.totals.requests,3);assert.equal(aggregate.totals.succeeded,1)
 assert.equal(aggregate.totals.infrastructureFailures,1);assert.equal(aggregate.totals.quotaBlocked,1)
 assert.equal(aggregate.latency.sampleCount,3);assert.equal(aggregate.latency.p50Ms,30)
})

test('real usage logs normalize PostgreSQL timestamps and paginate without duplicate records',async()=>{
 await owner.query("INSERT INTO relief.request_events(request_id,occurred_at,endpoint,method,status_code,latency_ms) SELECT gen_random_uuid(),now()-make_interval(secs=>s.n),'/chat','POST',200,5 FROM generate_series(1,3) s(n)")
 const logs=createPgRequestLogs(app),window={from:new Date(Date.now()-60000),to:new Date(Date.now()+60000)}
 const first=buildLogsResponse(await logs.list({filter:window,limit:2,cursor:null}),window,{limit:2},new Date())
 assert.equal(first.entries.length,2);assert.ok(first.nextCursor)
 const second=buildLogsResponse(await logs.list({filter:window,limit:2,cursor:decodeLogCursor(first.nextCursor!)}),window,{limit:2},new Date())
 assert.equal(second.entries.length,1);assert.equal(second.nextCursor,null)
 assert.ok(first.entries.every(row=>typeof row.occurredAt==='string'))
 assert.ok(!first.entries.some(row=>row.requestId===second.entries[0]!.requestId))
})

test('admin maintenance is bounded, retry-safe, and leaves fresh logs and recovery receipts intact',async()=>{
 await assert.rejects(repo.command('status',developer),/FORBIDDEN/)
 await owner.query("INSERT INTO relief.request_events(request_id,occurred_at,endpoint,method,status_code,latency_ms) SELECT gen_random_uuid(),now()-interval '15 days','/chat','POST',200,5 FROM generate_series(1,502)")
 await owner.query("INSERT INTO relief.request_events(request_id,occurred_at,endpoint,method,status_code,latency_ms) VALUES(gen_random_uuid(),now(),'/chat','POST',200,5)")
 const requestId=randomUUID()
 const first=maintenanceResponseSchema.parse(await repo.command('maintain',admin,{requestId}))
 assert.equal(first.deletedLogs,500); assert.equal(first.more,true); assert.equal(first.status.overdue,true)
 assert.deepEqual(await repo.command('maintain',admin,{requestId}),first)
 const second=maintenanceResponseSchema.parse(await repo.command('maintain',admin,{requestId:randomUUID()}))
 assert.equal(second.deletedLogs,2); assert.equal(second.more,false); assert.equal(second.status.overdue,false)
 assert.equal((await owner.query('SELECT count(*) FROM relief.request_events')).rows[0].count,'1')
 await assert.rejects(app.query('SELECT * FROM relief.request_keys'),/permission denied/)
 const status=operationsStatusSchema.parse(await repo.command('status',admin))
 assert.equal(status.storageBytes,null);assert.equal(status.capacityBlocked,true)
})

test('archive preserves two complete releases, active recovery references, source dates and epoch',async()=>{
 // Disposable fixture only, as guarded by the loopback database URL above.
 await owner.query('TRUNCATE relief.sources,relief.embedding_profiles CASCADE')
 await owner.query('INSERT INTO relief.kb_state DEFAULT VALUES')
 const profile=(await owner.query("INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version) VALUES('gemini','retention-test',768,'1') RETURNING id")).rows[0].id
 const ids=[] as string[]
 for(let index=0;index<5;index++){
   const id=(await owner.query("INSERT INTO relief.releases(embedding_profile_id,manifest_hash,created_by,created_at) VALUES($1,repeat('a',64),$2,now()-interval '1 day'+make_interval(secs=>$3)) RETURNING id",[profile,admin,index])).rows[0].id
   ids.push(id)
   if(index<4)await owner.query("INSERT INTO relief.corpus_publications(epoch,release_id,actor_id,published_at) VALUES($1::integer,$2,$3,now()-interval '1 day'+make_interval(secs=>$1::integer))",[index+1,id,admin])
 }
 const versions=[] as string[]
 const vector=JSON.stringify(Array.from({length:768},(_,index)=>index===0?1:0))
 for(const disaster of (await owner.query('SELECT id FROM relief.disasters ORDER BY id')).rows){
   const source=(await owner.query("INSERT INTO relief.sources(manifest_id,method) VALUES($1,'file') RETURNING id",[randomUUID()])).rows[0].id
   const version=(await owner.query("INSERT INTO relief.source_versions(source_id,content_hash,extraction_version,cleaned_text,title,retrieved_at,review_state,reviewed_by,reviewed_at) VALUES($1,repeat('b',64),'test','Synthetic retained text','Synthetic retention source',now(),'approved',$2,'2026-11-01') RETURNING id",[source,admin])).rows[0].id
   versions.push(version)
   await owner.query('INSERT INTO relief.source_disasters VALUES($1,$2)',[version,disaster.id])
   const chunk=(await owner.query("INSERT INTO relief.chunks(source_version_id,chunker_version,ordinal,text,text_hash,locator,embedding_input_hash) VALUES($1,'test',0,'Synthetic retained text',repeat('c',64),'Passage 1',repeat('d',64)) RETURNING id",[version])).rows[0].id
   await owner.query("INSERT INTO relief.chunk_embeddings VALUES($1,$2,$3,now()-interval '1 day')",[chunk,profile,vector])
   for(const id of ids){await owner.query('INSERT INTO relief.release_sources VALUES($1,$2)',[id,version]);await owner.query('INSERT INTO relief.release_chunks VALUES($1,$2,$3,$4)',[id,chunk,version,disaster.id])}
 }
 for(let index=0;index<4;index++) await owner.query('UPDATE relief.releases SET status=$1 WHERE id=$2',[index===3?'published':'retired',ids[index]])
 const unused=(await owner.query("INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version) VALUES('gemini','unused-test-profile',768,'1') RETURNING id")).rows[0].id
 await owner.query("INSERT INTO relief.chunk_embeddings SELECT chunk_id,$1,embedding,now()-interval '1 day' FROM relief.chunk_embeddings WHERE profile_id=$2",[unused,profile])
 await owner.query('UPDATE relief.kb_state SET active_release_id=$1,epoch=4',[ids[3]])
 await owner.query("INSERT INTO relief.recovery_jobs(source_release_id,target_release_id,expected_epoch,status,total,created_by) VALUES($1,$2,4,'building',1,$3)",[ids[0],ids[4],admin])
 const input={requestId:randomUUID(),expectedEpoch:4,confirmation:'ARCHIVE'}
 const first=archiveResponseSchema.parse(await repo.command('archive',admin,input))
 assert.deepEqual(first.archivedReleaseIds,[ids[1]])
 assert.equal(first.deletedEmbeddings,2)
 assert.deepEqual(await repo.command('archive',admin,input),first)
 await assert.rejects(repo.command('archive',admin,{...input,expectedEpoch:5}),/REQUEST_CONFLICT/)
 await assert.rejects(repo.command('archive',admin,{...input,requestId:randomUUID(),expectedEpoch:5}),/KB_CHANGED/)
 await owner.query("UPDATE relief.recovery_jobs SET status='cancelled' WHERE target_release_id=$1",[ids[4]])
 const second=archiveResponseSchema.parse(await repo.command('archive',admin,{...input,requestId:randomUUID()}))
 assert.deepEqual(second.archivedReleaseIds,[ids[0]])
 assert.equal((await owner.query("SELECT count(*) FROM relief.releases WHERE status IN ('published','retired')")).rows[0].count,'2')
 const state=(await owner.query('SELECT active_release_id,epoch FROM relief.kb_state')).rows[0]
 assert.equal(state.epoch,4);assert.equal(state.active_release_id,ids[3])
 assert.equal((await owner.query('SELECT count(*) FROM relief.corpus_publications')).rows[0].count,'4')
 assert.equal((await owner.query('SELECT count(*) FROM relief.chunk_embeddings')).rows[0].count,'2')
 const reviewed=await owner.query('SELECT reviewed_at FROM relief.source_versions WHERE id=ANY($1)',[versions])
 assert.ok(reviewed.rows.every(row=>row.reviewed_at.toISOString()==='2026-11-01T00:00:00.000Z'))
 assert.equal((await owner.query('SELECT count(*) FROM relief.release_chunks WHERE release_id=$1',[ids[3]])).rows[0].count,'2')
 await assert.rejects(app.query("SELECT relief.operations_command_v9('status',$1,'{}')",[admin]),/permission denied/)
})
