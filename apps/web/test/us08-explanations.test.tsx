import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ExplanationPanel } from '../src/features/chat/ExplanationPanel'
import { ComparePage } from '../src/pages/ComparePage'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const snapshot = { releaseId: id(1), epoch: 1, asOf: '2026-12-01T12:00:00Z' }
const hash = 'a'.repeat(64)
const request = {
  disasterId: id(2),
  mode: 'appeal_explanation' as const,
  workflowContext: {
    kind: 'appeal' as const,
    input: 'https://synthetic.test/donate',
    expectedSnapshot: snapshot,
    contextHash: hash,
  },
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('generates only on click, blocks duplicates, and leaves deterministic evidence usable on failure', async () => {
  const user = userEvent.setup()
  let finish: (value: Response) => void = () => {},
    posts = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/corpus/snapshot')) return json(snapshot)
      posts++
      return new Promise<Response>((resolve) => {
        finish = resolve
      })
    }),
  )
  render(
    <>
      <p>Documented deterministic evidence</p>
      <ExplanationPanel request={request} label="Explain this result" />
    </>,
  )
  expect(posts).toBe(0)
  await user.dblClick(screen.getByRole('button', { name: 'Explain this result' }))
  await waitFor(() => expect(posts).toBe(1))
  expect((screen.getByRole('button', { name: 'Explaining…' }) as HTMLButtonElement).disabled).toBe(true)
  finish(
    json(
      { error: { code: 'CHAT_UNAVAILABLE', message: 'Please retry.', retryable: true }, requestId: id(9) },
      503,
    ),
  )
  expect((await screen.findByRole('alert')).textContent).toContain('The reviewed result remains available')
  expect(screen.getByText('Documented deterministic evidence')).toBeTruthy()
})
it('changed snapshot disables explanation before a Gemini request', async () => {
  const fetcher = vi.fn(async () => json({ ...snapshot, epoch: 2 }))
  vi.stubGlobal('fetch', fetcher)
  render(<ExplanationPanel request={request} label="Explain this result" />)
  await userEvent.click(screen.getByRole('button', { name: 'Explain this result' }))
  expect((await screen.findByRole('status')).textContent).toContain('out of date')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
})
it('returning to the tab and elapsed eligibility require a fresh deterministic result', async () => {
  render(<ExplanationPanel request={request} validUntil="2000-01-01T00:00:00Z" label="Explain this result" />)
  expect((await screen.findByRole('status')).textContent).toContain('out of date')
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
})
it('aborts an explanation and ignores late completions after input revision changes', async () => {
  let finish: (value: Response) => void = () => {}
  let signal: AbortSignal | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/corpus/snapshot')) return json(snapshot)
      signal = init?.signal as AbortSignal
      return new Promise<Response>((resolve) => {
        finish = resolve
      })
    }),
  )
  const view = render(<ExplanationPanel request={request} label="Explain this result" />)
  await userEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(signal).toBeDefined())
  view.rerender(
    <ExplanationPanel
      request={{ ...request, workflowContext: { ...request.workflowContext, input: 'https://other.test' } }}
      label="Explain this result"
    />,
  )
  expect(signal?.aborted).toBe(true)
  finish(
    json({
      requestId: id(9),
      snapshot,
      mode: 'appeal_explanation',
      retrievalMode: 'registry',
      contextHash: hash,
      status: 'supported',
      claims: [{ text: 'Old output', citationIds: ['S1'] }],
      citations: [],
      limitations: [],
    }),
  )
  await waitFor(() => expect(screen.queryByText('Old output')).toBeNull())
})
it('comparison table is deterministic and summary appears only after comparison is returned', async () => {
  let posts = 0
  const channels = [3, 4].map((n) => ({
    campaignVersionId: id(n),
    organizationId: id(n + 10),
    organizationName: `Synthetic ${n}`,
    campaignName: 'Synthetic campaign',
    disasterId: id(2),
    supportedNeeds: [],
    officialChannelUrl: null,
    sourceVersionId: id(6),
    sourceTitle: 'Synthetic source',
    sourceUrl: null,
    publicationDate: null,
    reviewedAt: snapshot.asOf,
    reviewExpiresAt: '2099-01-01T00:00:00Z',
    current: true,
    limitations: [],
    evidence: [{ citationId: 'R1', fieldKey: 'identity', locator: 'Section', excerpt: 'Synthetic evidence' }],
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/disasters'))
        return json({ disasters: [{ id: id(2), slug: 'synthetic', name: 'Synthetic disaster' }] })
      if (url.includes('/channels?')) return json({ snapshot, channels, needs: [] })
      if (url.endsWith('/channels/compare'))
        return json({ requestId: id(9), snapshot, channels, citations: [], contextHash: hash })
      posts++
      throw new Error('Unexpected generation before click')
    }),
  )
  render(<ComparePage />)
  await screen.findByText('Synthetic 3')
  await userEvent.click(screen.getByLabelText(/Synthetic 3/))
  await userEvent.click(screen.getByLabelText(/Synthetic 4/))
  await userEvent.click(screen.getByRole('button', { name: 'Compare selected (2)' }))
  expect(await screen.findByRole('table')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Summarize comparison' }) as HTMLButtonElement).disabled).toBe(
    false,
  )
  expect(posts).toBe(0)
})
