import assert from 'node:assert/strict'
import test from 'node:test'
import { compareChannels } from '../src/services/registry/compareChannels.js'

const DISASTER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const A = '33333333-3333-4333-8333-333333333333'
const B = '44444444-4444-4444-8444-444444444444'
const ORG_A = '55555555-5555-4555-8555-555555555555'
const ORG_B = '66666666-6666-4666-8666-666666666666'
const snapshot = { releaseId: '77777777-7777-4777-8777-777777777777', epoch: 4, asOf: '2026-12-01T12:00:00Z' }

function channel(id: string, organizationId: string, overrides: Record<string, unknown> = {}) {
  return {
    campaignVersionId: id, organizationId, organizationName: `Organization ${organizationId.slice(0, 4)}`,
    campaignName: 'Relief campaign', disasterId: DISASTER, supportedNeeds: [{ id: '88888888-8888-4888-8888-888888888888', slug: 'food', label: 'Food' }],
    officialChannelUrl: 'https://example.org/donate', sourceVersionId: '99999999-9999-4999-8999-999999999999', sourceTitle: 'Reviewed source', sourceUrl: 'https://example.org/source',
    publicationDate: null, reviewedAt: '2026-11-30T12:00:00Z', reviewExpiresAt: '2026-12-31T12:00:00Z', current: true,
    limitations: ['Scope is limited to the documented campaign.'], evidence: [{ citationId: `citation-${id}`, fieldKey: 'official_channel_url', locator: 'Section 1', excerpt: 'Reviewed destination.' }],
    ...overrides,
  }
}

function repository(channels: any[]) {
  return { compare: async () => ({ snapshot, channels }), listChannels: async () => ({ snapshot, needs: [], channels }) }
}

test('US14 deterministic channel comparison returns only validated same-disaster, distinct-organization rows and citations', async () => {
    const result = await compareChannels(repository([channel(A, ORG_A), channel(B, ORG_B)]), { disasterId: DISASTER, campaignVersionIds: [A, B], includeHistorical: false }, () => new Date(snapshot.asOf))
    assert.equal(result.kind, 'ok')
    if (result.kind === 'ok') {
      assert.equal(result.response.channels.length, 2)
      assert.equal(result.response.citations.length, 2)
    }
})

for (const [label, rows, code] of [
    ['rejects duplicate organizations', [channel(A, ORG_A), channel(B, ORG_A)], 'DUPLICATE_ORGANIZATION'],
    ['rejects mixed disasters', [channel(A, ORG_A), channel(B, ORG_B, { disasterId: OTHER })], 'MIXED_DISASTER'],
    ['rejects historical rows unless requested', [channel(A, ORG_A, { current: false }), channel(B, ORG_B)], 'HISTORICAL_NOT_INCLUDED'],
  ] as const) test(`US14 ${label}`, async () => {
    const result = await compareChannels(repository([...rows]), { disasterId: DISASTER, campaignVersionIds: [A, B], includeHistorical: false }, () => new Date(snapshot.asOf))
    assert.deepEqual(result, { kind: 'invalid', code })
  })
