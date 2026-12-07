import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { passageRecall,evaluationCaseSchema,evaluationSetSchema,aiEvaluationSetSchema } from '../src/services/evaluation/evaluate.js'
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
