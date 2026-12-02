import {
  comparisonResponseSchema,
  type ComparisonChannel,
  type ComparisonListResponse,
  type ComparisonRequest,
  type ComparisonQuery,
  type Citation,
} from '@reliefcheck/contracts'
import type { Snapshot } from '../retrieval/retriever.js'
import { campaignCurrent, contextHash, nextTransition, uniqueCitations } from './context.js'

export type ComparisonRepository = {
  listChannels(
    input: ComparisonQuery,
  ): Promise<{
    snapshot: Snapshot | null
    needs: ComparisonListResponse['needs']
    channels: ComparisonChannel[]
  }>
  compare(input: ComparisonRequest): Promise<{ snapshot: Snapshot | null; channels: ComparisonChannel[] }>
  currentSnapshot?(): Promise<Snapshot | null>
}
export type ComparisonResult =
  | { kind: 'ok'; response: ReturnType<typeof prepareComparison> }
  | { kind: 'unavailable' }
  | { kind: 'changed' }
  | {
      kind: 'invalid'
      code: 'MIXED_DISASTER' | 'DUPLICATE_ORGANIZATION' | 'CAMPAIGN_UNAVAILABLE' | 'HISTORICAL_NOT_INCLUDED'
    }

export function citationsFor(channels: ComparisonChannel[]): Citation[] {
  return uniqueCitations(
    channels.flatMap((channel) =>
      channel.evidence.map((evidence) => ({
        id: evidence.citationId,
        sourceVersionId: evidence.sourceVersionId ?? channel.sourceVersionId,
        title: evidence.sourceTitle ?? channel.sourceTitle,
        sourceUrl: evidence.sourceUrl === undefined ? channel.sourceUrl : evidence.sourceUrl,
        publicationDate:
          evidence.publicationDate === undefined ? channel.publicationDate : evidence.publicationDate,
        reviewedAt: evidence.sourceReviewedAt ?? channel.reviewedAt,
        locator: evidence.locator,
        excerpt: evidence.excerpt,
      })),
    ),
    100,
  )
}
export function prepareComparison(
  snapshot: Snapshot,
  channels: ComparisonChannel[],
  request: ComparisonRequest,
  now = new Date(),
) {
  const ordered = request.campaignVersionIds.map((id) => {
    const channel=channels.find((c) => c.campaignVersionId === id)!
    return {...channel,current:campaignCurrent(channel,now.getTime())}
  })
  return comparisonResponseSchema.parse({
    requestId: crypto.randomUUID(),
    snapshot,
    channels: ordered,
    citations: citationsFor(ordered),
    contextHash: contextHash({
      mode: 'comparison',
      disasterId: request.disasterId,
      includeHistorical: request.includeHistorical,
      channels: ordered,
    }),
    validUntil: nextTransition(ordered, now.getTime()),
  })
}
export function comparisonError(channels: ComparisonChannel[], request: ComparisonRequest) {
  if (
    new Set(request.campaignVersionIds).size !== request.campaignVersionIds.length ||
    channels.length !== request.campaignVersionIds.length
  )
    return 'CAMPAIGN_UNAVAILABLE' as const
  if (channels.some((c) => c.disasterId !== request.disasterId)) return 'MIXED_DISASTER' as const
  if (new Set(channels.map((c) => c.organizationId)).size !== channels.length)
    return 'DUPLICATE_ORGANIZATION' as const
  if (!request.includeHistorical && channels.some((c) => !c.current))
    return 'HISTORICAL_NOT_INCLUDED' as const
  return null
}
export async function listComparisonChannels(repository: ComparisonRepository, query: ComparisonQuery) {
  const result = await repository.listChannels(query)
  if (!result.snapshot) return { kind: 'unavailable' as const }
  const current = await repository.currentSnapshot?.()
  if (
    current !== undefined &&
    (!current || current.releaseId !== result.snapshot.releaseId || current.epoch !== result.snapshot.epoch)
  ) {
    return { kind: 'changed' as const }
  }
  return { kind: 'ok' as const, response: result }
}
export async function compareChannels(
  repository: ComparisonRepository,
  request: ComparisonRequest,
  clock: () => Date = () => new Date(),
): Promise<ComparisonResult> {
  const result = await repository.compare(request)
  if (!result.snapshot) return { kind: 'unavailable' }
  const code = comparisonError(result.channels, request)
  if (code) return { kind: 'invalid', code }
  const response = prepareComparison(result.snapshot, result.channels, request,clock())
  if(comparisonError(response.channels,request))return {kind:'changed'}
  const current = await repository.currentSnapshot?.()
  if (
    current !== undefined &&
    (!current || current.releaseId !== result.snapshot.releaseId || current.epoch !== result.snapshot.epoch)
  ) {
    return { kind: 'changed' }
  }
  if (response.validUntil && Date.parse(response.validUntil) <= clock().getTime()) return { kind: 'changed' }
  return { kind: 'ok', response }
}
