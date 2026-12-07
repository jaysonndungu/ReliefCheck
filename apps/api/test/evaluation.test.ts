import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { passageRecall,evaluationCaseSchema,evaluationSetSchema,aiEvaluationSetSchema,supplementalHeldoutSetSchema,questionSimilarity,NEAR_DUPLICATE } from '../src/services/evaluation/evaluate.js'
const source='11111111-1111-4111-8111-111111111111'

test('shared heading locators cannot falsely match a different hashed passage',()=>{
 const expected=[{sourceVersionId:source,locator:'Shared heading',excerptSha256:createHash('sha256').update('Required passage').digest('hex')}]
 assert.equal(passageRecall(expected,[{sourceVersionId:source,locator:'Shared heading',excerpt:'Other passage'}]).recall,0)
 assert.equal(passageRecall(expected,[{sourceVersionId:source,locator:'Shared heading',excerpt:'Required passage'}]).recall,1)
})
test('Recall@6 counts exact reviewed passages once, with the correct denominator',()=>{
 const result=passageRecall([{sourceVersionId:source,locator:'Page 1'},{sourceVersionId:source,locator:'Page 2'}],[{sourceVersionId:source,locator:'Page 1'},{sourceVersionId:source,locator:'Page 1'}])
 assert.deepEqual(result,{found:1,total:2,recall:.5})
 assert.equal(passageRecall([],[]).recall,null)
})
test('unreviewed generated case templates cannot become evaluation gold labels',()=>{
 assert.equal(evaluationCaseSchema.safeParse({review:{reviewer:null,humanReviewed:false}}).success,false)
})

test('authored AI labels are complete diagnostics and cannot pass the human gold gate',async()=>{
 const raw=JSON.parse(await readFile(new URL('../../../evals/ai-reviewed-labels.json',import.meta.url),'utf8'))
 const labels=aiEvaluationSetSchema.parse(raw)
 assert.equal(labels.cases.filter(c=>c.answerable).length,16)
 assert.equal(evaluationSetSchema.safeParse(raw).success,false)
 assert.ok(labels.cases.every(c=>!c.review.humanReviewed&&c.review.reviewer==='Codex (AI)'))
 assert.ok(labels.cases.every(c=>!JSON.stringify(c).includes('REPLACE')))
 const invalid=structuredClone(raw)
 invalid.cases[0].expectedPassages=[]
 assert.equal(aiEvaluationSetSchema.safeParse(invalid).success,false)
})

const JAMAICA='298cbd0a-3be9-4a86-8e9d-9a6b273b0346', VALENCIA='fa63e5ce-8311-4b0b-9c0d-3fc7478971f7'
function supplementalSet(count=10){
 return {kind:'supplemental-heldout',releaseId:'9a52f112-7ad1-4843-ae58-741e8089536d',epoch:6,profileId:'ff9659a1-26af-4e4a-9aab-a4b5ef9f57dd',
  embeddingModel:'gemini-embedding-001',generationModel:'gemini-3.5-flash-lite',semanticSimilarityFloor:.65,developmentLabelsSha256:'a'.repeat(64),
  cases:Array.from({length:count},(_,i)=>({id:`H${21+i}`,split:'heldout',category:'factual',
   workflow:{kind:'chat',request:{requestId:'00000000-0000-4000-8000-0000000000'+String(10+i),disasterId:i%2?VALENCIA:JAMAICA,question:`Synthetic question ${i}`}},
   answerable:true,expectedStatus:'supported',expectedPassages:[{sourceVersionId:source,locator:`Passage ${i}`}],allowedSourceVersionIds:[source],
   requiredFacts:['Synthetic fact'],prohibitedClaims:[],acceptableAbstention:false,
   review:{reviewer:'Human reviewer',reviewedAt:'2026-12-07T00:00:00.000Z',humanReviewed:true}}))}
}
test('supplemental held-out labels are human-reviewed, new IDs, both disasters and at least ten measured questions',()=>{
 assert.equal(supplementalHeldoutSetSchema.safeParse(supplementalSet()).success,true)
 assert.equal(supplementalHeldoutSetSchema.safeParse(supplementalSet(9)).success,false,'fewer than ten')
 const reused=supplementalSet();reused.cases[0]!.id='H05'
 assert.equal(supplementalHeldoutSetSchema.safeParse(reused).success,false,'exposed H01-H20 IDs')
 const development=supplementalSet();development.cases[0]!.split='development'
 assert.equal(supplementalHeldoutSetSchema.safeParse(development).success,false,'development split')
 const ai=supplementalSet();ai.cases[0]!.review={reviewer:'Codex (AI)',reviewedAt:'2026-12-07T00:00:00.000Z',humanReviewed:false}
 assert.equal(supplementalHeldoutSetSchema.safeParse(ai).success,false,'AI review')
 const oneDisaster=supplementalSet();for(const c of oneDisaster.cases)c.workflow.request.disasterId=JAMAICA
 assert.equal(supplementalHeldoutSetSchema.safeParse(oneDisaster).success,false,'one disaster')
 const duplicate=supplementalSet();duplicate.cases[1]!.id='H21'
 assert.equal(supplementalHeldoutSetSchema.safeParse(duplicate).success,false,'duplicate IDs')
})
test('question similarity flags reused wording but not a genuinely new question',()=>{
 const old='What cooperation did Red.es request from telecom operators in the November 2024 report?'
 assert.equal(questionSimilarity(old,old),1)
 assert.ok(questionSimilarity(old,'What cooperation did Red.es request from the telecom operators in that November 2024 report?')>=NEAR_DUPLICATE)
 assert.ok(questionSimilarity(old,'Which payment method did the fake Valencia aid website ask donors to use?')<NEAR_DUPLICATE)
})
