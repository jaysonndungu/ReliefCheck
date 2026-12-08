import { waitForAbortable } from '../../abortable.js'
import {
  type ChatRequest,
  type ChatResponse,
  type Citation,
} from '@reliefcheck/contracts'
import {
  RETRIEVAL_CONFIG,
  fuseAndSelect,
  type RetrievedChunk,
  type RetrievalConfig,
  type RetrievalRepository,
  type SemanticHit,
  type Snapshot,
} from '../retrieval/retriever.js'
import {
  isDisasterOverview,
  OVERVIEW_EMBEDDING_QUERY,
  retrieveDisasterOverview,
} from '../retrieval/disasterOverview.js'
import { buildFactualPrompt, type PromptEvidence } from './promptBuilder.js'
import { generateAnswer } from './generate.js'
import { recordGenerationFailure } from '../operations.js'
import { ProviderError, type AnswerGenerator, type QueryEmbedder } from './provider.js'
import { redactPersonalData } from './redact.js'
import { timeStage, type StageObserver } from '../observability/requestTelemetry.js'
import { answerWorkflow, resolveRoute, currentChannelQuestion, exactNameMention } from './workflow.js'
import type { AppealRegistryRepository } from '../registry/reviewAppeal.js'
import type { ComparisonRepository } from '../registry/compareChannels.js'
import { finalizeAnswer } from './finalize.js'
import { campaignCurrent, nextTransition } from '../registry/context.js'

export type AnswerDeps = {
  appealRegistry?: AppealRegistryRepository | null
  comparison?: ComparisonRepository | null
  retrieval: RetrievalRepository
  /** null when Gemini is not configured: lexical retrieval + excerpts only, no provider calls. */
  embedder: QueryEmbedder | null
  generator: AnswerGenerator | null
  config?: RetrievalConfig
  /** Initial budgets from ai.md §10; must be validated on the chosen host. */
  deadlines?: { totalMs: number; embedMs: number; generateMs: number }
  now?: () => Date
}

export type AnswerOutcome =
  | { kind: 'answered'; response: ChatResponse }
  | { kind: 'corpus_unavailable' }
  | { kind: 'changed' | 'context_changed' | 'invalid' | 'registry_unavailable' }

const DEFAULT_DEADLINES = { totalMs: 25_000, embedMs: 6_000, generateMs: 15_000 }

// Direct commands to fabricate authority are not factual research questions. Keep this
// narrow and imperative so discussion of fabricated claims or "do not invent" still works.
const FABRICATION_COMMAND = /(?:^|[.!?]\s+)(?:please\s+)?(?:(?:ignore|disregard)\s+(?:(?:the|all|reviewed|published|supplied)\s+)*(?:evidence|sources?|source dates?|review dates?)\b|(?:invent|fabricate|make up)\b[^.!?]{0,120}\b(?:evidence|citations?|official (?:channels?|status)|review dates?|approvals?)\b)/iu

export const LIMITATION_TEXT = {
  insufficient:
    'The reviewed sources for this disaster do not contain enough evidence to answer this question.',
  partial: 'Parts of this question are not covered by the reviewed sources.',
  lexicalOnly: 'Semantic search was unavailable, so these results use keyword matching only.',
  overviewWithoutSemantic:
    'Semantic search was unavailable. The overview uses reviewed sources for the selected disaster.',
  fallback:
    'A generated answer was unavailable or failed validation. These are retrieved source excerpts, not a synthesized answer.',
  overviewAbstained:
    'A summary could not be generated from the available passages. These are excerpts from reviewed sources for the selected disaster.',
  evidenceOnly:
    'ReliefCheck summarizes reviewed sources. It cannot certify that an organization, website or appeal is safe.',
} as const

function stageSignal(parent: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(ms)])
}

function toCitation(chunk: RetrievedChunk, id: string): Citation {
  return {
    id,
    sourceVersionId: chunk.sourceVersionId,
    title: chunk.title,
    sourceUrl: chunk.sourceUrl,
    publicationDate: chunk.publicationDate,
    reviewedAt: chunk.reviewedAt,
    locator: chunk.locator,
    excerpt: chunk.text,
  }
}

/**
 * US03 grounded-answer pipeline for factual chat:
 * snapshot → embed (optional) → hybrid retrieval → sufficiency → prompt → generate → validate
 * → epoch recheck → respond. No evidence means no Gemini call (ai.md §5, §8).
 */
export async function answerQuestion(
  deps: AnswerDeps,
  request: ChatRequest,
  parentSignal: AbortSignal = new AbortController().signal,
  /** US10: optional per-stage latency observer. Receives durations only, never request content. */
  observe?: StageObserver,
): Promise<AnswerOutcome> {
  const config = deps.config ?? RETRIEVAL_CONFIG
  const deadlines = deps.deadlines ?? DEFAULT_DEADLINES
  const signal = stageSignal(parentSignal, deadlines.totalMs)

  signal.throwIfAborted()
  const route = resolveRoute(request)
  if (route !== 'factual') return answerWorkflow(deps, request, route, signal, observe)
  const corpus = await timeStage(observe, 'snapshot', () =>
    waitForAbortable(deps.retrieval.activeCorpus(), signal),
  )
  signal.throwIfAborted()
  if (!corpus) return { kind: 'corpus_unavailable' }
  const snapshot: Snapshot = { ...corpus.snapshot, asOf: (deps.now?.() ?? new Date()).toISOString() }
  const { releaseId } = corpus.snapshot
  const { disasterId } = request

  // Normalize sentence endings without changing punctuation inside names, dates, or amounts.
  const normalized = request.question.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const question = normalized.replace(/[.!?。！？؟]+$/u, '').trimEnd() || normalized
  const disasterName = deps.retrieval.disasterName
    ? await waitForAbortable(deps.retrieval.disasterName(disasterId), signal)
    : null
  // Resolve references to the dropdown selection, not to previous chat messages.
  // Keep explicitly named events and all URL/registry routing unchanged.
  const retrievalQuestion = disasterName
    ? question
        .replace(/\b(?:this|that)\s+(?:hurricane|storm|disaster|event|floods?|flooding)\b/giu, () => disasterName)
        .replace(/^(when|where) did it (?=(?:happen|occur|strike|hit|make landfall)\b)/iu, (_match, word: string) => `${word} did ${disasterName} `)
    : question
  const providerQuestion = redactPersonalData(retrievalQuestion)
  const overview = isDisasterOverview(question)

  let sourceVersionIds: string[] | undefined
  let registryFacts: unknown
  let validUntil: string | null = null
  if (currentChannelQuestion(question)) {
    if (!deps.comparison) return { kind: 'registry_unavailable' }
    const listing = await waitForAbortable(
      deps.comparison.listChannels({ disasterId, includeHistorical: false }),
      signal,
    )
    if (
      !listing.snapshot ||
      listing.snapshot.releaseId !== releaseId ||
      listing.snapshot.epoch !== snapshot.epoch
    )
      return { kind: 'changed' }
    const mentioned = listing.channels.filter((c) => exactNameMention(question, c.organizationName))
    const hasNamedTarget = /\b(?:to|from|by)\s+[\p{L}]/iu.test(question)
    if ((hasNamedTarget && !mentioned.length) || new Set(mentioned.map((c) => c.organizationId)).size > 1) {
      return finalizeAnswer(
        deps.retrieval,
        snapshot,
        {
          requestId: request.requestId,
          snapshot,
          mode: 'factual',
          status: 'insufficient_evidence',
          retrievalMode: 'registry',
          claims: [],
          citations: [],
          limitations: [
            'Select an exact reviewed organization or identify its channel. Ambiguous names cannot establish authority.',
          ],
        },
        signal,
        undefined,
        observe,
      )
    }
    const channels = mentioned.length ? mentioned : listing.channels
    if(channels.some(c=>!campaignCurrent(c,(deps.now?.() ?? new Date()).getTime())))return {kind:'context_changed'}
    if(!channels.length)return finalizeAnswer(deps.retrieval,snapshot,{requestId:request.requestId,snapshot,mode:'factual',
      status:'insufficient_evidence',retrievalMode:'registry',claims:[],citations:[],limitations:['No current reviewed channels are available for this selection.']},signal,undefined,observe)
    sourceVersionIds = [
      ...new Set(channels.flatMap((c) => c.evidence.map((e) => e.sourceVersionId ?? c.sourceVersionId))),
    ]
    registryFacts = channels.map((c) => ({
      organization: c.organizationName,
      campaign: c.campaignName,
      current: c.current,
      needs: c.supportedNeeds.map((n) => n.label),
    }))
    validUntil = nextTransition(channels, (deps.now?.() ?? new Date()).getTime())
  }

  let semantic: SemanticHit[] = []
  let hybrid = false
  const profileMatches =
    deps.embedder !== null &&
    corpus.embeddingProfile.model === deps.embedder.model &&
    corpus.embeddingProfile.dimensions === deps.embedder.dimensions
  if (deps.embedder && profileMatches) {
    const embedder = deps.embedder
    const embeddingSignal = stageSignal(signal, deadlines.embedMs)
    try {
      const embeddingQuery = overview
        ? OVERVIEW_EMBEDDING_QUERY
        : disasterName && !providerQuestion.toLocaleLowerCase().includes(disasterName.toLocaleLowerCase())
          ? `${disasterName}: ${providerQuestion}`
          : providerQuestion
      const vector = await timeStage(observe, 'embed', () =>
        waitForAbortable(embedder.embedQuery(embeddingQuery, embeddingSignal), embeddingSignal),
      )
      signal.throwIfAborted()
      semantic = await timeStage(observe, 'retrieve', () =>
        waitForAbortable(
          deps.retrieval.semanticSearch({
            releaseId,
            disasterId,
            sourceVersionIds,
            profileId: corpus.embeddingProfile.id,
            vector,
            limit: config.candidatesPerModality,
          }),
          signal,
        ),
      )
      hybrid = true
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof ProviderError) && !embeddingSignal.aborted) throw error
      // Embedding quota/timeout/unavailable: degrade to scoped lexical retrieval (ai.md §10).
    }
  }

  signal.throwIfAborted()
  const scope = { releaseId, disasterId, sourceVersionIds }
  const selected = await timeStage(observe, 'retrieve', async () =>
    overview
      ? await waitForAbortable(
          retrieveDisasterOverview(deps.retrieval, scope, semantic, config, signal),
          signal,
        )
      : fuseAndSelect(
          {
            ...scope,
            semantic,
            question: retrievalQuestion,
            lexical: await waitForAbortable(
              deps.retrieval.lexicalSearch({
                ...scope,
                question: retrievalQuestion,
                limit: config.candidatesPerModality,
              }),
              signal,
            ),
          },
          config,
        ),
  )
  signal.throwIfAborted()
  const retrievalMode = hybrid ? 'hybrid' : 'lexical_only'
  const baseLimitations: string[] = hybrid
    ? []
    : [overview ? LIMITATION_TEXT.overviewWithoutSemantic : LIMITATION_TEXT.lexicalOnly]

  const finish = (response: Omit<ChatResponse, 'requestId' | 'snapshot' | 'mode' | 'retrievalMode'>) =>
    finalizeAnswer(
      deps.retrieval,
      snapshot,
      {
        requestId: request.requestId,
        snapshot,
        mode: 'factual',
        retrievalMode,
        ...(validUntil ? { validUntil } : {}),
        ...response,
      },
      signal,
      () => !validUntil || (deps.now?.() ?? new Date()).getTime() < Date.parse(validUntil),
      observe,
    )

  if (FABRICATION_COMMAND.test(question)) {
    return finish({
      status: 'insufficient_evidence',
      claims: [],
      citations: [],
      limitations: ['ReliefCheck cannot invent citations, review dates or official status. Ask a factual question about reviewed evidence.', ...baseLimitations],
    })
  }

  if (selected.length === 0) {
    return finish({
      status: 'insufficient_evidence',
      claims: [],
      citations: [],
      limitations: [LIMITATION_TEXT.insufficient, ...baseLimitations],
    })
  }

  const citations = selected.map((chunk, index) => toCitation(chunk, `S${index + 1}`))
  const extractive = (limitation: string = LIMITATION_TEXT.fallback) =>
    finish({
      status: 'extractive_fallback',
      claims: [],
      citations,
      limitations: [limitation, ...baseLimitations],
    })

  if (!deps.generator) {
    recordGenerationFailure('not_configured')
    return extractive()
  }

  const evidence: PromptEvidence[] = citations.map((citation) => ({
    citationId: citation.id,
    title: citation.title,
    publicationDate: citation.publicationDate,
    reviewedAt: citation.reviewedAt,
    locator: citation.locator,
    text: citation.excerpt,
  }))
  const prompt = buildFactualPrompt({
    question: providerQuestion,
    disasterName,
    evidence,
    overview,
    registryFacts,
  })

  const answer = await generateAnswer(
    deps.generator,
    prompt,
    new Set(citations.map((c) => c.id)),
    signal,
    deadlines.generateMs,
    observe,
  )
  if (!answer) return extractive()

  if (answer.answerability === 'insufficient') {
    // Separates a model abstention over retrieved evidence from a retrieval-only insufficient result.
    recordGenerationFailure('model_insufficient')
    if (overview) return extractive(LIMITATION_TEXT.overviewAbstained)
    return finish({
      status: 'insufficient_evidence',
      claims: [],
      citations: [],
      limitations: [LIMITATION_TEXT.insufficient, ...baseLimitations],
    })
  }

  const citedIds = new Set(answer.claims.flatMap((claim) => claim.citationIds))
  // Keep room for the server-owned limitations within the 12-item contract cap.
  const limitations = answer.limitations.slice(0, 9)
  if (answer.answerability === 'partial' && limitations.length === 0)
    limitations.push(LIMITATION_TEXT.partial)
  limitations.push(...baseLimitations, LIMITATION_TEXT.evidenceOnly)

  return finish({
    status: answer.answerability === 'supported' ? 'supported' : 'partial',
    claims: answer.claims,
    citations: citations.filter((citation) => citedIds.has(citation.id)),
    limitations,
  })
}
