import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chatRequestSchema, type ChatRequest, type ComparisonChannel } from '@reliefcheck/contracts'
import { answerQuestion, type AnswerDeps } from '../src/services/generation/answerQuestion.js'
import { resolveRoute, explanationEvidence, exactNameMention } from '../src/services/generation/workflow.js'
import { campaignCurrent, nextTransition, contextHash } from '../src/services/registry/context.js'
import { prepareAppeal, type ReviewedRegistryRecord } from '../src/services/registry/reviewAppeal.js'
import { prepareComparison } from '../src/services/registry/compareChannels.js'
import { ProviderError, type BuiltPrompt } from '../src/services/generation/provider.js'
import { validateGeneratedAnswer } from '../src/services/generation/outputValidator.js'
import { startServer } from './helpers.js'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const disaster = id(1),
  release = id(2),
  source = id(3),
  campaign = id(4),
  other = id(5)
const timestamp = '2026-12-01T12:00:00.000Z'
function harness() {
  let clock = Date.parse(timestamp),
    epoch = 1,
    active = true,
    generateHook: (() => Promise<unknown>) | undefined
  const prompts: BuiltPrompt[] = [],
    calls = { embed: 0, search: 0 }
  const snapshot = () => ({ releaseId: release, epoch, asOf: new Date(clock).toISOString() })
  const citation = {
    id: 'R-one',
    sourceVersionId: source,
    title: 'Synthetic reviewed source',
    sourceUrl: null,
    publicationDate: null,
    reviewedAt: '2026-11-30T12:00:00Z',
    locator: 'Evidence',
    excerpt: 'Synthetic Organization delivered documented relief supplies.',
  }
  const record: ReviewedRegistryRecord = {
    recordVersionId: campaign,
    disasterId: disaster,
    memberReleaseId: release,
    reviewState: 'approved',
    kind: 'campaign',
    title: 'Synthetic campaign',
    organizationName: 'Synthetic Organization',
    matchScope: 'exact_url',
    matchValue: 'https://relief.test/campaign?private=12!',
    normalizedHostname: 'relief.test',
    officialChannelUrl: 'https://relief.test/campaign?private=12!',
    publicationDate: null,
    reviewedAt: timestamp,
    reviewExpiresAt: '2026-12-02T00:00:00Z',
    effectiveFrom: null,
    effectiveUntil: null,
    warningRetracted: false,
    evidence: [
      { citation, sourceReviewState: 'approved', memberReleaseId: release, sourceDisasterIds: [disaster] },
    ],
  }
  const channels = (): ComparisonChannel[] =>
    [campaign, other].map((v, i) => ({
      campaignVersionId: v,
      organizationId: id(10 + i),
      organizationName: `Synthetic Organization ${i}`,
      campaignName: 'Synthetic campaign',
      disasterId: disaster,
      supportedNeeds: [],
      officialChannelUrl: null,
      sourceVersionId: source,
      sourceTitle: citation.title,
      sourceUrl: null,
      publicationDate: null,
      reviewedAt: timestamp,
      reviewExpiresAt: record.reviewExpiresAt!,
      current: campaignCurrent(record, clock),
      limitations: [],
      evidence: [
        {
          citationId: 'R-one',
          fieldKey: 'identity',
          locator: citation.locator,
          excerpt: citation.excerpt,
          sourceVersionId: source,
          sourceTitle: citation.title,
          sourceUrl: null,
          publicationDate: null,
          sourceReviewedAt: citation.reviewedAt,
        },
      ],
    }))
  const deps: AnswerDeps = {
    now: () => new Date(clock),
    retrieval: {
      activeCorpus: async () =>
        active
          ? {
              snapshot: snapshot(),
              embeddingProfile: { id: id(20), model: 'synthetic-embedding', dimensions: 768 },
            }
          : null,
      currentSnapshot: async () => (active ? snapshot() : null),
      semanticSearch: async () => [],
      overviewPassages: async () => [],
      lexicalSearch: async () => {
        calls.search++
        return [
          {
            chunkId: id(6),
            sourceVersionId: source,
            title: citation.title,
            sourceUrl: null,
            publicationDate: null,
            reviewedAt: citation.reviewedAt,
            text: citation.excerpt,
            locator: citation.locator,
            memberReleaseId: release,
            disasterId: disaster,
            reviewState: 'approved',
          },
        ]
      },
    },
    embedder: {
      model: 'synthetic-embedding',
      dimensions: 768,
      embedQuery: async () => {
        calls.embed++
        return [1, ...Array(767).fill(0)]
      },
    },
    generator: {
      model: 'synthetic-generation',
      generate: async (p) => {
        prompts.push(p)
        return generateHook
          ? generateHook()
          : {
              answerability: 'supported',
              claims: [{ text: 'Sources document relief supplies.', citationIds: ['S1'] }],
              limitations: [],
            }
      },
    },
    appealRegistry: {
      lookup: async () => ({ snapshot: active ? snapshot() : null, records: [record] }),
      currentSnapshot: async () => (active ? snapshot() : null),
    },
    comparison: {
      listChannels: async () => ({ snapshot: snapshot(), needs: [], channels: channels() }),
      compare: async () => ({ snapshot: active ? snapshot() : null, channels: channels() }),
    },
  }
  const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
    requestId: randomUUID(),
    disasterId: disaster,
    question: 'What relief supplies were documented?',
    ...overrides,
  })
  const appeal = () =>
    prepareAppeal(
      snapshot(),
      [record],
      { requestId: randomUUID(), disasterId: disaster, input: record.matchValue },
      new Date(clock),
    )
  const comparison = () =>
    prepareComparison(
      snapshot(),
      channels(),
      { disasterId: disaster, campaignVersionIds: [campaign, other], includeHistorical: false },
      new Date(clock),
    )
  return {
    deps,
    request,
    appeal,
    comparison,
    record,
    prompts,
    calls,
    snapshot,
    advance: () => {
      clock = Date.parse('2026-12-03T00:00:00Z')
    },
    publish: () => {
      epoch++
    },
    clear: () => {
      active = false
    },
    setGenerator: (hook: () => Promise<unknown>) => {
      generateHook = hook
    },
  }
}

test('US08 actual route selects three templates, preserves URL identity, and never embeds structured requests', async () => {
  const h = harness(),
    server = await startServer({ chat: h.deps })
  const post = async (body: ChatRequest) => {
    const r = await fetch(`${server.url}/api/v1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(r.status, 200)
    return r.json()
  }
  try {
    await post(h.request())
    const home = await post(h.request({ question: h.record.matchValue }))
    assert.equal(home.appealReview.result.status, 'documented_official_channel')
    const review = h.appeal(),
      comparison = h.comparison()
    await post(
      h.request({
        mode: 'appeal_explanation',
        workflowContext: {
          kind: 'appeal',
          input: h.record.matchValue,
          expectedSnapshot: review.snapshot,
          contextHash: review.contextHash!,
        },
      }),
    )
    await post(
      h.request({
        mode: 'comparison',
        campaignIds: [campaign, other],
        workflowContext: {
          kind: 'comparison',
          includeHistorical: false,
          expectedSnapshot: comparison.snapshot,
          contextHash: comparison.contextHash!,
        },
      }),
    )
    assert.deepEqual(
      h.prompts.map((p) => p.mode),
      ['factual', 'appeal_explanation', 'appeal_explanation', 'comparison'],
    )
    assert.equal(h.calls.embed, 1)
    assert.equal(new Set(h.prompts.map((p) => p.systemInstruction)).size, 3)
    assert.ok(
      h.prompts
        .slice(1)
        .every((p) => !p.contents.includes('private=12') && !p.contents.includes('https://relief.test')),
    )
  } finally {
    await server.close()
  }
})

test('US08 rejects stale semantic context before generation, including expiry under unchanged epoch', async () => {
  const h = harness(),
    view = h.appeal()
  h.advance()
  const r = await answerQuestion(
    h.deps,
    h.request({
      mode: 'appeal_explanation',
      workflowContext: {
        kind: 'appeal',
        input: h.record.matchValue,
        expectedSnapshot: view.snapshot,
        contextHash: view.contextHash!,
      },
    }),
  )
  assert.equal(r.kind, 'context_changed')
  assert.equal(h.prompts.length, 0)
  assert.equal(h.calls.embed, 0)
})
for (const event of ['publish', 'clear', 'advance'] as const)
  test(`US08 discards generation after ${event}`, async () => {
    const h = harness()
    h.setGenerator(async () => {
      h[event]()
      return {
        answerability: 'supported',
        claims: [{ text: 'Documented evidence.', citationIds: ['S1'] }],
        limitations: [],
      }
    })
    const r = await answerQuestion(h.deps, h.request({ question: h.record.matchValue }))
    assert.equal(r.kind, event === 'advance' ? 'context_changed' : 'changed')
    assert.equal(h.prompts.length, 1)
  })
test('US08 generation failure retains deterministic warning/conflict evidence without retry', async () => {
  const h = harness()
  h.setGenerator(async () => {
    throw new ProviderError('quota')
  })
  const r = await answerQuestion(h.deps, h.request({ question: h.record.matchValue }))
  assert.equal(r.kind, 'answered')
  if (r.kind === 'answered') {
    assert.equal(r.response.status, 'extractive_fallback')
    assert.equal(r.response.appealReview?.result.status, 'documented_official_channel')
  }
  assert.equal(h.prompts.length, 1)
})
test('US08 unknown legitimacy/multiple targets/mode contradictions do no provider work', async () => {
  const h = harness()
  for (const question of [
    'Is this charity legitimate?',
    'https://one.test https://two.test',
    'ftp://one.test',
  ]) {
    const r = await answerQuestion(h.deps, h.request({ question }))
    assert.equal(r.kind, 'answered')
  }
  assert.equal(resolveRoute(h.request({ question: h.record.matchValue, mode: 'factual' })), 'invalid')
  assert.equal(h.calls.embed, 0)
  assert.equal(h.prompts.length, 0)
})
test('US08 date semantics include UTC end dates, future starts, and the 30-day review cap', () => {
  const r = { reviewedAt: timestamp, reviewExpiresAt: '2027-01-31T00:00:00Z', effectiveUntil: '2026-12-01' }
  assert.equal(campaignCurrent(r, Date.parse(timestamp)), true)
  assert.equal(campaignCurrent(r, Date.parse('2026-12-02T00:00:00Z')), false)
  assert.equal(campaignCurrent({ ...r, effectiveUntil: null }, Date.parse('2027-01-01T00:00:00Z')), false)
  assert.equal(
    nextTransition([{ ...r, effectiveUntil: null, effectiveFrom: '2026-12-02' }], Date.parse(timestamp)),
    '2026-12-02T00:00:00.000Z',
  )
})
test('US08 hash ignores object-key order and evidence budgeting preserves every group or declines synthesis', () => {
  assert.equal(contextHash({ b: 2, a: 1 }), contextHash({ a: 1, b: 2 }))
  const c = harness().appeal().citations[0]!
  assert.equal(
    explanationEvidence([[c], [{ ...c, id: 'R-two', sourceVersionId: id(30), excerpt: 'x'.repeat(12_000) }]]),
    null,
  )
})
test('US08 accepts full appeal context, rejects forged/oversized fields and unsafe generated rankings', () => {
  const h = harness(),
    v = h.appeal()
  const r = h.request({
    workflowContext: {
      kind: 'appeal',
      input: '食'.repeat(4_000),
      expectedSnapshot: v.snapshot,
      contextHash: v.contextHash!,
    },
  })
  assert.equal(chatRequestSchema.safeParse(r).success, true)
  assert.equal(
    chatRequestSchema.safeParse({
      ...r,
      workflowContext: { ...r.workflowContext, status: 'documented_official_channel' },
    }).success,
    false,
  )
  assert.equal(
    validateGeneratedAnswer(
      {
        answerability: 'supported',
        claims: [{ text: 'This is the best charity.', citationIds: ['S1'] }],
        limitations: [],
      },
      new Set(['S1']),
      'comparison',
    ).ok,
    false,
  )
})

test('US08 adversarial event sequences agree with a small terminal-state model',async()=>{
  type Event='publish'|'clear'|'expire'|'cancel'
  const sequences: Event[][]=[[],['publish'],['clear'],['expire'],['publish','expire'],['clear','publish'],['cancel'],['publish','cancel'],['expire','cancel']]
  for(const events of sequences){
    const h=harness(),controller=new AbortController()
    const model={epoch:1,active:true,current:true,cancelled:false}
    h.setGenerator(async()=>{
      for(const event of events){
        if(event==='publish'){model.epoch++;h.publish()}
        if(event==='clear'){model.active=false;h.clear()}
        if(event==='expire'){model.current=false;h.advance()}
        if(event==='cancel'){model.cancelled=true;controller.abort()}
      }
      return {answerability:'supported',claims:[{text:'Documented evidence.',citationIds:['S1']}],limitations:[]}
    })
    const pending=answerQuestion(h.deps,h.request({question:h.record.matchValue}),controller.signal)
    if(events.includes('cancel'))await assert.rejects(pending,{name:'AbortError'})
    else{
      const actual=await pending
      const expected=!model.active||model.epoch!==1?'changed':!model.current?'context_changed':'answered'
      assert.equal(actual.kind,expected,events.join(','))
    }
    assert.equal(h.prompts.length,1)
  }
})

test('US08 exact names do not match lookalike organization substrings; historical official prose stays factual',()=>{
  assert.equal(exactNameMention('Where can I donate to Synthetic Organization?','Synthetic Organization'),true)
  assert.equal(exactNameMention('Where can I donate to FakeSynthetic Organization?','Synthetic Organization'),false)
  assert.equal(resolveRoute(harness().request({question:'What did official authorities report about the disaster?'})),'factual')
})
