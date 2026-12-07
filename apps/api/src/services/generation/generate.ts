import { waitForAbortable } from '../../abortable.js'
import { timeStage, type StageObserver } from '../observability/requestTelemetry.js'
import { ProviderError, type AnswerGenerator, type BuiltPrompt } from './provider.js'
import { validateGeneratedAnswer, type GeneratedAnswer } from './outputValidator.js'
import { recordGenerationFailure } from '../operations.js'

/** One validation path for every mode. Invalid output never causes regeneration;
 * the provider adapter may retry one explicitly rejected transient HTTP request. */
export async function generateAnswer(
  generator: AnswerGenerator,
  prompt: BuiltPrompt,
  citations: ReadonlySet<string>,
  signal: AbortSignal,
  budgetMs: number,
  observe?: StageObserver,
): Promise<GeneratedAnswer | null> {
  signal.throwIfAborted()
  const stage = AbortSignal.any([signal, AbortSignal.timeout(budgetMs)])
  let candidate: unknown
  try {
    candidate = await timeStage(observe, 'generate', () =>
      waitForAbortable(generator.generate(prompt, stage), stage),
    )
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof ProviderError) && !stage.aborted) throw error
    recordGenerationFailure(
      error instanceof ProviderError
        ? (error.detail ? `${error.failure}_${error.detail}` : error.failure)
        : 'timeout',
    )
    return null
  }
  signal.throwIfAborted()
  const validated = validateGeneratedAnswer(candidate, citations, prompt.mode)
  if (!validated.ok) recordGenerationFailure(`validation_${validated.reason}`)
  return validated.ok ? validated.answer : null
}
