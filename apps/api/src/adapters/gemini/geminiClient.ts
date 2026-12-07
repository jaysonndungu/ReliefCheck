import { waitForAbortable } from '../../abortable.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { GoogleGenAI, Type, type Schema } from '@google/genai'
import type { GeminiConfig } from '../../config/env.js'
import { recordProviderUsage, type ProviderAdmission } from '../../services/operations.js'
import { ANSWER_LIMITS } from '../../services/generation/outputValidator.js'
import {
  ProviderError, normalizeVector,
  type AnswerGenerator, type BuiltPrompt, type QueryEmbedder,
} from '../../services/generation/provider.js'

/**
 * Structured output schema for GeneratedAnswer (ai.md §8). The server still validates it.
 * Bounds mirror ANSWER_LIMITS so the model is not steered toward output the validator rejects
 * (an unbounded schema allowed `citationIds: []`, which became an excerpt fallback).
 */
export const generatedAnswerResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    answerability: { type: Type.STRING, enum: ['supported', 'partial', 'insufficient'] },
    claims: {
      type: Type.ARRAY,
      maxItems: String(ANSWER_LIMITS.claims),
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING, minLength: '1', maxLength: String(ANSWER_LIMITS.claimText) },
          citationIds: {
            type: Type.ARRAY,
            minItems: '1',
            maxItems: String(ANSWER_LIMITS.citationIds),
            items: { type: Type.STRING, minLength: '1', maxLength: String(ANSWER_LIMITS.citationId) },
          },
        },
        required: ['text', 'citationIds'],
        propertyOrdering: ['text', 'citationIds'],
      },
    },
    limitations: {
      type: Type.ARRAY,
      maxItems: String(ANSWER_LIMITS.limitations),
      items: { type: Type.STRING, minLength: '1', maxLength: String(ANSWER_LIMITS.limitationText) },
    },
  },
  required: ['answerability', 'claims', 'limitations'],
  propertyOrdering: ['answerability', 'claims', 'limitations'],
}

const MAX_CONCURRENT_CALLS = 2

function statusOf(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
    return error.status
  }
  return undefined
}

function cooldownSeconds(error: unknown): number {
  // The pinned SDK preserves Google's JSON error details, but drops response headers.
  // Use RetryInfo when supplied. A missing delay gets a conservative shared minute.
  try {
    const body = JSON.parse(error instanceof Error ? error.message : '') as { error?: { details?: Array<{ retryDelay?: string }> } }
    const delays = (body.error?.details ?? []).map(detail => detail.retryDelay)
      .filter((value): value is string => typeof value === 'string' && /^\d+(\.\d+)?s$/.test(value))
      .map(value => Math.ceil(Number(value.slice(0,-1))))
    return Math.max(60,...delays.map(value => Math.min(value,86_400)))
  } catch { return 60 }
}

/**
 * Gemini Developer API adapter (official @google/genai SDK). No tools, URL context, search
 * grounding or code execution are ever configured. Errors are mapped to ProviderError so no
 * provider internals reach logs or responses.
 *
 * Each SDK attempt requires a durable reservation. No configured admission means no calls.
 */
export function createGeminiClient(config: GeminiConfig, admission: ProviderAdmission | null = null): { embedder: QueryEmbedder; generator: AnswerGenerator; embedDocument: (text: string, signal: AbortSignal) => Promise<number[]> } {
  const attempts = new AsyncLocalStorage<{ retryAfterSeconds?: number; transportFailed?: boolean }>()
  const ai = new GoogleGenAI({ apiKey: config.apiKey, httpOptions: {
    timeout: 20_000, retryOptions: { attempts: 1 },
    async fetch(input, init) {
      const attempt = attempts.getStore()
      let response: Response
      try { response = await globalThis.fetch(input, init) }
      catch (error) { if (attempt) attempt.transportFailed = true; throw error }
      if (response.status === 429 && attempt) {
        const header = response.headers.get('retry-after')
        if (header) {
          const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000
          if (Number.isFinite(seconds)) attempt.retryAfterSeconds = Math.max(1, Math.min(86_400, Math.ceil(seconds)))
        }
      }
      return response
    },
  } })
  let active = 0
  let cooldownUntil = 0

  async function call<T>(signal: AbortSignal, model: string, kind: 'embedding' | 'generation', units: number, priority: 'interactive' | 'ingestion', run: () => Promise<T>): Promise<T> {
    if (!admission) throw new ProviderError('unavailable')
    const now = Date.now()
    if (now < cooldownUntil) throw new ProviderError('quota', Math.ceil((cooldownUntil - now) / 1000))
    if (active >= MAX_CONCURRENT_CALLS) throw new ProviderError('busy')
    if (signal.aborted) throw new ProviderError('timeout')
    active += 1
    // Cancellation ends the caller's wait. The slot stays occupied until the SDK settles.
    const attempt: { retryAfterSeconds?: number; transportFailed?: boolean } = {}
    const operation = Promise.resolve().then(async () => {
      let firstFailure: unknown
      for (let retry = 0; ; retry++) {
        let reservation: string
        try {
          reservation = await admission.reserve(model, kind, units, priority)
        } catch (error) {
          // A retry that is not admitted reports the original transient cause, not the denial.
          if (firstFailure !== undefined) throw firstFailure
          throw error instanceof ProviderError ? error : new ProviderError('unavailable', undefined, 'admission')
        }
        attempt.transportFailed = false
        try {
          if (signal.aborted) throw new ProviderError('timeout')
          return await attempts.run(attempt, run)
        } catch (error) {
          // ai.md permits one transient HTTP/connection retry within the deadline.
          // Both attempts consume full quota; cancellation, 429 and invalid output never retry.
          if (retry || signal.aborted || (!attempt.transportFailed && ![500, 502, 503, 504].includes(statusOf(error) ?? 0))) throw error
          firstFailure = error
        } finally {
          await admission.release(reservation).catch(() => {})
        }
        await delay(100 + Math.floor(Math.random() * 150), undefined, { signal })
      }
    }).catch(async (error: unknown) => {
      if (statusOf(error) === 429) {
        const seconds = Math.max(attempt.retryAfterSeconds ?? 0, cooldownSeconds(error))
        cooldownUntil = Math.max(cooldownUntil, Date.now() + seconds * 1000)
        await admission.cooldown(model, seconds).catch(() => {})
        throw new ProviderError('quota', seconds)
      }
      if (error instanceof ProviderError) throw error
      if (signal.aborted) throw new ProviderError('timeout')
      // Only the bounded status class is kept; provider error text never leaves the adapter.
      const status = statusOf(error) ?? 0
      throw new ProviderError('unavailable', undefined,
        attempt.transportFailed ? 'network' : status >= 500 ? 'http_5xx' : status >= 400 ? 'http_4xx' : undefined)
    }).finally(async () => {
      active -= 1
    })
    try {
      return await waitForAbortable(operation, signal)
    } catch (error) {
      if (error instanceof ProviderError) throw error
      if (signal.aborted) throw new ProviderError('timeout')
      throw error
    }
  }

  const dimensions = 768
  async function embed(text: string, taskType: 'RETRIEVAL_QUERY' | 'RETRIEVAL_DOCUMENT', signal: AbortSignal) {
    const response = await call(signal, config.embeddingModel, 'embedding', Buffer.byteLength(text, 'utf8') + 256, taskType === 'RETRIEVAL_DOCUMENT' ? 'ingestion' : 'interactive', () => ai.models.embedContent({
      model: config.embeddingModel,
      contents: text,
      config: { taskType, outputDimensionality: dimensions, abortSignal: signal },
    }))
    if (response.metadata?.billableCharacterCount !== undefined) recordProviderUsage({ embedding_characters: Number(response.metadata.billableCharacterCount) })
    return normalizeVector(response.embeddings?.[0]?.values ?? [], dimensions)
  }
  const embedder: QueryEmbedder = {
    model: config.embeddingModel,
    dimensions,
    embedQuery: (text, signal) => embed(text, 'RETRIEVAL_QUERY', signal),
  }
  const generator: AnswerGenerator = {
    model: config.generationModel,
    async generate(prompt: BuiltPrompt, signal) {
      // Conservative UTF-8 byte reservation, including schema/wrapper overhead and the
      // full output cap. This is a budget bound, never a reported model token count.
      const units = Buffer.byteLength(prompt.contents + prompt.systemInstruction + JSON.stringify(generatedAnswerResponseSchema), 'utf8') + 512 + prompt.maxOutputTokens
      const response = await call(signal, config.generationModel, 'generation', units, 'interactive', () => ai.models.generateContent({
        model: config.generationModel,
        contents: prompt.contents,
        config: {
          systemInstruction: prompt.systemInstruction,
          temperature: prompt.temperature,
          maxOutputTokens: prompt.maxOutputTokens,
          responseMimeType: 'application/json',
          responseSchema: generatedAnswerResponseSchema,
          abortSignal: signal,
        },
      }))
      if (response.usageMetadata) recordProviderUsage({
        input_tokens: Number(response.usageMetadata.promptTokenCount),
        output_tokens: Number(response.usageMetadata.candidatesTokenCount),
        total_tokens: Number(response.usageMetadata.totalTokenCount),
      })
      if (response.promptFeedback?.blockReason) throw new ProviderError('blocked')
      const text = response.text
      if (!text) throw new ProviderError('malformed')
      try {
        return JSON.parse(text) as unknown
      } catch {
        throw new ProviderError('malformed')
      }
    },
  }

  return { embedder, generator, embedDocument: (text, signal) => embed(text, 'RETRIEVAL_DOCUMENT', signal) }
}
