// Black-box hosted evaluation: uses only the public API, never operator credentials.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {chatResponseSchema,appealReviewResponseSchema,comparisonResponseSchema,corpusSnapshotSchema} from '@reliefcheck/contracts'
import {aiEvaluationSetSchema,supplementalHeldoutSetSchema,assessCase,type EvaluationLabel} from './evaluate.js'

const args=process.argv.slice(2),[origin,input,output]=args.filter(a=>!a.startsWith('--'))
if(!origin||!input||!output)throw new Error('Usage: eval:hosted <origin> <AI-labels.json> <new-results.json> --split=development|heldout [--baseline=development.json]')
const base=new URL(origin)
if(base.origin!==origin||!['https:','http:'].includes(base.protocol))throw new Error('Use an exact HTTP(S) origin without a trailing slash or path')
const split=args.find(a=>a.startsWith('--split='))?.slice(8)??'development'
if(!['development','heldout'].includes(split))throw new Error('Invalid split')
const raw=await readFile(input,'utf8'),parsedLabels=JSON.parse(raw),labelHash=createHash('sha256').update(raw).digest('hex')
// A human-authored supplement is held-out only and binds to the development labels' hash.
const supplemental=parsedLabels?.kind==='supplemental-heldout'?supplementalHeldoutSetSchema.parse(parsedLabels):null
const labels=supplemental??aiEvaluationSetSchema.parse(parsedLabels)
if(supplemental&&split!=='heldout')throw new Error('Supplemental labels are held-out only; measure development with the labels they bind to')
const baselineLabelHash=supplemental?supplemental.developmentLabelsSha256:labelHash
const retrievalOnly=args.includes('--retrieval-only')
const allCases:EvaluationLabel[]=labels.cases
const selectedCases=allCases.filter(c=>c.split===split&&(!retrievalOnly||(c.answerable&&c.workflow.kind==='chat'&&(c.workflow.request.mode??'factual')==='factual')))
if(retrievalOnly&&!selectedCases.length)throw new Error('No answerable factual cases to measure')
const resumePath=args.find(a=>a.startsWith('--resume-from='))?.slice(14)
let resumedRows: unknown[]=[]
let resumeMetadata: unknown
if(resumePath){
 const priorRaw=await readFile(resumePath,'utf8'),prior=JSON.parse(priorRaw)
 if(prior.completed||prior.origin!==origin||prior.split!==split||prior.labelHash!==labelHash||prior.releaseId!==labels.releaseId||prior.epoch!==labels.epoch||!Array.isArray(prior.rows)||prior.rows.length>=selectedCases.length)throw new Error('Resume needs an incomplete matching checkpoint')
 if(prior.rows.some((row:{id:string},i:number)=>row.id!==selectedCases[i]?.id))throw new Error('Checkpoint cases are not a recorded prefix')
 resumedRows=[...prior.rows]
 // A missing response may have completed on the server. Never automatically resend it.
 // Older checkpoints did not name the in-flight case; conservatively skip the next one.
 const uncertain=prior.inFlightCaseId?selectedCases.find(c=>c.id===prior.inFlightCaseId):selectedCases[resumedRows.length]
 if(uncertain&&!prior.rows.some((row:{id:string})=>row.id===uncertain.id)){
  if(uncertain.id!==selectedCases[resumedRows.length]?.id)throw new Error('Unexpected interrupted case')
  resumedRows.push({id:uncertain.id,statusPass:false,errorCode:'UNCERTAIN_REQUEST_NOT_RETRIED',uncertain:true,found:0,total:uncertain.expectedPassages.length,recall:uncertain.expectedPassages.length?0:null})
 }
 resumeMetadata={path:resumePath,sha256:createHash('sha256').update(priorRaw).digest('hex'),priorFailure:prior.failure,uncertainCaseId:uncertain?.id}
}
if(split==='heldout'){
 const path=args.find(a=>a.startsWith('--baseline='))?.slice(11)
 if(!path)throw new Error('Held-out evaluation requires a frozen development baseline')
 const baseline=JSON.parse(await readFile(path,'utf8'))
 if(baseline.split!=='development'||baseline.origin!==origin||baseline.labelHash!==baselineLabelHash||!baseline.completed)throw new Error('Baseline is incomplete or uses different labels/origin')
 if(baseline.releaseId!==labels.releaseId||baseline.epoch!==labels.epoch)throw new Error('Baseline measured a different release')
 if(retrievalOnly&&!baseline.independentRetrievalMeasured)throw new Error('Retrieval-only held-out runs need a retrieval-only development baseline')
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
const report:{[key:string]:unknown;rows:unknown[]}={origin,split,labelHash,releaseId:labels.releaseId,epoch:labels.epoch,labelReview:supplemental?'human':'ai',...(supplemental?{developmentLabelsSha256:supplemental.developmentLabelsSha256}:{}),startedAt:new Date().toISOString(),completed:false,
 measurement:retrievalOnly?'selected published passages with generation disabled; exact passage hashes checked when labeled':'public response evidence after generation',
 declaredModels:{embedding:labels.embeddingModel,generation:labels.generationModel},modelIdentityVerified:false,
 independentRetrievalMeasured:retrievalOnly,statusChecksApplicable:!retrievalOnly,humanSupportReviewComplete:false,releaseAccepted:false,...(resumeMetadata?{resumedFrom:resumeMetadata}:{}),rows:resumedRows}
await writeFile(target,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
try{
 for(const label of selectedCases.slice(resumedRows.length)){
  report.inFlightCaseId=label.id
  const started=performance.now(),workflow=label.workflow
  const path=workflow.kind==='chat'?'/api/v1/chat':workflow.kind==='appeal'?'/api/v1/appeals/review':'/api/v1/channels/compare'
  const body=workflow.kind==='comparison'?workflow.request:{...workflow.request,requestId:randomUUID(),...(retrievalOnly?{evidenceOnly:true}:{})}
  const result=await request(path,body)
  if(result.httpStatus!==200){report.rows.push({id:label.id,httpStatus:result.httpStatus,transportRequestId:result.transportRequestId,errorCode:result.value?.error?.code??'UNKNOWN',statusPass:false,latencyMs:Math.round(performance.now()-started)})}
  else {
   const answer=workflow.kind==='chat'?chatResponseSchema.parse(result.value):workflow.kind==='appeal'?appealReviewResponseSchema.parse(result.value):comparisonResponseSchema.parse(result.value)
   if(retrievalOnly&&(!('evidenceOnly' in answer)||answer.evidenceOnly!==true||!('claims' in answer)||answer.claims.length))throw new Error('Server did not disable generation for retrieval measurement')
   if(answer.snapshot.releaseId!==labels.releaseId||answer.snapshot.epoch!==labels.epoch)throw new Error('A case returned a different snapshot')
   const status='status' in answer?answer.status:'result' in answer?answer.result.status:'comparison'
   report.rows.push({...assessCase(label,{status,citations:answer.citations,...('claims' in answer?{claims:answer.claims}:{})}),httpStatus:200,transportRequestId:result.transportRequestId,actualStatus:status,retrievalMode:'retrievalMode' in answer?answer.retrievalMode:'registry',answer,latencyMs:Math.round(performance.now()-started)})
  }
  await checkSnapshot()
  delete report.inFlightCaseId
  await writeFile(target,JSON.stringify(report,null,2)+'\n')
  console.log(`Recorded ${label.id} (${report.rows.length}/${selectedCases.length}).`)
 }
 const rows=report.rows as Array<{id:string;statusPass:boolean;unexpectedSources?:string[];inventedCitation?:boolean;total?:number;recall?:number|null;found?:number;retrievalMode?:string;uncertain?:boolean}>
 const positives=rows.filter(r=>(r.total??0)>0)
 const factual=positives.filter(row=>{
  const label=selectedCases.find(c=>c.id===row.id)
  return label?.workflow.kind==='chat'&&(label.workflow.request.mode??'factual')==='factual'
 })
 const registry=positives.filter(row=>!factual.includes(row))
 Object.assign(report,{completed:true,finishedAt:new Date().toISOString(),caseCount:rows.length,statusPassCount:rows.filter(r=>r.statusPass).length,
  machinePass:rows.every(r=>(retrievalOnly?r.total!>0&&r.found===r.total&&r.retrievalMode==='hybrid':r.statusPass)&&!r.unexpectedSources?.length&&!r.inventedCitation),
  returnedEvidenceRecallAt6:positives.length?positives.reduce((sum,r)=>sum+(r.recall??0),0)/positives.length:null,
  allRequiredReturned:positives.filter(r=>r.found===r.total).length,answerableCount:positives.length,
  factualExpectedCaseCount:factual.length,factualObservedCaseCount:factual.filter(r=>!r.uncertain).length,
  returnedFactualEvidenceRecallAt6:factual.length?factual.reduce((sum,r)=>sum+(r.recall??0),0)/factual.length:null,
  registryEvidenceCaseCount:registry.length,registryAllRequiredReturned:registry.filter(r=>r.found===r.total).length,
  uncertainCaseCount:report.rows.filter(r=>(r as {uncertain?:boolean}).uncertain).length})
}catch(error){report.failure=error instanceof Error?error.message:'Hosted evaluation failed';process.exitCode=1}
await writeFile(target,JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({completed:report.completed,caseCount:report.caseCount,statusPassCount:report.statusPassCount,returnedEvidenceRecallAt6:report.returnedEvidenceRecallAt6,machinePass:report.machinePass,failure:report.failure}))
if(!report.completed||!report.machinePass)process.exitCode=1
