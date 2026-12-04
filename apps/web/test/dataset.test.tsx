import { afterEach, it, expect, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { AdminDatasetPage } from '../src/pages/AdminDatasetPage'
import {
  StaffSessionContext,
  type StaffSession,
} from '../src/features/admin/StaffSession'

const id = '11111111-1111-4111-8111-111111111111',
  disaster = '22222222-2222-4222-8222-222222222222',
  jobId = '33333333-3333-4333-8333-333333333333'
function mount(
  role: 'admin' | 'developer' | null = 'admin',
  schema = true,
  ready = false,
  savedSources = false,
) {
  const posts: Record<string, unknown>[] = []
  let fail = true
  const session: StaffSession = {
    staff: role
      ? {
          userId: id,
          role,
          capabilities: role === 'admin' ? ['kb_recovery'] : [],
        }
      : null,
    token: role ? 'synthetic-token' : null,
    configured: true,
    signIn: vi.fn(),
    signOut: vi.fn(),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        posts.push(body)
        if (fail) {
          fail = false
          return Response.json(
            {
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'Database unavailable. Retry your saved action.',
                retryable: true,
              },
              requestId: id,
            },
            { status: 503 },
          )
        }
        return Response.json({
          id,
          kind: 'source',
          revision: 1,
          status: 'draft',
          metadata: body.metadata,
          artifactId: null,
          approvedVersionId: null,
          hash: 'a'.repeat(64),
          updatedAt: '2026-12-02T12:00:00Z',
        })
      }
      if (path.endsWith('/capabilities'))
        return Response.json({
          schema,
          storage: true,
          embedding: true,
          epoch: 1,
          activeReleaseId: id,
          message: schema
            ? 'Dataset tools available'
            : 'DATASET_SCHEMA_UNAVAILABLE: migration required.',
        })
      if (path.endsWith('/catalog'))
        return Response.json({
          disasters: [
            { id: disaster, name: 'Valencia', slug: 'valencia-dana' },
          ],
          sources: [],
          activeSources: [],
          campaigns: [],
          warnings: [],
          organizations: [],
          needs: [],
          records: [],
          jobs: ready
            ? [
                {
                  id: jobId,
                  kind: 'build',
                  itemId: null,
                  status: 'ready',
                  completed: 2,
                  total: 2,
                  errorCode: null,
                  retryAt: null,
                  targetReleaseId: id,
                  createdAt: '2026-12-02T12:00:00Z',
                },
              ]
            : [],
        })
      if (path.endsWith('/history')) return Response.json([])
      if (savedSources && path.includes('/items?')) {
        const base={revision:1,status:'draft',artifactId:null,approvedVersionId:null,hash:'a'.repeat(64),updatedAt:'2026-12-04T12:00:00Z'}
        const metadata={publisher:null,language:'en',publicationDate:null,disasterIds:[disaster],authority:'context'}
        return Response.json({items:path.includes('kind=url')
          ? [{...base,id:jobId,kind:'url',status:'approved',metadata:{url:'https://one.test/',redirectHosts:['one.test']}}]
          : [{...base,id,kind:'source',metadata:{...metadata,title:'Source one',provenanceUrl:'https://one.test/'}},
             {...base,id:'44444444-4444-4444-8444-444444444444',kind:'source',metadata:{...metadata,title:'Source two',provenanceUrl:'https://two.test/'}}],nextCursor:null})
      }
      return Response.json({ items: [], nextCursor: null })
    }),
  )
  render(
    <StaffSessionContext.Provider value={session}>
      <MemoryRouter>
        <AdminDatasetPage />
      </MemoryRouter>
    </StaffSessionContext.Provider>,
  )
  return { posts, user: userEvent.setup() }
}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
it('clears prior webpage selection when opening another source and blocks mismatched intake',async()=>{
  const {user,posts}=mount('admin',true,false,true)
  await user.click(await screen.findByRole('button',{name:/Source one ·/}))
  await user.selectOptions(screen.getByLabelText('Approved webpage'),jobId)
  expect((screen.getByRole('button',{name:'Queue approved webpage'}) as HTMLButtonElement).disabled).toBe(false)
  await user.click(screen.getByRole('button',{name:/Source two ·/}))
  expect((screen.getByLabelText('Approved webpage') as HTMLSelectElement).value).toBe('')
  await user.selectOptions(screen.getByLabelText('Approved webpage'),jobId)
  expect((screen.getByRole('button',{name:'Queue approved webpage'}) as HTMLButtonElement).disabled).toBe(true)
  expect(posts).toHaveLength(0)
})
it('requires a staff session and disables dataset mutations before migration', async () => {
  mount(null)
  expect(
    screen.getByRole('link', { name: 'Sign in with your staff account' }),
  ).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
  cleanup()
  mount('admin', false)
  await screen.findByText(/DATASET_SCHEMA_UNAVAILABLE/)
  expect(
    screen.getByRole('button', { name: 'Save draft' }).matches(':disabled'),
  ).toBe(true)
})
it('keeps publication explicit and denies developer publication', async () => {
  const { user } = mount('developer', true, true)
  await screen.findByRole('heading', {
    name: 'Release build · Ready to publish',
  })
  await user.type(
    screen.getByLabelText('Type PUBLISH to activate this release'),
    'PUBLISH',
  )
  expect(
    (
      screen.getByRole('button', {
        name: 'Publish release',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true)
  expect(fetch).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ method: 'POST' }),
  )
})
it('retries a saved mutation using the same UUID and never supplies an actor', async () => {
  const { user, posts } = mount()
  await screen.findByLabelText('Valencia')
  await user.type(screen.getByLabelText('Title'), 'Reviewed source')
  await user.click(screen.getByLabelText('Valencia'))
  await user.click(screen.getByRole('button', { name: 'Save draft' }))
  await screen.findByRole('alert')
  await user.click(screen.getByRole('button', { name: 'Retry saved action' }))
  await waitFor(() => expect(posts.length).toBe(2))
  expect(posts[0].requestId).toBe(posts[1].requestId)
  expect(posts[1]).not.toHaveProperty('actor')
  await screen.findByRole('heading', { name: 'Edit saved work' })
})
it('keeps a new record identity stable while staff edit its fields',async()=>{
  const {user}=mount()
  await screen.findByLabelText('Valencia')
  await user.selectOptions(screen.getByLabelText(/^Type/),'record')
  const field=screen.getByLabelText('Logical record ID') as HTMLInputElement
  const original=field.value
  await user.type(screen.getByLabelText('Campaign name'),'Synthetic reviewed campaign')
  await user.type(screen.getByLabelText('Organization name'),'Synthetic organization')
  expect(field.value).toBe(original)
})
