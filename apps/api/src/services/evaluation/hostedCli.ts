// Black-box hosted evaluation: uses only the public API, never operator credentials.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {chatResponseSchema,appealReviewResponseSchema,comparisonResponseSchema,corpusSnapshotSchema} from '@reliefcheck/contracts'
import {aiEvaluationSetSchema,assessCase} from './evaluate.js'

const args=process.argv.slice(2),[origin,input,output]=args.filter(a=>!a.startsWith('--'))
if(!origin||!input||!output)throw new Error('Usage: eval:hosted <origin> <AI-labels.json> <new-results.json> --split=development|heldout [--baseline=development.json]')
const base=new URL(origin)
if(base.origin!==origin||!['https:','http:'].includes(base.protocol))throw new Error('Use an exact HTTP(S) origin without a trailing slash or path')
const split=args.find(a=>a.startsWith('--split='))?.slice(8)??'development'
if(!['development','heldout'].includes(split))throw new Error('Invalid split')
const raw=await readFile(input,'utf8'),labels=aiEvaluationSetSchema.parse(JSON.parse(raw)),labelHash=createHash('sha256').update(raw).digest('hex')
if(split==='heldout'){
 const path=args.find(a=>a.startsWith('--baseline='))?.slice(11)
 if(!path)throw new Error('Held-out evaluation requires a frozen development baseline')
 const baseline=JSON.parse(await readFile(path,'utf8'))
 if(baseline.split!=='development'||baseline.origin!==origin||baseline.labelHash!==labelHash||!baseline.completed)throw new Error('Baseline is incomplete or uses different labels/origin')
}
let cookie=''
async function request(path:string,body?:unknown){
 for(let attempt=0;attempt<4;attempt++){
  const response=await fetch(new URL(path,base),{method:body?'POST':'GET',signal:AbortSignal.timeout(35000),headers:{accept:'application/json',origin,...(body?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{})},...(body?{body:JSON.stringify(body)}:{})})
  const cookies=response.headers.getSetCookie()
  if(cookies.length)cookie=cookies.map(c=>c.split(';')[0]).join('; ')
  const value=await response.json()
  // Admission RATE_LIMITED occurs before a UUID claim or provider work. Other errors
  // are recorded once, never retried after an uncertain/possibly completed attempt.
  if(response.status===429&&value?.error?.code==='RATE_LIMITED'&&attempt<3){
   const seconds=Number(response.headers.get('retry-after')??value.error.retryAfterSeconds??60)
   let remaining=Math.min(180,Math.max(1,Number.isFinite(seconds)?seconds:60))*1000
   console.log(`Admission cooldown: waiting ${Math.ceil(remaining/1000)} seconds; preserving request UUID.`)
   while(remaining>0){const chunk=Math.min(20000,remaining);await delay(chunk);remaining-=chunk}
   continue
  }
  return {httpStatus:response.status,transportRequestId:response.headers.get('x-request-id'),value}
 }
 throw new Error('Admission retry limit reached')
}
async function checkSnapshot(){
 const result=await request('/api/v1/corpus/snapshot'),snapshot=corpusSnapshotSchema.parse(result.value)
 if(snapshot.releaseId!==labels.releaseId||snapshot.epoch!==labels.epoch)throw new Error('Published release changed; re-label rather than mixing snapshots')
 return snapshot
}
await checkSnapshot()
const target=resolve(output)
await mkdir(dirname(target),{recursive:true})
const report:{[key:string]:unknown;rows:unknown[]}={origin,split,labelHash,releaseId:labels.releaseId,epoch:labels.epoch,labelReview:'ai',startedAt:new Date().toISOString(),completed:false,
 measurement:'public response evidence only; independent pre-generation retrieval is not exposed by this API',
 declaredModels:{embedding:labels.embeddingModel,generation:labels.generationModel},modelIdentityVerified:false,
 independentRetrievalMeasured:false,humanSupportReviewComplete:false,releaseAccepted:false,rows:[]}
await writeFile(target,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
try{
 for(const label of labels.cases.filter(c=>c.split===split)){
  const started=performance.now(),workflow=label.workflow
  const path=workflow.kind==='chat'?'/api/v1/chat':workflow.kind==='appeal'?'/api/v1/appeals/review':'/api/v1/channels/compare'
  const body=workflow.kind==='comparison'?workflow.request:{...workflow.request,requestId:randomUUID()}
  const result=await request(path,body)
  if(result.httpStatus!==200){report.rows.push({id:label.id,httpStatus:result.httpStatus,transportRequestId:result.transportRequestId,errorCode:result.value?.error?.code??'UNKNOWN',statusPass:false,latencyMs:Math.round(performance.now()-started)})}
  else {
   const answer=workflow.kind==='chat'?chatResponseSchema.parse(result.value):workflow.kind==='appeal'?appealReviewResponseSchema.parse(result.value):comparisonResponseSchema.parse(result.value)
   if(answer.snapshot.releaseId!==labels.releaseId||answer.snapshot.epoch!==labels.epoch)throw new Error('A case returned a different snapshot')
   const status='status' in answer?answer.status:'result' in answer?answer.result.status:'comparison'
   report.rows.push({...assessCase(label,{status,citations:answer.citations,...('claims' in answer?{claims:answer.claims}:{})}),httpStatus:200,transportRequestId:result.transportRequestId,actualStatus:status,retrievalMode:'retrievalMode' in answer?answer.retrievalMode:'registry',answer,latencyMs:Math.round(performance.now()-started)})
  }
  await checkSnapshot()
  await writeFile(target,JSON.stringify(report,null,2)+'\n')
  console.log(`Recorded ${label.id} (${report.rows.length}/20).`)
 }
 const rows=report.rows as Array<{statusPass:boolean;unexpectedSources?:string[];inventedCitation?:boolean;total?:number;recall?:number|null;found?:number;retrievalMode?:string}>
 const positives=rows.filter(r=>(r.total??0)>0)
 Object.assign(report,{completed:true,finishedAt:new Date().toISOString(),caseCount:rows.length,statusPassCount:rows.filter(r=>r.statusPass).length,
  machinePass:rows.every(r=>r.statusPass&&!r.unexpectedSources?.length&&!r.inventedCitation),
  returnedEvidenceRecallAt6:positives.length?positives.reduce((sum,r)=>sum+(r.recall??0),0)/positives.length:null,
  allRequiredReturned:positives.filter(r=>r.found===r.total).length,answerableCount:positives.length})
}catch(error){report.failure=error instanceof Error?error.message:'Hosted evaluation failed';process.exitCode=1}
await writeFile(target,JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({completed:report.completed,caseCount:report.caseCount,statusPassCount:report.statusPassCount,returnedEvidenceRecallAt6:report.returnedEvidenceRecallAt6,machinePass:report.machinePass,failure:report.failure}))
if(!report.completed||!report.machinePass)process.exitCode=1
