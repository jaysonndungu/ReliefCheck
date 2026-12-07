import { Router, json } from 'express'
import { CHAT_PATH, chatRequestSchema } from '@reliefcheck/contracts'
import { sendError } from '../http/errors.js'
import { answerQuestion, type AnswerDeps } from '../services/generation/answerQuestion.js'
import { annotate, stageObserver } from '../services/observability/requestTelemetry.js'
import { recordGenerationFailure } from '../services/operations.js'
import { RegistryError } from '../services/registry/context.js'

/** POST /api/v1/chat — US03 grounded factual answers. `deps` is null until retrieval is wired. */
export function chatRouter(deps: AnswerDeps | null): Router {
  const router = Router()
  router.post(CHAT_PATH, json({ limit: '16kb' }), async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const input = chatRequestSchema.safeParse(request.body)
    if (!input.success) {
      const oversized = typeof request.body?.question === 'string' && request.body.question.length > 2_000
      sendError(
        response,
        oversized ? 413 : 400,
        'INVALID_CHAT_INPUT',
        'Select a disaster and enter a question of at most 2,000 characters.',
        false,
      )
      return
    }
    annotate(response, { disasterId: input.data.disasterId, mode: input.data.mode ?? 'factual' })
    if (!deps) {
      sendError(response, 503, 'CHAT_UNAVAILABLE', 'Reviewed evidence search is not configured.', true)
      return
    }

    const controller = new AbortController()
    response.on('close', () => {
      if (!response.writableFinished) controller.abort()
    })
    try {
      const outcome = await answerQuestion(input.data.evidenceOnly ? { ...deps, generator: null } : deps, input.data, controller.signal, stageObserver(response))
      // Evaluation traffic must not read as degraded user answers in Analytics/Usage logs.
      if (input.data.evidenceOnly) recordGenerationFailure('evidence_only')
      switch (outcome.kind) {
        case 'answered': {
          const { mode, status, retrievalMode, snapshot } = outcome.response
          annotate(response, {
            mode,
            outcome: status,
            retrievalMode,
            releaseId: snapshot.releaseId,
            epoch: snapshot.epoch,
          })
          response.json({ ...outcome.response, ...(input.data.evidenceOnly ? { evidenceOnly: true } : {}) })
          break
        }
        case 'corpus_unavailable':
          sendError(response, 503, 'CORPUS_UNAVAILABLE', 'No reviewed knowledge base is published.', false)
          break
        case 'invalid':
          sendError(
            response,
            422,
            'INVALID_WORKFLOW_CONTEXT',
            'Select a valid workflow and reviewed result before explaining.',
            false,
          )
          break
        case 'registry_unavailable':
          sendError(response, 503, 'REGISTRY_UNAVAILABLE', 'Reviewed registry data is unavailable.', true)
          break
        case 'context_changed':
          sendError(
            response,
            409,
            'CONTEXT_CHANGED',
            'Reviewed eligibility changed. Refresh the result before explaining.',
            true,
          )
          break
        case 'changed':
          sendError(
            response,
            409,
            'KB_CHANGED',
            'The published evidence changed. Ask your question again.',
            true,
          )
          break
        default: {
          const exhaustive: never = outcome
          throw new Error(`Unhandled answer outcome: ${exhaustive}`)
        }
      }
    } catch (error) {
      if (controller.signal.aborted || response.destroyed) return
      if (error instanceof RegistryError) {
        sendError(
          response,
          503,
          error.code,
          'The reviewed context cannot be explained within its evidence limits. Select fewer targets or ask staff to review the dataset.',
          false,
        )
        return
      }
      // No request body, question text or provider details are logged or returned.
      sendError(response, 503, 'CHAT_UNAVAILABLE', 'Answering is temporarily unavailable.', true)
    }
  })
  return router
}
