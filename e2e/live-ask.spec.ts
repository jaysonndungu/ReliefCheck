import { test, expect, type Page } from '@playwright/test'

// Live Ask checks (US03/US09) on the deployed site: real API, real retrieval, real Gemini.
// Five chat requests per run (three factual, two US08 explanations), each in its own browser session. Generated answers vary,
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
  await page.locator('section.chat-result').screenshot({ path: test.info().outputPath('factual-answer.png') })
  const citation = body.citations[0] as { sourceVersionId: string; title: string }
  await page.goto(`/sources/${citation.sourceVersionId}?releaseId=${body.snapshot.releaseId}&epoch=${body.snapshot.epoch}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(citation.title)
  await expect(page.getByRole('heading', { name: 'Reviewed excerpts' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('source-page.png') })
})

test('Valencia: a Spanish question returns a cited answer', async ({ page }) => {
  const { body } = await ask(page, 'Valencia DANA floods', '¿Qué tipo de ayuda dio Cáritas a las familias afectadas por la DANA?')
  await expectGroundedAnswer(page, body)
  await page.locator('section.chat-result').screenshot({ path: test.info().outputPath('spanish-answer.png') })
})

test('an unrelated question abstains instead of inventing an answer', async ({ page }) => {
  const { body, heading } = await ask(page, 'Hurricane Melissa', 'What is the bus timetable in Kingston this afternoon?')
  expect(body.claims).toHaveLength(0)
  await expect(heading).toHaveText(/^(Insufficient evidence|Relevant source excerpts)$/)
  await expect.soft(heading).toHaveText('Insufficient evidence')
  await page.locator('section.chat-result').screenshot({ path: test.info().outputPath('abstention.png') })
})

// US08: the same deployed app selects the other two prompt modes from validated workflow context.
async function explain(page: Page, label: string, mode: string) {
  const panel = page.getByRole('region', { name: 'AI explanation' })
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/api/v1/chat') && r.request().method() === 'POST', { timeout: 60_000 })
  await panel.getByRole('button', { name: label }).click()
  const response = await responsePromise
  expect(response.status(), 'explanation API status').toBe(200)
  const body = await response.json()
  expect(body.mode, 'server-selected prompt mode').toBe(mode)
  await expect.soft(page.getByText('Preparing an explanation from the same reviewed evidence…')).toHaveCount(0)
  expect.soft(body.status, 'generated explanation expected').toMatch(/^(supported|partial)$/)
  if (body.claims.length) await expect(panel.getByRole('link', { name: /^Source \d+: / }).first()).toBeVisible()
  await expect(panel.getByText('This explanation cannot certify a donation or rank charities.').or(panel.getByText(/reviewed result and supporting excerpts remain available/))).toBeVisible()
  return { body, panel }
}

test('Appeal: a deterministic status comes first, then an optional cited explanation that never upgrades it', async ({ page }) => {
  await page.goto('/appeal')
  await page.getByLabel('Disaster').selectOption({ label: 'Hurricane Melissa' })
  await page.getByLabel('Donation URL or appeal text').fill('https://donate.redcrossredcrescent.org/ifrc/hurricane-melissa/~my-donation?_cv=1')
  await page.getByRole('button', { name: 'Review appeal' }).click()
  const status = page.getByText('Documented official channel').first()
  await expect(status).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('appeal-status.png') })
  const { panel } = await explain(page, 'Explain this result', 'appeal_explanation')
  await expect(status, 'the deterministic result stays on screen').toBeVisible()
  await panel.screenshot({ path: test.info().outputPath('appeal-explanation.png') })
})

test('Compare: two reviewed organizations are summarized without ranking', async ({ page }) => {
  await page.goto('/compare')
  await page.getByLabel('Disaster').selectOption({ label: 'Hurricane Melissa' })
  const options = page.getByRole('group', { name: 'Channels to compare' }).getByRole('checkbox')
  await expect(options.nth(1)).toBeVisible()
  await options.nth(0).check()
  await options.nth(1).check()
  await page.getByRole('button', { name: 'Compare selected (2)' }).click()
  await expect(page.getByRole('region', { name: 'Channel comparison' })).toBeVisible()
  await page.getByRole('region', { name: 'Channel comparison' }).screenshot({ path: test.info().outputPath('comparison-table.png') })
  const { body, panel } = await explain(page, 'Summarize comparison', 'comparison')
  for (const claim of body.claims) expect(claim.text).not.toMatch(/\b(best|most effective|ranked|we recommend|lowest overhead)\b/i)
  await panel.screenshot({ path: test.info().outputPath('comparison-summary.png') })
})
