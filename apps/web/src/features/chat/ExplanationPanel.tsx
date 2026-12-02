import { useEffect, useRef, useState } from 'react'
import type { ChatRequest, ChatResponse } from '@reliefcheck/contracts'
import { askQuestion, getCorpusSnapshot } from './chatApi'
import { CitationList, CitationReferences } from '../sources/CitationList'
import { ApiError } from '../../lib/api'

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'result'; answer: ChatResponse }
  | { kind: 'error'; message: string }
  | { kind: 'stale' }
export function ExplanationPanel({
  request,
  validUntil,
  label,
}: {
  request: Omit<ChatRequest, 'requestId' | 'question'>
  validUntil?: string | null
  label: string
}) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const active = useRef<AbortController | null>(null),
    revision = useRef(0),
    busy = useRef(false)
  const identity = JSON.stringify(request)
  useEffect(() => {
    revision.current++
    active.current?.abort()
    busy.current = false
    setState({ kind: 'idle' })
    return () => {
      revision.current++
      active.current?.abort()
    }
  }, [identity])
  useEffect(() => {
    const expire = () => {
      if (validUntil && Date.now() >= Date.parse(validUntil)) {
        revision.current++
        active.current?.abort()
        busy.current = false
        setState({ kind: 'stale' })
      }
    }
    const timer = validUntil ? window.setInterval(expire, 1_000) : undefined
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return
      revision.current++
      active.current?.abort()
      busy.current = false
      setState({ kind: 'stale' })
      // A fresh deterministic review/table is required after returning to the tab.
    }
    expire()
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [identity, validUntil])
  async function explain() {
    if (busy.current || state.kind === 'stale') return
    busy.current = true
    const rev = ++revision.current,
      controller = new AbortController()
    active.current = controller
    setState({ kind: 'loading' })
    try {
      const expected = request.workflowContext!.expectedSnapshot
      const current = await getCorpusSnapshot(controller.signal)
      if (
        current.releaseId !== expected.releaseId ||
        current.epoch !== expected.epoch ||
        (validUntil && Date.now() >= Date.parse(validUntil))
      ) {
        if (rev === revision.current) setState({ kind: 'stale' })
        return
      }
      const answer = await askQuestion(
        { ...request, requestId: crypto.randomUUID(), question: 'Explain the supplied reviewed result.' },
        controller.signal,
      )
      if (!controller.signal.aborted && rev === revision.current) setState({ kind: 'result', answer })
    } catch (error) {
      if (controller.signal.aborted || rev !== revision.current) return
      setState(
        error instanceof ApiError &&
          ['KB_CHANGED', 'CONTEXT_CHANGED', 'CORPUS_UNAVAILABLE'].includes(error.code)
          ? { kind: 'stale' }
          : {
              kind: 'error',
              message:
                error instanceof ApiError ? error.message : 'The explanation could not be loaded. Try again.',
            },
      )
    } finally {
      if (rev === revision.current) busy.current = false
    }
  }
  return (
    <section className="editorial-card explanation-panel" aria-label="AI explanation">
      <h3>Optional explanation</h3>
      <p>
        The reviewed result above is determined from stored evidence. Generate an explanation when you need
        one.
      </p>
      <button
        type="button"
        className="button button-secondary"
        disabled={state.kind === 'loading' || state.kind === 'stale'}
        onClick={() => void explain()}
      >
        {state.kind === 'loading' ? 'Explaining…' : label}
      </button>
      {state.kind === 'loading' && (
        <p role="status">Preparing an explanation from the same reviewed evidence…</p>
      )}
      {state.kind === 'error' && <p role="alert">{state.message} The reviewed result remains available.</p>}
      {state.kind === 'stale' && (
        <p role="status">
          This result may be out of date. Review the appeal or compare the selected channels again before
          explaining.
        </p>
      )}
      {state.kind === 'result' && (
        <div aria-live="polite">
          {state.answer.claims.map((c, i) => (
            <p key={i}>
              {c.text}{' '}
              <CitationReferences
                namespace="explanation"
                citationIds={c.citationIds}
                citations={state.answer.citations}
              />
            </p>
          ))}
          <ul>
            {state.answer.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <CitationList
            namespace="explanation"
            citations={state.answer.citations}
            snapshot={state.answer.snapshot}
          />
        </div>
      )}
    </section>
  )
}
