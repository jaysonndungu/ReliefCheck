import { z } from 'zod'

/** Untrusted model output shape (ai.md §8). Unknown keys are rejected. */
/** Single source for output bounds: the validator and the provider response schema both use it. */
export const ANSWER_LIMITS = { claims: 12, claimText: 2_000, citationIds: 6, citationId: 100, limitations: 12, limitationText: 1_000 } as const

export const generatedAnswerSchema = z.strictObject({
  answerability: z.enum(['supported', 'partial', 'insufficient']),
  claims: z.array(z.strictObject({
    text: z.string().trim().min(1).max(ANSWER_LIMITS.claimText),
    citationIds: z.array(z.string().trim().min(1).max(ANSWER_LIMITS.citationId)).min(1).max(ANSWER_LIMITS.citationIds),
  })).max(ANSWER_LIMITS.claims),
  limitations: z.array(z.string().trim().min(1).max(ANSWER_LIMITS.limitationText)).max(ANSWER_LIMITS.limitations),
})
export type GeneratedAnswer = z.infer<typeof generatedAnswerSchema>

/** Bounded rejection reasons; recorded in telemetry as GENERATION_VALIDATION_<CODE>. */
export type ValidationCode =
  | 'schema' | 'schema_citations' | 'schema_empty' | 'schema_length' | 'schema_keys'
  | 'structure' | 'citation' | 'link' | 'markup' | 'donation' | 'certification' | 'ranking'

/** Names the first schema rule broken, without echoing any model text. */
function schemaCode(issue: z.core.$ZodIssue | undefined): ValidationCode {
  if (!issue) return 'schema'
  if (issue.code === 'unrecognized_keys') return 'schema_keys'
  if (issue.path.includes('citationIds') && (issue.code === 'too_small' || issue.code === 'too_big')) return 'schema_citations'
  if (issue.code === 'too_small') return 'schema_empty'
  if (issue.code === 'too_big') return 'schema_length'
  return 'schema'
}

/** Blank limitation strings carry no content; dropping them cannot add an unsupported statement. */
function withoutBlankLimitations(candidate: unknown): unknown {
  if (typeof candidate !== 'object' || candidate === null || !('limitations' in candidate) || !Array.isArray(candidate.limitations)) return candidate
  return { ...candidate, limitations: candidate.limitations.filter((item: unknown) => typeof item !== 'string' || item.trim() !== '') }
}

export type ValidationResult =
  | { ok: true; answer: GeneratedAnswer }
  | { ok: false; reason: ValidationCode }

// Bare hostnames are allowed: warning sources legitimately name lookalike domains, and claims
// render as plain, non-clickable text. Scheme URLs and markdown links are rejected.
const LINK = /\b[a-z][a-z0-9+.-]*:\/\/|\]\(/iu
const MARKUP = /<\s*\/?\s*[a-z!][^>]*>|javascript:/iu
const DONATION_INSTRUCTION =
  /(^|[.!?]\s+)(please\s+)?(donate|send|transfer|wire|give|pay)\b|\b(you should|we recommend|we urge you to|go ahead and)\s+(donate|give|send|transfer|wire|pay)\b/iu

function unsafeText(text: string, mode: string): ValidationCode | null {
  if (LINK.test(text)) return 'link'
  if (MARKUP.test(text)) return 'markup'
  if (DONATION_INSTRUCTION.test(text)) return 'donation'
  if (mode !== 'factual' && /\b(guaranteed|verified safe|safe to donate|definitely legitimate|confirmed fraud)\b/iu.test(text)) return 'certification'
  if (mode === 'comparison' && /\b(best charity|most effective|we recommend|ranked first|lowest overhead)\b/iu.test(text)) return 'ranking'
  return null
}

/**
 * Structural validation only. It cannot prove that a claim follows from its citation;
 * held-out human review (US09) measures semantic support (ai.md §8).
 */
export function validateGeneratedAnswer(candidate: unknown, allowedCitationIds: ReadonlySet<string>, mode = 'factual'): ValidationResult {
  const parsed = generatedAnswerSchema.safeParse(withoutBlankLimitations(candidate))
  if (!parsed.success) return { ok: false, reason: schemaCode(parsed.error.issues[0]) }
  const answer = parsed.data

  if (answer.answerability === 'insufficient' && answer.claims.length > 0) {
    return { ok: false, reason: 'structure' }
  }
  if (answer.answerability !== 'insufficient' && answer.claims.length === 0) {
    return { ok: false, reason: 'structure' }
  }
  for (const claim of answer.claims) {
    if (claim.citationIds.some((id) => !allowedCitationIds.has(id))) return { ok: false, reason: 'citation' }
    const unsafe = unsafeText(claim.text,mode)
    if (unsafe) return { ok: false, reason: unsafe }
  }
  for (const limitation of answer.limitations) {
    const unsafe = unsafeText(limitation,mode)
    if (unsafe) return { ok: false, reason: unsafe }
  }
  return {
    ok: true,
    answer: {
      ...answer,
      claims: answer.claims.map((claim) => ({ ...claim, citationIds: [...new Set(claim.citationIds)] })),
    },
  }
}
