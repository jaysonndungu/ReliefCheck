import { chatResponseSchema } from '@reliefcheck/contracts'
import { waitForAbortable } from '../../abortable.js'
import type { RetrievalRepository, Snapshot } from '../retrieval/retriever.js'
import { timeStage, type StageObserver } from '../observability/requestTelemetry.js'
import type { AnswerOutcome } from './answerQuestion.js'

/** One terminal trust boundary for synthesized, insufficient and fallback chat responses. */
export async function finalizeAnswer(
  retrieval: RetrievalRepository,
  snapshot: Snapshot,
  candidate: unknown,
  signal: AbortSignal,
  stillEligible: () => boolean = () => true,
  observe?: StageObserver,
): Promise<AnswerOutcome> {
  signal.throwIfAborted()
  const current = await timeStage(observe, 'recheck', () =>
    waitForAbortable(retrieval.currentSnapshot(), signal),
  )
  signal.throwIfAborted()
  if (!current || current.releaseId !== snapshot.releaseId || current.epoch !== snapshot.epoch)
    return { kind: 'changed' }
  if (!stillEligible()) return { kind: 'context_changed' }
  const parsed = chatResponseSchema.safeParse(candidate)
  if (!parsed.success) throw new Error('Assembled chat response failed contract validation')
  return { kind: 'answered', response: parsed.data }
}
