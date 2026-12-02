// In-memory orchestration overhead only. No .env, database, network or inference.
import { spawnSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { answerQuestion } from '../apps/api/src/services/generation/answerQuestion.ts'

const baselineRef = 'a8bdc859adca56a38bb60d396998b10c887288a1'
const source = spawnSync(
  'git',
  ['show', `${baselineRef}:apps/api/src/services/generation/answerQuestion.ts`],
  { encoding: 'utf8' },
)
if (source.status !== 0) throw new Error('Fetch the documented baseline commit before benchmarking')
const target = new URL('../apps/api/src/services/generation/.baseline-us08.ts', import.meta.url)
let created = false
try {
  writeFileSync(target, source.stdout, { flag: 'wx' })
  created = true
  const { answerQuestion: baseline } = await import(target.href)
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const snapshot = { releaseId: id(1), epoch: 1, asOf: '2026-12-01T12:00:00Z' }
  const chunk = {
    chunkId: id(2),
    sourceVersionId: id(3),
    text: 'Synthetic reviewed relief supplies included water and shelter.',
    locator: 'Evidence',
    title: 'Synthetic source',
    sourceUrl: null,
    publicationDate: null,
    reviewedAt: snapshot.asOf,
    memberReleaseId: id(1),
    disasterId: id(4),
    reviewState: 'approved',
  }
  const deps = {
    now: () => new Date(snapshot.asOf),
    retrieval: {
      activeCorpus: async () => ({
        snapshot,
        embeddingProfile: { id: id(5), model: 'synthetic', dimensions: 768 },
      }),
      currentSnapshot: async () => snapshot,
      lexicalSearch: async () => [chunk],
      semanticSearch: async () => [],
      overviewPassages: async () => [],
    },
    embedder: null,
    generator: {
      model: 'synthetic',
      generate: async () => ({
        answerability: 'supported',
        claims: [{ text: 'Supplies included water and shelter.', citationIds: ['S1'] }],
        limitations: [],
      }),
    },
  }
  const request = {
    requestId: id(6),
    disasterId: id(4),
    question: 'What reviewed relief supplies included water and shelter?',
  }
  const run = async (fn) => {
    const durations = []
    for (let i = 0; i < 60; i++) {
      const start = performance.now()
      const result = await fn(deps, request)
      if (result.kind !== 'answered') throw new Error('Benchmark fixture failed')
      if (i >= 10) durations.push(performance.now() - start)
    }
    durations.sort((a, b) => a - b)
    return { samples: durations.length, medianMs: durations[25], p95Ms: durations[47] }
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        baseline: baselineRef,
        fixtureChunks: 1,
        providerDelayMs: 0,
        warmup: 10,
        baselineFactual: await run(baseline),
        us08Factual: await run(answerQuestion),
      },
      null,
      2,
    ),
  )
} finally {
  if (created) unlinkSync(fileURLToPath(target))
}
