import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createPool } from '../../db/pool.js'
import { createPublishedCorpus } from '../../db/publishedCorpus.js'
import { loadConfig } from '../../config/env.js'
import { createPgOperations,createProviderAdmission } from '../operations.js'
import { createGeminiClient } from '../../adapters/gemini/geminiClient.js'
import { answerQuestion } from '../generation/answerQuestion.js'
import { reviewAppeal } from '../registry/reviewAppeal.js'
import { compareChannels } from '../registry/compareChannels.js'
import { RETRIEVAL_CONFIG } from '../retrieval/retriever.js'
import { evaluationSetSchema,aiEvaluationSetSchema,assessCase } from './evaluate.js'

const flags=process.argv.slice(2).filter(value=>value.startsWith('--'))
const [command,input,output]=process.argv.slice(2).filter(value=>!value.startsWith('--'))
const config=loadConfig()
const operatorReadOnly=command==='prepare'&&flags.includes('--operator-readonly')&&!!process.env.CORPUS_OPERATOR_DATABASE_URL
const database=config.database??(operatorReadOnly?{url:process.env.CORPUS_OPERATOR_DATABASE_URL!,caCert:process.env.DATABASE_CA_CERT}:null)
if(!database) throw new Error('DATABASE_URL must use the restricted application role. Only prepare supports explicit --operator-readonly.')
const pool=createPool(database)
const reader=await pool.connect()
try {
 if(operatorReadOnly) await reader.query('BEGIN READ ONLY')
 const corpus=createPublishedCorpus(reader), active=await corpus.retrieval.activeCorpus()
 if(!active) throw new Error('A reviewed published release is required')
 if(command==='prepare'){
   if(!input) throw new Error('Usage: eval prepare <output.json>')
   const disasters=await corpus.listDisasters()
   const categories=['factual','spanish','warning','unknown','ambiguity','historical','comparison','unrelated','injection','current'] as const
   const cases=['development','heldout'].flatMap((split)=>disasters.disasters.slice(0,2).flatMap((disaster,index)=>categories.map((category,offset)=>({
     id:`${split==='development'?'D':'H'}${String(index*10+offset+1).padStart(2,'0')}`,split,category,
     workflow:{kind:'chat',request:{requestId:randomUUID(),disasterId:disaster.id,question:`REPLACE with a human-authored ${category} question for ${disaster.name}`}},
     answerable:null,expectedStatus:null,expectedPassages:[],allowedSourceVersionIds:[],requiredFacts:[],prohibitedClaims:[],acceptableAbstention:null,
     review:{reviewer:null,reviewedAt:null,humanReviewed:false},
   }))))
   await save(input,{releaseId:active.snapshot.releaseId,epoch:active.snapshot.epoch,profileId:active.embeddingProfile.id,embeddingModel:active.embeddingProfile.model,generationModel:config.gemini?.generationModel??'UNCONFIGURED',semanticSimilarityFloor:RETRIEVAL_CONFIG.semanticSimilarityFloor,cases})
   console.log('Prepared 40 unreviewed cases. Complete labels against published passages before running evaluation. No inference performed.')
 }else if(command==='run'){
   if(!input||!output) throw new Error('Usage: eval run <reviewed-labels.json> <results.json> [--split=development|heldout] [--live --quota-confirmed]')
   const aiReviewed=flags.includes('--ai-reviewed')
   const labels=(aiReviewed?aiEvaluationSetSchema:evaluationSetSchema).parse(JSON.parse(await readFile(input,'utf8')))
   if(labels.releaseId!==active.snapshot.releaseId||labels.epoch!==active.snapshot.epoch||labels.profileId!==active.embeddingProfile.id||labels.embeddingModel!==active.embeddingProfile.model) throw new Error('Evaluation release/profile changed. Re-label explicitly.')
   const live=flags.includes('--live')
   if(live&&(!flags.includes('--quota-confirmed')||!config.gemini||!config.quotas)) throw new Error('Live evaluation requires current free-tier capacity confirmation and configured quotas/models.')
   if(live&&labels.generationModel!==config.gemini!.generationModel) throw new Error('Generation model differs from frozen labels')
   const split=flags.find(f=>f.startsWith('--split='))?.split('=')[1]??'development'
   if(!['development','heldout'].includes(split)) throw new Error('Invalid split')
   const retrievalConfig={...RETRIEVAL_CONFIG,semanticSimilarityFloor:labels.semanticSimilarityFloor}
   if(split==='heldout'){
     const baselinePath=flags.find(f=>f.startsWith('--baseline='))?.slice('--baseline='.length)
     if(!baselinePath) throw new Error('Held-out runs require --baseline=<frozen-development-results.json>')
     const baseline=JSON.parse(await readFile(baselinePath,'utf8'))
     if(baseline.split!=='development'||baseline.release?.snapshot?.releaseId!==labels.releaseId||baseline.release?.snapshot?.epoch!==labels.epoch||baseline.models?.generation!==labels.generationModel||baseline.models?.embedding!==labels.embeddingModel||JSON.stringify(baseline.config)!==JSON.stringify(retrievalConfig)) throw new Error('Held-out configuration differs from the frozen development baseline')
   }
   const gemini=live?createGeminiClient(config.gemini!,createProviderAdmission(createPgOperations(pool),config.quotas!)):null
   const rows=[]
   for(const label of labels.cases.filter(c=>c.split===split)){
     const started=performance.now()
     if(label.workflow.kind==='chat'){
       const deps={retrieval:corpus.retrieval,appealRegistry:corpus.appealRegistry,comparison:corpus.comparison,embedder:gemini?.embedder??null,generator:gemini?.generator??null,config:retrievalConfig}
       // Capture selected evidence before synthesis independently from the generator's citations.
       const retrieval=await answerQuestion({...deps,generator:null},label.workflow.request,AbortSignal.timeout(25000))
       const retrievalLatencyMs=performance.now()-started, fullStarted=performance.now()
       const result=gemini?await answerQuestion(deps,label.workflow.request,AbortSignal.timeout(25000)):retrieval
       if(result.kind!=='answered'||retrieval.kind!=='answered') throw new Error(`Case ${label.id} did not return an answer: ${result.kind}`)
       const assessed=assessCase(label,{status:result.response.status,citations:retrieval.response.citations,claims:result.response.claims})
       // Validate generated references against the citations actually returned with those claims.
       const generated=assessCase(label,result.response)
       assessed.inventedCitation=generated.inventedCitation
       assessed.unexpectedSources=[...new Set([...assessed.unexpectedSources,...generated.unexpectedSources])]
       rows.push({...assessed,retrievalMode:retrieval.response.retrievalMode,answer:result.response,retrievalLatencyMs,latencyMs:gemini?performance.now()-fullStarted:retrievalLatencyMs})
     }else if(label.workflow.kind==='appeal'){
       const result=await reviewAppeal(corpus.appealRegistry,label.workflow.request)
       if(result.kind!=='reviewed') throw new Error(`Case ${label.id}: ${result.kind}`)
       rows.push({...assessCase(label,{status:result.response.result.status,citations:result.response.citations}),retrievalMode:'registry',answer:result.response,latencyMs:performance.now()-started})
     }else{
       const result=await compareChannels(corpus.comparison,label.workflow.request)
       if(result.kind!=='ok'&&result.kind!=='invalid') throw new Error(`Case ${label.id}: ${result.kind}`)
       rows.push({...assessCase(label,{status:result.kind==='ok'?'comparison':result.code,citations:result.kind==='ok'?result.response.citations:[]}),retrievalMode:'registry',answer:result.kind==='ok'?result.response:null,latencyMs:performance.now()-started})
     }
     const latest=await corpus.retrieval.currentSnapshot()
     if(latest?.releaseId!==labels.releaseId||latest.epoch!==labels.epoch) throw new Error('Release changed during evaluation')
   }
   const factual=rows.filter(r=>r.total>0&&r.retrievalMode!=='registry')
   const recall=factual.length?factual.reduce((sum,row)=>sum+(row.recall??0),0)/factual.length:null
   const machinePass=rows.every(r=>r.statusPass&&!r.inventedCitation&&!r.unexpectedSources.length)
   const hybridComplete=live&&factual.length>0&&factual.every(r=>r.retrievalMode==='hybrid')
   await save(output,{release:active,models:{embedding:labels.embeddingModel,generation:labels.generationModel},config:retrievalConfig,split,live,
     caseCount:rows.length,recallAt6:recall,allRequiredRetrieved:factual.filter(r=>r.found===r.total).length,
     machinePass,labelReview:aiReviewed?'ai':'human',humanSupportReviewComplete:false,releaseAccepted:false,
     hybridComplete,rows})
   console.log('Saved measured results and pending human support review. Release acceptance requires completed review and all release gates.')
   if(!machinePass||!hybridComplete||recall===null||recall<.9) process.exitCode=1
 }else throw new Error('Use prepare or run')
}catch(error){
 console.error(error instanceof Error&&error.name==='ZodError'?'Evaluation labels are incomplete or invalid. AI labels require --ai-reviewed; all required categories are mandatory.':error instanceof Error?error.message:'Evaluation failed')
 process.exitCode=1
}finally{if(operatorReadOnly)await reader.query('ROLLBACK');reader.release();await pool.end()}
async function save(path:string,value:unknown){const target=resolve(path);await mkdir(dirname(target),{recursive:true});await writeFile(target,JSON.stringify(value,null,2)+'\n',{flag:'wx'})}
