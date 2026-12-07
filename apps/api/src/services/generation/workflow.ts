import {
  type AppealReviewResponse,
  type ChatRequest,
  type ChatResponse,
  type Citation,
} from '@reliefcheck/contracts'
import { extractTargets, normalizeTarget, prepareAppeal } from '../registry/reviewAppeal.js'
import { comparisonError, prepareComparison } from '../registry/compareChannels.js'
import { buildRegistryPrompt, type PromptEvidence } from './promptBuilder.js'
import { contextHash } from '../registry/context.js'
import { finalizeAnswer } from './finalize.js'
import { generateAnswer } from './generate.js'
import { recordGenerationFailure } from '../operations.js'
import { waitForAbortable } from '../../abortable.js'
import { type StageObserver } from '../observability/requestTelemetry.js'
import type { AnswerDeps, AnswerOutcome } from './answerQuestion.js'

export type Route = 'factual' | 'appeal_explanation' | 'comparison' | 'clarify_comparison' | 'invalid'
type PreparedRegistryContext = Pick<ChatResponse, 'snapshot' | 'contextHash' | 'validUntil'> &
  (
    | { mode: 'appeal_explanation'; appealReview: AppealReviewResponse }
    | { mode: 'comparison'; appealReview?: never }
  )
const LEGITIMACY =
  /\b(?:is|are|looks?|seems?)\b[\s\S]{0,150}\b(?:safe|legit(?:imate|imacy)?|fraud(?:ulent)?|scam|trustworthy|verified|official|genuine|real)\b|\b(?:can i trust|should i trust|verify this|check this|legitimacy of|safe to donate)\b/iu
export const currentChannelQuestion = (text: string) =>
  /\b(donat(?:e|ion|ions)|channels?|fundrais(?:er|ing))\b/iu.test(text) &&
  /\b(current|today|active|open|where|which|can i)\b/iu.test(text)
export function exactNameMention(question: string, name: string): boolean {
  const escaped = name
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(
    question.normalize('NFC').replace(/\s+/gu, ' '),
  )
}
export function resolveRoute(request: ChatRequest): Route {
  const context = request.workflowContext
  const parsed = extractTargets(request.question)
  const link =
    parsed.targets.length > 0 ||
    /\b[a-z][a-z\d+.-]*:\/\//iu.test(request.question) ||
    !!normalizeTarget(request.question)
  const route: Route =
    context?.kind === 'comparison'
      ? 'comparison'
      : context?.kind === 'appeal' || link || LEGITIMACY.test(request.question)
        ? 'appeal_explanation'
        : /\bcompar(?:e|ison)\b/iu.test(request.question)
          ? 'clarify_comparison'
          : 'factual'
  if (request.mode && request.mode !== route) return 'invalid'
  if (
    route === 'comparison' &&
    (!context ||
      (request.campaignIds?.length ?? 0) < 2 ||
      new Set(request.campaignIds).size !== request.campaignIds?.length)
  )
    return 'invalid'
  if (route !== 'comparison' && request.campaignIds?.length) return 'invalid'
  return route
}

/** Whole-passage, fair evidence subset. No complete comparison/result is discarded. */
export function explanationEvidence(groups: Citation[][]): Citation[] | null {
  const chosen = new Map<string, Citation>()
  let size = 0
  const add = (c: Citation) => {
    const key = contextHash([c.sourceVersionId, c.locator, c.excerpt])
    if (chosen.has(key)) return true
    if (chosen.size === 6 || size + c.excerpt.length > 12_000) return false
    chosen.set(key, c)
    size += c.excerpt.length
    return true
  }
  for (const group of groups) if (!group.some(add)) return null
  for (let i = 1; i < Math.max(0, ...groups.map((g) => g.length)); i++)
    for (const g of groups) if (g[i]) add(g[i]!)
  return [...chosen.values()].map((c, i) => ({ ...c, id: `S${i + 1}` }))
}

export async function answerWorkflow(
  deps: AnswerDeps,
  request: ChatRequest,
  route: Exclude<Route, 'factual'>,
  signal: AbortSignal,
  observe?: StageObserver,
): Promise<AnswerOutcome> {
  if (route === 'invalid') return { kind: 'invalid' }
  const now = () => deps.now?.() ?? new Date()
  const context = request.workflowContext
  let base: PreparedRegistryContext
  let groups: Citation[][] = [],
    facts: unknown,
    recheck: () => boolean
  let generate = true
  if (route === 'appeal_explanation') {
    if (!deps.appealRegistry) return { kind: 'registry_unavailable' }
    const repository = deps.appealRegistry
    const input = context?.kind === 'appeal' ? context.input : request.question
    const reviewRequest = { requestId: request.requestId, disasterId: request.disasterId, input }
    const captured = await waitForAbortable(repository.lookup(request.disasterId), signal)
    if (!captured.snapshot) return { kind: 'corpus_unavailable' }
    const review = prepareAppeal(captured.snapshot, captured.records, reviewRequest, now())
    base = {
      snapshot: review.snapshot,
      mode: 'appeal_explanation',
      appealReview: review,
      contextHash: review.contextHash,
      validUntil: review.validUntil,
    }
    // Never transmit submitted URLs or raw appeal text, including query secrets, to Gemini.
    facts = {
      status: review.result.status,
      reasons: review.result.reasonCodes,
      conflict: review.result.conflict,
      records: review.targets
        .flatMap((t) => t.matches)
        .map((m) => ({
          kind: m.kind,
          title: m.title,
          historical: m.historical,
          retracted: m.retracted,
          scope: m.scope,
        })),
    }
    groups = review.targets
      .flatMap((t) => t.matches)
      .map((m) => review.citations.filter((c) => m.citationIds.includes(c.id)))
    const extracted = extractTargets(input)
    generate = extracted.targets.length === 1 && !extracted.invalid && groups.length > 0
    recheck = () =>
      prepareAppeal(captured.snapshot!, captured.records, reviewRequest, now()).contextHash ===
      review.contextHash
  } else {
    if (route === 'clarify_comparison') {
      const corpus = await waitForAbortable(deps.retrieval.activeCorpus(), signal)
      if (!corpus) return { kind: 'corpus_unavailable' }
      return finalizeAnswer(
        deps.retrieval,
        corpus.snapshot,
        {
          requestId: request.requestId,
          snapshot: corpus.snapshot,
          mode: 'factual',
          retrievalMode: 'registry',
          status: 'insufficient_evidence',
          claims: [],
          citations: [],
          limitations: ['Select 2–4 distinct organizations on Compare Channels before requesting a summary.'],
        },
        signal,
        undefined,
        observe,
      )
    }
    if (!deps.comparison) return { kind: 'registry_unavailable' }
    const selection = {
      disasterId: request.disasterId,
      campaignVersionIds: request.campaignIds!,
      includeHistorical: context?.kind === 'comparison' && context.includeHistorical,
    }
    const captured = await waitForAbortable(deps.comparison.compare(selection), signal)
    if (!captured.snapshot) return { kind: 'corpus_unavailable' }
    if (comparisonError(captured.channels, selection)) return { kind: 'context_changed' }
    const comparison = prepareComparison(captured.snapshot, captured.channels, selection, now())
    base = {
      snapshot: comparison.snapshot,
      mode: 'comparison',
      contextHash: comparison.contextHash,
      validUntil: comparison.validUntil,
    }
    facts = comparison.channels.map((c) => ({
      organization: c.organizationName,
      campaign: c.campaignName,
      needs: c.supportedNeeds.map((n) => n.label),
      current: c.current,
      limitations: c.limitations,
    }))
    groups = comparison.channels.map((c) =>
      comparison.citations.filter((e) => c.evidence.some((v) => v.citationId === e.id)),
    )
    recheck = () => !base.validUntil || now().getTime() < Date.parse(base.validUntil)
  }
  if (
    context &&
    (context.expectedSnapshot.releaseId !== base.snapshot.releaseId ||
      context.expectedSnapshot.epoch !== base.snapshot.epoch)
  )
    return { kind: 'changed' }
  if (context && context.contextHash !== base.contextHash) return { kind: 'context_changed' }
  const selected = explanationEvidence(groups)
  const citations = selected ?? []
  const finish = (body: Pick<ChatResponse, 'status' | 'claims' | 'citations' | 'limitations'>) =>
    finalizeAnswer(
      deps.retrieval,
      base.snapshot,
      { requestId: request.requestId, retrievalMode: 'registry', ...base, ...body },
      signal,
      recheck,
      observe,
    )
  const fallback = () =>
    finish({
      status: citations.length ? 'extractive_fallback' : 'insufficient_evidence',
      claims: [],
      citations,
      limitations: [
        !selected
          ? 'The explanation evidence limit was reached. The complete reviewed result remains available.'
          : !generate
            ? 'Select one target with reviewed evidence. Unknown does not mean fraudulent.'
            : 'The explanation is unavailable. The reviewed result and supporting excerpts remain available.',
      ],
    })
  if (!generate || !selected?.length || !deps.generator) {
    recordGenerationFailure(deps.generator ? 'ineligible' : 'not_configured')
    return fallback()
  }
  const evidence: PromptEvidence[] = citations.map((c) => ({
    citationId: c.id,
    title: c.title,
    publicationDate: c.publicationDate,
    reviewedAt: c.reviewedAt,
    locator: c.locator,
    text: c.excerpt,
  }))
  const prompt = buildRegistryPrompt(base.mode, facts, evidence)
  const answer = await generateAnswer(
    deps.generator,
    prompt,
    new Set(citations.map((c) => c.id)),
    signal,
    deps.deadlines?.generateMs ?? 15_000,
    observe,
  )
  if (!answer) return fallback()
  if (answer.answerability === 'insufficient') {
    recordGenerationFailure('model_insufficient')
    return fallback()
  }
  return finish({
    status: answer.answerability === 'supported' ? 'supported' : 'partial',
    claims: answer.claims,
    citations,
    limitations: [
      ...answer.limitations.slice(0, 10),
      'This explanation cannot certify a donation or rank charities.',
    ],
  })
}
