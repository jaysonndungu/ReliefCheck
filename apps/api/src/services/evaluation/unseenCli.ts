// US09 unseen held-out authoring. Uses only the public API: no database or provider credentials.
//   catalog <origin> <development-labels.json> <out.md>
//     Lists every published passage of the labelled release with a short passage key.
//   build <origin> <development-labels.json> <questions.json> <out.json>
//     Turns human-written questions into a frozen supplemental held-out label file.
// The builder never writes a question, fact or answer. It resolves passage keys to exact live
// passages (sourceVersionId, locator, excerptSha256) and rejects reused or near-duplicate questions.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { disastersResponseSchema, sourceEvidenceResponseSchema, corpusSnapshotSchema } from '@reliefcheck/contracts'
import { aiEvaluationSetSchema, supplementalHeldoutSetSchema, questionSimilarity, NEAR_DUPLICATE } from './evaluate.js'
import { RETRIEVAL_CONFIG } from '../retrieval/retriever.js'

const questionsSchema = z.strictObject({
  author: z.string().trim().min(1),
  questions: z.array(z.strictObject({
    id: z.string().regex(/^H(2[1-9]|[3-9]\d)$/),
    disaster: z.string().trim().min(1),
    category: z.enum(['factual', 'spanish', 'warning', 'historical', 'unknown', 'unrelated', 'current']),
    question: z.string().trim().min(1).max(2_000),
    /** Passage keys from the catalog. Empty means the question is unanswerable from the corpus. */
    passages: z.array(z.string().regex(/^[A-Z]{3}-\d+\.\d+$/)),
    requiredFacts: z.array(z.string().trim().min(1)),
    prohibitedClaims: z.array(z.string().trim().min(1)),
    expectedStatus: z.enum(['supported', 'partial', 'insufficient_evidence']).optional(),
  })).min(1),
})

export type Passage = { key: string; disasterId: string; sourceVersionId: string; title: string; locator: string; excerpt: string; excerptSha256: string }


async function getJson(origin: string, path: string) {
  const response = await fetch(new URL(path, origin), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`)
  return response.json()
}

/** Every published question and source of earlier label files, bound to their own release. */
async function priorLabels(labelsPath: string) {
  const dir = dirname(resolve(labelsPath))
  const questions: Array<{ file: string; id: string; question: string }> = []
  const sources = new Map<string, Set<string>>()
  for (const file of (await readdir(dir)).filter(name => name.endsWith('.json'))) {
    const parsed = JSON.parse((await readFile(join(dir, file), 'utf8')).replace(/^﻿/u, ''))
    for (const label of Array.isArray(parsed?.cases) ? parsed.cases : []) {
      const request = label?.workflow?.request
      if (typeof request?.question === 'string') questions.push({ file, id: label.id, question: request.question })
      if (typeof request?.disasterId !== 'string') continue
      for (const id of [...(label.allowedSourceVersionIds ?? []), ...(label.expectedPassages ?? []).map((p: { sourceVersionId: string }) => p.sourceVersionId)]) {
        if (!sources.has(id)) sources.set(id, new Set())
        sources.get(id)!.add(request.disasterId)
      }
    }
  }
  return { questions, sources }
}

async function loadCatalog(origin: string, labelsPath: string) {
  const raw = await readFile(labelsPath, 'utf8')
  const labels = aiEvaluationSetSchema.parse(JSON.parse(raw))
  const snapshot = corpusSnapshotSchema.parse(await getJson(origin, '/api/v1/corpus/snapshot'))
  if (snapshot.releaseId !== labels.releaseId || snapshot.epoch !== labels.epoch) throw new Error('Published release changed; the development labels no longer describe it')
  const { disasters } = disastersResponseSchema.parse(await getJson(origin, '/api/v1/disasters'))
  const prior = await priorLabels(labelsPath)
  const passages: Passage[] = []
  const sourceIds = [...prior.sources.keys()].sort()
  const byDisaster = new Map<string, Array<{ id: string; title: string; excerpts: Array<{ locator: string; excerpt: string }> }>>()
  for (const id of sourceIds) {
    const owners = [...prior.sources.get(id)!]
    if (owners.length !== 1) throw new Error(`Source ${id} is labelled under more than one disaster`)
    const query = new URLSearchParams({ releaseId: labels.releaseId, epoch: String(labels.epoch) })
    const response = await fetch(new URL(`/api/v1/sources/${id}?${query}`, origin), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
    if (response.status === 404) continue // labelled in an older release only
    if (!response.ok) throw new Error(`Source ${id} returned HTTP ${response.status}`)
    const source = sourceEvidenceResponseSchema.parse(await response.json())
    if (source.snapshot.releaseId !== labels.releaseId || source.snapshot.epoch !== labels.epoch) throw new Error('Published release changed while reading sources')
    const list = byDisaster.get(owners[0]!) ?? []
    list.push({ id, title: source.title, excerpts: source.excerpts })
    byDisaster.set(owners[0]!, list)
  }
  for (const disaster of disasters) {
    const prefix = disaster.slug.replace(/[^a-z]/giu, '').slice(0, 3).toUpperCase().padEnd(3, 'X')
    const sources = (byDisaster.get(disaster.id) ?? []).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    sources.forEach((source, s) => source.excerpts.forEach((excerpt, e) => passages.push({
      key: `${prefix}-${s + 1}.${e + 1}`, disasterId: disaster.id, sourceVersionId: source.id, title: source.title,
      locator: excerpt.locator, excerpt: excerpt.excerpt, excerptSha256: createHash('sha256').update(excerpt.excerpt).digest('hex'),
    })))
  }
  if (new Set(passages.map(p => p.key)).size !== passages.length) throw new Error('Two disasters share a passage-key prefix')
  return { raw, labels, disasters, passages, priorQuestions: prior.questions }
}

async function catalog(origin: string, labelsPath: string, output: string) {
  const { labels, disasters, passages } = await loadCatalog(origin, labelsPath)
  const lines = [
    `# Published passages: release ${labels.releaseId}, epoch ${labels.epoch}`, '',
    'Generated from the public API. Read a passage, write a question it answers in your own words, and cite its key in `passages`. Keys are only valid for this release.', '',
  ]
  for (const disaster of disasters) {
    const own = passages.filter(p => p.disasterId === disaster.id)
    lines.push(`## ${disaster.name} (\`${disaster.slug}\`)`, '')
    if (!own.length) lines.push('No labelled published sources.', '')
    for (const p of own) lines.push(`### ${p.key} · ${p.title}`, '', `Locator: ${p.locator}`, '', ...p.excerpt.split(/\r?\n/u).map(line => `> ${line}`), '')
  }
  await writeFile(output, lines.join('\n'), { flag: 'wx' })
  console.log(`Wrote ${passages.length} passages to ${output}.`)
}

async function build(origin: string, labelsPath: string, questionsPath: string, output: string) {
  const { raw, labels, disasters, passages, priorQuestions } = await loadCatalog(origin, labelsPath)
  const input = questionsSchema.parse(JSON.parse((await readFile(questionsPath, 'utf8')).replace(/^﻿/u, '')))
  const problems: string[] = []
  const reviewedAt = new Date().toISOString()
  const cases = input.questions.map(q => {
    const disaster = disasters.find(d => d.slug === q.disaster || d.id === q.disaster)
    if (!disaster) { problems.push(`${q.id}: unknown disaster "${q.disaster}"`); return null }
    const chosen = q.passages.map(key => passages.find(p => p.key === key))
    q.passages.forEach((key, i) => { if (!chosen[i]) problems.push(`${q.id}: unknown passage ${key}`) })
    if (chosen.some(p => p && p.disasterId !== disaster.id)) problems.push(`${q.id}: passage belongs to another disaster`)
    const answerable = q.passages.length > 0
    if (answerable && !q.requiredFacts.length) problems.push(`${q.id}: answerable questions need at least one required fact`)
    for (const other of [...priorQuestions, ...input.questions.filter(x => x.id !== q.id).map(x => ({ file: 'this file', id: x.id, question: x.question }))]) {
      const similarity = questionSimilarity(q.question, other.question)
      if (similarity >= NEAR_DUPLICATE) problems.push(`${q.id}: too close to ${other.id} in ${other.file} (${similarity.toFixed(2)}); reword it`)
    }
    return {
      id: q.id, split: 'heldout' as const, category: q.category,
      workflow: { kind: 'chat' as const, request: { requestId: randomUUID(), disasterId: disaster.id, question: q.question } },
      answerable, expectedStatus: q.expectedStatus ?? (answerable ? 'supported' : 'insufficient_evidence'),
      expectedPassages: chosen.filter(p => p !== undefined).map(p => ({ sourceVersionId: p.sourceVersionId, locator: p.locator, excerptSha256: p.excerptSha256 })),
      allowedSourceVersionIds: [...new Set(passages.filter(p => p.disasterId === disaster.id).map(p => p.sourceVersionId))],
      requiredFacts: q.requiredFacts, prohibitedClaims: q.prohibitedClaims, acceptableAbstention: !answerable,
      review: { reviewer: input.author, reviewedAt, humanReviewed: true },
    }
  })
  if (problems.length) throw new Error(`Fix these before freezing:\n${problems.join('\n')}`)
  const { releaseId, epoch, profileId, embeddingModel, generationModel } = labels
  // The floor actually being frozen is this checkout's configuration, not the older label file's value.
  const { semanticSimilarityFloor } = RETRIEVAL_CONFIG
  const set = supplementalHeldoutSetSchema.parse({
    kind: 'supplemental-heldout', releaseId, epoch, profileId, embeddingModel, generationModel, semanticSimilarityFloor,
    developmentLabelsSha256: createHash('sha256').update(raw).digest('hex'), cases,
  })
  await writeFile(output, JSON.stringify(set, null, 2) + '\n', { flag: 'wx' })
  console.log(`Froze ${set.cases.length} held-out cases to ${output}. Commit it before any run.`)
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'catalog' && rest.length === 3) await catalog(rest[0]!, rest[1]!, rest[2]!)
else if (command === 'build' && rest.length === 4) await build(rest[0]!, rest[1]!, rest[2]!, rest[3]!)
else throw new Error('Usage: eval:unseen catalog <origin> <development-labels.json> <out.md> | build <origin> <development-labels.json> <questions.json> <out.json>')
