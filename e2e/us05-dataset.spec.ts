import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import pg from 'pg'
import { createApp } from '../apps/api/src/application.js'
import {
  createPgDataset,
  DatasetService,
} from '../apps/api/src/services/dataset/datasetService.js'
import { createPublishedCorpus } from '../apps/api/src/db/publishedCorpus.js'
import { createPgRecovery } from '../apps/api/src/db/recovery.js'
import { createPgOperations } from '../apps/api/src/services/operations.js'
import type { SnapshotStorage } from '../apps/api/src/services/dataset/storage.js'
// @ts-expect-error local runner helper is JavaScript
import { localMigrations } from '../scripts/local-migrations.mjs'

const name = `reliefcheck-us05-browser-${randomUUID()}`,
  admin = randomUUID()
let pool: pg.Pool, appPool: pg.Pool, server: Server
const snapshots = new Map<string, Uint8Array>()
const storage: SnapshotStorage = {
  async available() {
    return true
  },
  async put(k, b) {
    snapshots.set(k, b)
    await pool.query('INSERT INTO storage.objects(name,metadata) VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET metadata=excluded.metadata',[k,JSON.stringify({size:b.length})])
  },
  async get(k) {
    const b = snapshots.get(k)
    if (!b) throw new Error('STORAGE_UNAVAILABLE')
    return b
  },
}
function docker(...args: string[]) {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error('Disposable Docker setup failed')
  return result.stdout.trim()
}
test.beforeAll(async () => {
  docker(
    'run',
    '--name',
    name,
    '-e',
    'POSTGRES_PASSWORD=us05-browser-only',
    '-e',
    'POSTGRES_DB=reliefcheck_us05_browser',
    '-p',
    '127.0.0.1::5432',
    '-d',
    'pgvector/pgvector:pg17',
  )
  const port = docker('port', name, '5432/tcp').split(':').at(-1),
    url = `postgresql://postgres:us05-browser-only@127.0.0.1:${port}/reliefcheck_us05_browser`
  pool = new pg.Pool({ connectionString: url })
  for (let i = 0; i < 40; i++) {
    try {
      await pool.query('SELECT 1')
      break
    } catch {
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  await pool.query(
    "CREATE ROLE reliefcheck_app LOGIN PASSWORD 'us05-browser-only'",
  )
  for (const migration of localMigrations()) await pool.query(migration.sql)
  await pool.query('CREATE SCHEMA storage; CREATE TABLE storage.objects(name text PRIMARY KEY,metadata jsonb NOT NULL)')
  await pool.query(`GRANT USAGE ON SCHEMA relief,extensions TO reliefcheck_app;
    GRANT SELECT ON relief.staff_roles,relief.disasters,relief.active_corpus,relief.published_chunks TO reliefcheck_app;
    CREATE POLICY staff_roles_app_read ON relief.staff_roles FOR SELECT TO reliefcheck_app USING(true);`)
  await pool.query(
    "INSERT INTO relief.staff_roles(user_id,role) VALUES($1,'admin')",
    [admin],
  )
  const restricted = new URL(url)
  restricted.username = 'reliefcheck_app'
  appPool = new pg.Pool({ connectionString: restricted.href })
  await startApi()
})
async function startApi() {
  const corpus = createPublishedCorpus(appPool)
  // Fixture-only Auth/provider/Storage; actual HTTP, restricted SQL, parser, publication and retrieval.
  const app = createApp({
    publicOrigin: 'http://127.0.0.1:5183',
    operations: createPgOperations(appPool),
    readiness: null,
    staffAuth: {
      async verifyToken() {
        return admin
      },
      roles: {
        async findEnabledRole() {
          return 'admin'
        },
      },
    },
    webDist: null,
    dataset: new DatasetService(createPgDataset(appPool), storage, async () => [
      1,
      ...Array(767).fill(0),
    ],undefined,createPgOperations(appPool)),
    recovery: createPgRecovery(appPool),
    listDisasters: corpus.listDisasters,
    sourceEvidence: corpus.sourceEvidence,
    appealRegistry: corpus.appealRegistry,
    chat: { retrieval: corpus.retrieval, embedder: null, generator: null },
  })
  server = await new Promise((resolve) => {
    const instance = app.listen(5182, '127.0.0.1', () => resolve(instance))
  })
}
test.afterAll(async () => {
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  )
  await appPool?.end()
  await pool?.end()
  docker('rm', '-f', name)
})

test('real staff workflow: upload, review both disasters, restart/resume, explicit publish and cited evidence', async ({
  page,
}, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', async (response) => {
    if (response.status() >= 400 && response.url().includes('/admin/dataset'))
      console.log(
        'LOCAL SYNTHETIC HTTP CHECK',
        response.status(),
        await response.text(),
      )
  })
  await page.route(
    'https://supabase.synthetic.test/auth/v1/**',
    async (route) => {
      const now = Math.floor(Date.now() / 1000),
        token = [
          Buffer.from('{"alg":"ES256"}').toString('base64url'),
          Buffer.from(
            JSON.stringify({ sub: admin, exp: now + 3600, iat: now }),
          ).toString('base64url'),
          'synthetic',
        ].join('.')
      await route.fulfill({
        json: {
          access_token: token,
          refresh_token: 'fixture-only',
          token_type: 'bearer',
          expires_in: 3600,
          user: {
            id: admin,
            aud: 'authenticated',
            email: 'staff@example.test',
            role: 'authenticated',
            app_metadata: {},
            user_metadata: {},
            created_at: '2026-11-01T00:00:00Z',
          },
        },
      })
    },
  )
  async function login() {
    await page.goto('/staff/login')
    await page.getByLabel('Staff email').fill('staff@example.test')
    await page.getByLabel('Password', { exact: true }).fill('synthetic')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Knowledge-base recovery' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page
      .getByRole('navigation', { name: 'Primary', exact: true })
      .getByRole('link', { name: 'Dataset', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'Dataset management' }),
    ).toBeVisible()
  }
  await login()
  const disasters = (
    await pool.query('SELECT id,name FROM relief.disasters ORDER BY name')
  ).rows
  for (const [index, d] of disasters.entries()) {
    if (index)
      await page
        .getByRole('button', { name: 'New source', exact: true })
        .click()
    await page
      .getByLabel('Title', { exact: true })
      .fill(`Synthetic ${d.name} relief`)
    await page.getByLabel(d.name, { exact: true }).check()
    // New source defaults to the first disaster; deselect it for the second fixture.
    for (const other of disasters.filter((v) => v.id !== d.id))
      await page.getByLabel(other.name, { exact: true }).uncheck()
    await page.getByLabel('Authority').selectOption('primary')
    await page.getByRole('button', { name: 'Save draft', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Edit saved work' }),
    ).toBeVisible()
    await page
      .getByLabel('TXT, Markdown, or text PDF (2 MB, 30 pages)')
      .setInputFiles({
        name: `fixture-${index}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from(
          `Synthetic ${d.name} relief evidence documents shelter, food supplies and community services. This is classroom demonstration evidence only.`,
        ),
      })
    await page
      .getByRole('button', { name: 'Save uploaded snapshot', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Resume', exact: true })
      .first()
      .click()
    await expect(
      page
        .getByRole('heading', { name: 'Source extraction · awaiting review' })
        .first(),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'Open source review', exact: true })
      .first()
      .click()
    await expect(
      page.getByRole('heading', { name: 'Review extracted evidence' }),
    ).toBeVisible()
    await page
      .getByLabel(
        'I checked the extracted passages, metadata, evidence and any warnings.',
      )
      .check()
    await page
      .getByRole('button', { name: 'Approve evidence', exact: true })
      .click()
    await expect(page.getByText(/Revision 3 · approved\. Saving/)).toBeVisible()
  }
  // Review structured records against the newly approved, unpublished passages.
  await page.getByLabel(/^Type/).selectOption('record')
  const sourceVersion = (
    await pool.query(
      'SELECT v.id FROM relief.source_versions v JOIN relief.source_disasters sd ON sd.source_version_id=v.id WHERE sd.disaster_id=$1',
      [disasters[0].id],
    )
  ).rows[0].id
  async function addEvidence(fields: string[]) {
    await page.getByLabel(/^Approved source/).selectOption(sourceVersion)
    const passages = page.getByLabel(/^Passage/)
    const chunk = (
      await pool.query(
        'SELECT id FROM relief.chunks WHERE source_version_id=$1 ORDER BY ordinal LIMIT 1',
        [sourceVersion],
      )
    ).rows[0].id
    await passages.selectOption(chunk)
    for (const field of fields) {
      await page.getByLabel(/^Field/).selectOption(field)
      await page
        .getByRole('button', { name: 'Add field evidence', exact: true })
        .click()
    }
  }
  async function approveRecord() {
    await page.getByRole('button', { name: 'Save draft', exact: true }).click()
    await page
      .getByLabel(
        'I checked the extracted passages, metadata, evidence and any warnings.',
      )
      .check()
    await page
      .getByRole('button', { name: 'Approve evidence', exact: true })
      .click()
    await expect(page.getByText(/Revision 2 · approved\. Saving/)).toBeVisible()
  }
  const logicalId = await page.getByLabel('Logical record ID').inputValue()
  await page
    .getByLabel('Organization name', { exact: true })
    .fill('Synthetic relief organization')
  await page
    .getByLabel('Campaign name', { exact: true })
    .fill('Synthetic relief campaign')
  expect(await page.getByLabel('Logical record ID').inputValue()).toBe(
    logicalId,
  )
  await page
    .getByLabel('Reviewed target', { exact: true })
    .fill('https://example.org/relief')
  await page
    .getByLabel('Official channel URL', { exact: true })
    .fill('https://example.org/relief')
  await addEvidence(['identity', 'channel', 'match'])
  await approveRecord()
  await page.getByRole('button', { name: 'New record', exact: true }).click()
  await page.getByLabel(/^Record type/).selectOption('warning')
  await page
    .getByLabel('Warning title', { exact: true })
    .fill('Synthetic published warning')
  await page
    .getByLabel('Reviewed target', { exact: true })
    .fill('https://example.org/relief')
  await addEvidence(['warning', 'match'])
  await approveRecord()
  for (const group of ['Campaign versions', 'Warning versions']) {
    const fieldset = page.getByRole('group', { name: group, exact: true })
    await expect(fieldset.getByRole('checkbox')).toHaveCount(1)
    await fieldset.getByRole('checkbox').check()
  }
  const approved = page.getByRole('group', {
    name: 'Approved sources',
    exact: true,
  })
  await expect(approved.getByRole('checkbox')).toHaveCount(2)
  for (const checkbox of await approved.getByRole('checkbox').all())
    await checkbox.check()
  await page
    .getByRole('button', { name: 'Start resumable build', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Release build · embedding' }),
  ).toBeVisible()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await startApi()
  await page.reload()
  await expect(
    page.getByRole('link', { name: 'Sign in with your staff account' }),
  ).toBeVisible()
  await login()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Release build · Ready to publish' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Publish release', exact: true }),
  ).toBeDisabled()
  expect(
    (await pool.query('SELECT active_release_id FROM relief.kb_state')).rows[0]
      .active_release_id,
  ).toBeNull()
  await page.evaluate(() => {
    const p = document.createElement('p')
    p.textContent =
      'Synthetic US05 local workflow — invented evidence and staff; disposable PostgreSQL.'
    p.style.cssText = 'background:#fff0ca;padding:12px;text-align:center'
    document.body.prepend(p)
  })
  await page.screenshot({
    path: info.outputPath('dataset-desktop.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: info.outputPath('dataset-mobile.png'),
    fullPage: true,
  })
  await page.getByLabel('Type PUBLISH to activate this release').fill('PUBLISH')
  await page
    .getByRole('button', { name: 'Publish release', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Release build · published' }),
  ).toBeVisible()
  const membership = (
    await pool.query('SELECT count(*) FROM relief.published_chunks')
  ).rows[0].count
  expect(Number(membership)).toBe(2)
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('link', { name: 'Check an Appeal', exact: true }).click()
  await page
    .getByLabel('Disaster', { exact: true })
    .selectOption(disasters[0].id)
  await page
    .getByLabel('Donation URL or appeal text', { exact: true })
    .fill('https://example.org/relief')
  await page.getByRole('button', { name: 'Review appeal', exact: true }).click()
  await expect(
    page.getByText('Published warning found', { exact: true }).first(),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(
    page.getByRole('heading', {
      name: 'Check the evidence before you donate.',
    }),
  ).toBeVisible()
  await page
    .getByLabel('Your question', { exact: true })
    .fill('What shelter and food supplies are documented?')
  await page
    .getByRole('button', { name: 'Ask ReliefCheck', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Supporting sources' }),
  ).toBeVisible()
  await page.getByRole('link', {name:'Open public evidence excerpt'}).first().click()
  await expect(page.getByText('The original upload is private. Only these reviewed excerpts are public.')).toBeVisible()
  await expect(page.getByRole('link', {name:'Staff workspace'})).toBeVisible()
  await page.getByRole('link', {name:'Back to Ask ReliefCheck'}).click()
  await page.getByRole('link', {name:'Compare Channels Explore reviewed relief channels side by side.'}).click()
  await expect(page).toHaveURL(/\/compare$/)
  await expect(page.getByRole('link', {name:'Staff workspace'})).toBeVisible()
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.includes('auth-token')),
    ),
  ).toEqual([])
  expect(errors).toEqual([])
})
