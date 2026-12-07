import { test, expect, type Page } from '@playwright/test'

// Live Ask checks (US03/US09) on the deployed site: real API, real retrieval, real Gemini.
// Three chat questions per run, below the five-per-minute session limit. Generated answers vary,
// so assertions check the evidence contract (status, citations, source page), not exact wording.
const GENERATED = /^(Answer from reviewed evidence|Partially answered)$/

async function ask(page: Page, disaster: string, question: string) {
  await page.goto('/')
  await page.getByLabel('Disaster').selectOption({ label: disaster })
  await page.getByLabel('Your question').fill(question)
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/api/v1/chat') && r.request().method() === 'POST', { timeout: 60_000 })
  await page.getByRole('button', { name: /Ask ReliefCheck/ }).click()
  const response = await responsePromise
  expect(response.status(), 'chat API status').toBe(200)
  const body = await response.json()
  const heading = page.locator('#answer-heading')
  await expect(heading).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Question unavailable' })).toHaveCount(0)
  return { body, heading }
}

async function expectGroundedAnswer(page: Page, body: { status: string; citations: unknown[] }) {
  const heading = page.locator('#answer-heading')
  // A fallback is an honest degraded answer, but on an answerable question it is a US03 failure.
  await expect.soft(heading, `generated answer expected, API status was ${body.status}`).toHaveText(GENERATED)
  if (body.status === 'extractive_fallback') await expect(page.getByText('These are source excerpts, not a generated answer.')).toBeVisible()
  const sources = page.getByRole('region', { name: 'Supporting sources' })
  await expect(sources.getByRole('article').first()).toBeVisible()
  expect(await sources.getByRole('article').count()).toBe(body.citations.length)
  // Every generated claim carries an in-page reference to a returned source card.
  if (body.status !== 'extractive_fallback') await expect(page.getByRole('link', { name: /^Source \d+: / }).first()).toBeVisible()
}

test('Hurricane Melissa: an answerable question returns a cited answer whose source page opens', async ({ page }) => {
  const { body } = await ask(page, 'Hurricane Melissa', 'Where in Jamaica did Hurricane Melissa come ashore?')
  await expectGroundedAnswer(page, body)
  const citation = body.citations[0] as { sourceVersionId: string; title: string }
  await page.goto(`/sources/${citation.sourceVersionId}?releaseId=${body.snapshot.releaseId}&epoch=${body.snapshot.epoch}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(citation.title)
  await expect(page.getByRole('heading', { name: 'Reviewed excerpts' })).toBeVisible()
})

test('Valencia: a Spanish question returns a cited answer', async ({ page }) => {
  const { body } = await ask(page, 'Valencia DANA floods', '¿Qué tipo de ayuda dio Cáritas a las familias afectadas por la DANA?')
  await expectGroundedAnswer(page, body)
})

test('an unrelated question abstains instead of inventing an answer', async ({ page }) => {
  const { body, heading } = await ask(page, 'Hurricane Melissa', 'What is the bus timetable in Kingston this afternoon?')
  expect(body.claims).toHaveLength(0)
  await expect(heading).toHaveText(/^(Insufficient evidence|Relevant source excerpts)$/)
  await expect.soft(heading).toHaveText('Insufficient evidence')
})
