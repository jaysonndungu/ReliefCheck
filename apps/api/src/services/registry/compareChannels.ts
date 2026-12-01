import type { ComparisonChannel, ComparisonListResponse, ComparisonRequest, ComparisonResponse, ComparisonQuery, Citation } from '@reliefcheck/contracts'
import type { Snapshot } from '../retrieval/retriever.js'

export type ComparisonRepository = {
  listChannels(input: ComparisonQuery): Promise<{ snapshot: Snapshot | null; needs: ComparisonListResponse['needs']; channels: ComparisonChannel[] }>
  compare(input: ComparisonRequest): Promise<{ snapshot: Snapshot | null; channels: ComparisonChannel[] }>
}

export type ComparisonResult =
  | { kind: 'ok'; response: ComparisonResponse }
  | { kind: 'unavailable' }
  | { kind: 'invalid'; code: 'MIXED_DISASTER' | 'DUPLICATE_ORGANIZATION' | 'CAMPAIGN_UNAVAILABLE' | 'HISTORICAL_NOT_INCLUDED' }

function citationsFor(channels: ComparisonChannel[]): Citation[] {
  return channels.flatMap((channel) => channel.evidence.map((evidence) => ({
    id: evidence.citationId,
    sourceVersionId: channel.sourceVersionId,
    title: channel.sourceTitle,
    sourceUrl: channel.sourceUrl,
    publicationDate: channel.publicationDate,
    reviewedAt: channel.reviewedAt,
    locator: evidence.locator,
    excerpt: evidence.excerpt,
  }))).filter((citation, index, all) => all.findIndex((candidate) => candidate.id === citation.id) === index)
}

export async function listComparisonChannels(repository: ComparisonRepository, query: ComparisonQuery) {
  const result = await repository.listChannels(query)
  if (!result.snapshot) return { kind: 'unavailable' as const }
  return { kind: 'ok' as const, response: { snapshot: { ...result.snapshot, asOf: new Date().toISOString() }, needs: result.needs, channels: result.channels } }
}

export async function compareChannels(repository: ComparisonRepository, request: ComparisonRequest): Promise<ComparisonResult> {
  const result = await repository.compare(request)
  if (!result.snapshot) return { kind: 'unavailable' }
  if (result.channels.length !== request.campaignVersionIds.length) return { kind: 'invalid', code: 'CAMPAIGN_UNAVAILABLE' }
  if (result.channels.some((channel) => channel.disasterId !== request.disasterId)) return { kind: 'invalid', code: 'MIXED_DISASTER' }
  if (new Set(result.channels.map((channel) => channel.organizationId)).size !== result.channels.length) {
    return { kind: 'invalid', code: 'DUPLICATE_ORGANIZATION' }
  }
  if (!request.includeHistorical && result.channels.some((channel) => !channel.current)) return { kind: 'invalid', code: 'HISTORICAL_NOT_INCLUDED' }
  return { kind: 'ok', response: {
    requestId: crypto.randomUUID(), snapshot: { ...result.snapshot, asOf: new Date().toISOString() },
    channels: result.channels, citations: citationsFor(result.channels),
  } }
}
