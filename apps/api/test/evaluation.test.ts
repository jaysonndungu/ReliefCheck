import test from 'node:test'
import assert from 'node:assert/strict'
import { passageRecall,evaluationCaseSchema } from '../src/services/evaluation/evaluate.js'
const source='11111111-1111-4111-8111-111111111111'
test('Recall@6 counts exact reviewed passages once, with the correct denominator',()=>{
 const result=passageRecall([{sourceVersionId:source,locator:'Page 1'},{sourceVersionId:source,locator:'Page 2'}],[{sourceVersionId:source,locator:'Page 1'},{sourceVersionId:source,locator:'Page 1'}])
 assert.deepEqual(result,{found:1,total:2,recall:.5})
 assert.equal(passageRecall([],[]).recall,null)
})
test('unreviewed generated case templates cannot become evaluation gold labels',()=>{
 assert.equal(evaluationCaseSchema.safeParse({review:{reviewer:null,humanReviewed:false}}).success,false)
})
