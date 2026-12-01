import {
  APPEALS_REVIEW_PATH, API_PREFIX, CHAT_PATH, CORPUS_SNAPSHOT_PATH, DISASTERS_PATH, LIVENESS_PATH, SOURCES_PATH,
  appealReviewRequestSchema, appealReviewResponseSchema, chatRequestSchema, chatResponseSchema,
  disastersResponseSchema, sourceEvidenceResponseSchema, type AppealResult,
} from '@reliefcheck/contracts'
import supportedChat from '../../../../fixtures/synthetic/us03-chat/supported.json'

export const disasters = disastersResponseSchema.parse({ disasters: [
  { id: '22222222-2222-4222-8222-222222222222', slug: 'hurricane-melissa', name: 'Hurricane Melissa' },
  { id: '11111111-1111-4111-8111-111111111111', slug: 'valencia-dana', name: 'Valencia DANA floods' },
] }).disasters

const recordId = '44444444-4444-4444-8444-444444444444'
const reviewedAt = '2026-11-24T16:00:00.000Z'
const snapshot = { releaseId: '33333333-3333-4333-8333-333333333333', epoch: 1, asOf: '2026-11-24T17:00:00.000Z' }
const appealCitation = {
  id: 'sample-appeal',
  sourceVersionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Sample reviewed source',
  sourceUrl: null,
  publicationDate: '2025-10-31',
  reviewedAt,
  locator: 'Sample record',
  excerpt: 'This synthetic record lists a demonstration hostname for the local visual preview.',
}

export const channels = [
  {
    id: 'a', disasterId: disasters[0]!.id, name: 'Sample Channel A', needs: ['Food', 'Water'], documented: true,
    evidenceLabel: 'Documented match', sourceTitle: 'Sample source A',
    sourceExcerpt: 'This synthetic record describes food and water relief.',
    reviewDate: '2026-11-24', limitations: 'Limited information on other needs.',
  },
  {
    id: 'b', disasterId: disasters[0]!.id, name: 'Sample Channel B', needs: ['Temporary shelter'], documented: false,
    evidenceLabel: 'Not documented for food or water', sourceTitle: 'Sample source B',
    sourceExcerpt: 'This synthetic record describes temporary shelter.',
    reviewDate: '2026-11-24', limitations: 'Food and water are outside the scope of this source.',
  },
]

function fixtureAppeal(request: unknown) {
  const { requestId, input, disasterId } = appealReviewRequestSchema.parse(request)
  const supported = disasterId === disasters[0]!.id && ['example.org', 'https://example.org'].includes(input)
  const result: AppealResult = {
    status: supported ? 'documented_official_channel' : 'insufficient_evidence',
    reasonCodes: supported ? ['MATCHED_OFFICIAL'] : ['NO_TARGET'],
    targetHost: supported ? 'example.org' : null,
    scope: supported ? 'host' : null,
    matchedRecordIds: supported ? [recordId] : [],
    citationIds: supported ? [appealCitation.id] : [],
    historical: false,
    conflict: false,
  }
  return appealReviewResponseSchema.parse({
    requestId, snapshot, result,
    targets: supported ? [{
      targetHost: 'example.org',
      result,
      matches: [{
        recordVersionId: recordId, kind: 'campaign', title: 'Sample reviewed channel', organizationName: null,
        scope: 'host', officialChannelUrl: null, publicationDate: appealCitation.publicationDate, reviewedAt,
        historical: false, retracted: false, citationIds: [appealCitation.id],
      }],
    }] : [],
    citations: supported ? [appealCitation] : [],
  })
}

export async function previewFetch(input: RequestInfo | URL, init?: RequestInit) {
  const value = input instanceof Request ? input.url : String(input)
  const url = new URL(value, window.location.origin)
  const path = url.origin === location.origin && url.pathname.startsWith(`${API_PREFIX}/`)
    ? url.pathname.slice(API_PREFIX.length)
    : ''
  if (init?.signal?.aborted) throw init.signal.reason
  if (path === LIVENESS_PATH) return Response.json({ status: 'ok' })
  if (path === DISASTERS_PATH) return Response.json({ disasters })
  if (path === APPEALS_REVIEW_PATH) return Response.json(fixtureAppeal(JSON.parse(String(init?.body))))
  if (path === CHAT_PATH) {
    const { requestId } = chatRequestSchema.parse(JSON.parse(String(init?.body)))
    return Response.json(chatResponseSchema.parse({ ...supportedChat.response, requestId }))
  }
  if (path === CORPUS_SNAPSHOT_PATH) return Response.json(snapshot)
  if (path.startsWith(`${SOURCES_PATH}/`)) {
    const sourceVersionId = path.slice(SOURCES_PATH.length + 1)
    const citation = [appealCitation, ...supportedChat.response.citations].find((source) => source.sourceVersionId === sourceVersionId)
    if (citation) {
      return Response.json(sourceEvidenceResponseSchema.parse({
        ...citation, snapshot, excerpts: [{ locator: citation.locator, excerpt: citation.excerpt }],
      }))
    }
  }
  return Response.json({
    error: { code: 'NOT_FOUND', message: 'This request has no local fixture.', retryable: false },
    requestId: snapshot.releaseId,
  }, { status: 404 })
}
