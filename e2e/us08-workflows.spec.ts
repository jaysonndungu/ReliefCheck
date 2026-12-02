import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const snapshot = { releaseId: id(1), epoch: 1, asOf: '2026-12-01T12:00:00Z' },
  hash = 'a'.repeat(64)
const citations = [
  {
    id: 'R1',
    sourceVersionId: id(6),
    title: 'Synthetic reviewed source',
    sourceUrl: null,
    publicationDate: '2024-11-01',
    reviewedAt: snapshot.asOf,
    locator: 'Evidence',
    excerpt: 'Synthetic reviewed sources document relief supplies.',
  },
]
const result = {
  status: 'published_warning_found',
  reasonCodes: ['CONFLICTING_RECORDS'],
  targetHost: 'synthetic.test',
  scope: null,
  matchedRecordIds: [id(3), id(5)],
  citationIds: ['R1'],
  historical: false,
  conflict: true,
}
const review = {
  requestId: id(9),
  snapshot,
  contextHash: hash,
  validUntil: '2099-01-01T00:00:00Z',
  result,
  targets: [
    {
      targetHost: 'synthetic.test',
      result,
      matches: [
        {
          recordVersionId: id(3),
          kind: 'campaign',
          title: 'Synthetic campaign',
          organizationName: 'Synthetic Organization',
          scope: 'exact_url',
          officialChannelUrl: 'https://synthetic.test/relief',
          publicationDate: null,
          reviewedAt: snapshot.asOf,
          historical: false,
          retracted: false,
          citationIds: ['R1'],
        },
        {
          recordVersionId: id(5),
          kind: 'warning',
          title: 'Synthetic dated warning',
          organizationName: null,
          scope: 'exact_url',
          officialChannelUrl: null,
          publicationDate: '2024-11-01',
          reviewedAt: snapshot.asOf,
          historical: false,
          retracted: false,
          citationIds: ['R1'],
        },
      ],
    },
  ],
  citations,
}
const channels = [3, 4].map((n) => ({
  campaignVersionId: id(n),
  organizationId: id(n + 10),
  organizationName: `Synthetic Organization ${n}`,
  campaignName: 'Synthetic campaign',
  disasterId: id(2),
  supportedNeeds: [],
  officialChannelUrl: null,
  sourceVersionId: id(6),
  sourceTitle: citations[0].title,
  sourceUrl: null,
  publicationDate: null,
  reviewedAt: snapshot.asOf,
  reviewExpiresAt: '2099-01-01T00:00:00Z',
  current: true,
  limitations: ['Synthetic demonstration only.'],
  evidence: [{ citationId: 'R1', fieldKey: 'identity', locator: 'Evidence', excerpt: citations[0].excerpt }],
}))

test('three public workflows, explicit buttons, conflict evidence, provider failure and stale context', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let generations = 0,
    epoch = 1,
    fail = false
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname
    if (path.endsWith('/health/live')) return route.fulfill({ json: { status: 'ok' } })
    if (path.endsWith('/disasters'))
      return route.fulfill({
        json: { disasters: [{ id: id(2), slug: 'synthetic', name: 'Synthetic disaster' }] },
      })
    if (path.endsWith('/corpus/snapshot')) return route.fulfill({ json: { ...snapshot, epoch } })
    if (path.endsWith('/appeals/review'))
      return route.fulfill({ json: { ...review, requestId: req.postDataJSON().requestId } })
    if (path.endsWith('/channels')) return route.fulfill({ json: { snapshot, needs: [], channels } })
    if (path.endsWith('/channels/compare'))
      return route.fulfill({
        json: {
          requestId: id(9),
          snapshot,
          channels,
          citations,
          contextHash: hash,
          validUntil: '2099-01-01T00:00:00Z',
        },
      })
    if (path.endsWith('/chat')) {
      generations++
      const data = req.postDataJSON()
      if (fail)
        return route.fulfill({
          status: 503,
          json: {
            requestId: id(9),
            error: {
              code: 'CHAT_UNAVAILABLE',
              message: 'Synthetic provider is unavailable.',
              retryable: true,
            },
          },
        })
      const mode = data.mode ?? 'factual'
      return route.fulfill({
        json: {
          requestId: data.requestId,
          snapshot,
          mode,
          contextHash: hash,
          retrievalMode: mode === 'factual' ? 'lexical_only' : 'registry',
          status: 'supported',
          claims: [{ text: 'Reviewed sources document relief supplies.', citationIds: ['R1'] }],
          citations,
          limitations: ['Synthetic demonstration only.'],
        },
      })
    }
    return route.fulfill({
      status: 404,
      json: { requestId: id(9), error: { code: 'NOT_FOUND', message: 'Not found', retryable: false } },
    })
  })
  await mkdir('docs/screenshots', { recursive: true })
  await page.goto('/')
  await page.getByLabel('Your question').fill('What relief supplies were documented?')
  await page.getByRole('button', { name: 'Ask ReliefCheck', exact: true }).click()
  await expect(
    page.locator('p').filter({ hasText: /^Reviewed sources document relief supplies\./ }),
  ).toBeVisible()
  expect(generations).toBe(1)
  await page.screenshot({ path: 'docs/screenshots/us08-home.png', fullPage: true })
  await page.goto('/appeal')
  await page.getByLabel('Donation URL or appeal text').fill('https://synthetic.test/relief')
  await page.getByRole('button', { name: 'Review appeal', exact: true }).click()
  await expect(page.getByText('Published warning found', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open reviewed channel destination' })).toHaveCount(0)
  expect(generations).toBe(1)
  await page.getByRole('button', { name: 'Explain this result' }).click()
  await expect(
    page.locator('p').filter({ hasText: /^Reviewed sources document relief supplies\./ }),
  ).toBeVisible()
  expect(generations).toBe(2)
  await page.screenshot({ path: 'docs/screenshots/us08-appeal.png', fullPage: true })
  await page.goto('/compare')
  await page.getByLabel(/Synthetic Organization 3/).check()
  await page.getByLabel(/Synthetic Organization 4/).check()
  await page.getByRole('button', { name: 'Compare selected (2)' }).click()
  await expect(page.getByRole('table')).toBeVisible()
  expect(generations).toBe(2)
  await page.getByRole('button', { name: 'Summarize comparison' }).click()
  await expect(
    page.locator('p').filter({ hasText: /^Reviewed sources document relief supplies\./ }),
  ).toBeVisible()
  expect(generations).toBe(3)
  await page.screenshot({ path: 'docs/screenshots/us08-comparison.png', fullPage: true })
  await page.setViewportSize({width:390,height:844})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true)
  await page.screenshot({path:'docs/screenshots/us08-comparison-mobile.png',fullPage:true})
  await page.setViewportSize({width:1365,height:1000})
  fail = true
  await page.getByRole('button', { name: 'Summarize comparison' }).click()
  await expect(page.getByRole('alert')).toContainText('The reviewed result remains available')
  await expect(page.getByRole('table')).toBeVisible()
  epoch = 2
  await page.getByRole('button', { name: 'Summarize comparison' }).click()
  await expect(page.getByRole('button', { name: 'Summarize comparison' })).toBeDisabled()
  expect(generations).toBe(4)
  expect(errors).toEqual([])
})
