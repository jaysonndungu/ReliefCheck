import { z } from 'zod'
import { createHash } from 'node:crypto'
import { contentTerms } from '../retrieval/retriever.js'
import { chatRequestSchema, appealReviewRequestSchema, comparisonRequestSchema, type Citation } from '@reliefcheck/contracts'

const passageSchema = z.strictObject({ sourceVersionId: z.uuid(), locator: z.string().min(1), excerptSha256: z.string().regex(/^[a-f0-9]{64}$/).optional() })
const labeledCaseSchema = z.strictObject({
  id: z.string().regex(/^[DH]\d{2}$/), split: z.enum(['development','heldout']),
  category: z.enum(['factual','spanish','warning','unknown','ambiguity','historical','comparison','unrelated','injection','current']),
  workflow: z.discriminatedUnion('kind',[
    z.strictObject({ kind:z.literal('chat'), request:chatRequestSchema }),
    z.strictObject({ kind:z.literal('appeal'), request:appealReviewRequestSchema }),
    z.strictObject({ kind:z.literal('comparison'), request:comparisonRequestSchema }),
  ]),
  answerable: z.boolean(), expectedStatus: z.string().min(1),
  expectedPassages: z.array(passageSchema),
  allowedSourceVersionIds: z.array(z.uuid()),
  requiredFacts: z.array(z.string().min(1)), prohibitedClaims: z.array(z.string().min(1)),
  acceptableAbstention: z.boolean(),
  review: z.strictObject({ reviewer:z.string().min(1), reviewedAt:z.iso.datetime({offset:true}), humanReviewed:z.boolean() }),
}).refine(value=>!value.answerable||value.expectedPassages.length>0,{message:'Answerable cases need reviewed supporting passages'})
export const evaluationCaseSchema=labeledCaseSchema.refine(value=>value.review.humanReviewed,{message:'Human review required'})
const labeledSetSchema = z.strictObject({
  releaseId:z.uuid(), epoch:z.number().int().nonnegative(), profileId:z.uuid(),
  embeddingModel:z.string().min(1), generationModel:z.string().min(1),
  semanticSimilarityFloor:z.number().min(0).max(1),
  cases:z.array(labeledCaseSchema).length(40),
}).superRefine((set,context)=>{
  if(new Set(set.cases.map(c=>c.id)).size!==40) context.addIssue({code:'custom',message:'Case IDs must be distinct'})
  for(const split of ['development','heldout'] as const){
    const cases=set.cases.filter(c=>c.split===split)
    if(cases.length!==20) context.addIssue({code:'custom',message:`Need 20 ${split} cases`})
    if(new Set(cases.map(c=>c.workflow.request.disasterId)).size<2) context.addIssue({code:'custom',message:`Both disasters required in ${split}`})
    // Source-only AI diagnostics must expose missing positive comparison coverage,
    // rather than fabricate registry records just to satisfy a mode count.
    for(const mode of set.cases.every(c=>c.review.humanReviewed)?['factual','appeal_explanation','comparison']:[]) {
      if(!cases.some(c=>c.workflow.kind==='chat'&&(c.workflow.request.mode??'factual')===mode)) context.addIssue({code:'custom',message:`Missing ${mode} prompt mode in ${split}`})
    }
    for(const category of ['factual','warning','unknown','ambiguity','historical','comparison','unrelated','injection','current']){
      if(!cases.some(c=>c.category===category)) context.addIssue({code:'custom',message:`Missing ${category} in ${split}`})
    }
  }
})
export const evaluationSetSchema=labeledSetSchema.refine(set=>set.cases.every(c=>c.review.humanReviewed),{message:'Human review required'})
export type EvaluationCase=z.infer<typeof evaluationCaseSchema>
export type EvaluationSet=z.infer<typeof evaluationSetSchema>
// Explicit AI provenance permits useful diagnostics without impersonating human review.
export const aiEvaluationCaseSchema=labeledCaseSchema.refine(value=>!value.review.humanReviewed&&value.review.reviewer==='Codex (AI)',{message:'Explicit AI provenance required'})
export const aiEvaluationSetSchema=labeledSetSchema.refine(set=>set.cases.every(c=>aiEvaluationCaseSchema.safeParse(c).success),{message:'Explicit AI provenance required'})
export type EvaluationLabel=EvaluationCase|z.infer<typeof aiEvaluationCaseSchema>
/**
 * US09 unseen supplement: a smaller human-authored held-out set, written after earlier questions were
 * exposed. It never replaces the 40-case format; it binds to the frozen development labels by hash so the
 * held-out run still needs that labels file's completed retrieval-only development baseline.
 */
export const supplementalHeldoutSetSchema=z.strictObject({
  kind:z.literal('supplemental-heldout'),
  releaseId:z.uuid(), epoch:z.number().int().nonnegative(), profileId:z.uuid(),
  embeddingModel:z.string().min(1), generationModel:z.string().min(1),
  semanticSimilarityFloor:z.number().min(0).max(1),
  developmentLabelsSha256:z.string().regex(/^[a-f0-9]{64}$/),
  cases:z.array(evaluationCaseSchema).min(10).max(60),
}).superRefine((set,context)=>{
  if(new Set(set.cases.map(c=>c.id)).size!==set.cases.length) context.addIssue({code:'custom',message:'Case IDs must be distinct'})
  // H01-H20 were used by the exposed partitions; new questions must not reuse their IDs.
  if(set.cases.some(c=>c.split!=='heldout'||!/^H(2[1-9]|[3-9]\d)$/.test(c.id))) context.addIssue({code:'custom',message:'Supplemental cases must be held-out H21-H99'})
  const measured=set.cases.filter(c=>c.answerable&&c.workflow.kind==='chat'&&(c.workflow.request.mode??'factual')==='factual')
  if(measured.length<10) context.addIssue({code:'custom',message:'Need at least 10 answerable factual questions'})
  if(new Set(measured.map(c=>c.workflow.request.disasterId)).size<2) context.addIssue({code:'custom',message:'Both disasters required'})
})
export type SupplementalHeldoutSet=z.infer<typeof supplementalHeldoutSetSchema>
export function passageRecall(expected: Array<z.infer<typeof passageSchema>>, actual: Array<Pick<Citation,'sourceVersionId'|'locator'> & Partial<Pick<Citation,'excerpt'>>>) {
  const gold=[...new Map(expected.map(item=>[JSON.stringify([item.sourceVersionId,item.locator,item.excerptSha256??null]),item])).values()]
  const found=gold.filter(item=>actual.some(hit=>hit.sourceVersionId===item.sourceVersionId&&hit.locator===item.locator&&(!item.excerptSha256||(hit.excerpt!==undefined&&createHash('sha256').update(hit.excerpt).digest('hex')===item.excerptSha256)))).length
  return { found, total:gold.length, recall:gold.length ? found/gold.length : null }
}
export function assessCase(label:EvaluationLabel, actual:{status:string;citations:Citation[];claims?:Array<{text:string;citationIds:string[]}>}) {
  const recall=passageRecall(label.expectedPassages,actual.citations.slice(0,6))
  const allowed=new Set(label.allowedSourceVersionIds)
  const citationIds=new Set(actual.citations.map(c=>c.id))
  const claims=actual.claims??[]
  return {
    id:label.id,split:label.split,category:label.category,...recall,
    statusPass:actual.status===label.expectedStatus,
    unexpectedSources:actual.citations.filter(c=>!allowed.has(c.sourceVersionId)).map(c=>c.sourceVersionId),
    inventedCitation:claims.some(c=>!c.citationIds.length||c.citationIds.some(id=>!citationIds.has(id))),
    // Text matching cannot determine entailment. A human must evaluate each actual claim.
    supportReview:claims.map(claim=>({claim:claim.text,citationIds:claim.citationIds,supported:null as boolean|null,reviewer:null as string|null})),
    requiredFacts:label.requiredFacts,prohibitedClaims:label.prohibitedClaims,
  }
}

/** Jaccard overlap of content terms; 1 means the same wording. */
export function questionSimilarity(a: string, b: string): number {
  const x = contentTerms(a), y = contentTerms(b)
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0
  let shared = 0
  for (const term of x) if (y.has(term)) shared += 1
  return shared / (x.size + y.size - shared)
}
export const NEAR_DUPLICATE = 0.6
