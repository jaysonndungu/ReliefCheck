// Always creates a disposable local container. Never reads DATABASE_URL or .env.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import pg from 'pg'
import { localMigrations } from './local-migrations.mjs'
import { seedDatasetUpgrade } from './dataset-upgrade-fixture.mjs'

const name = `reliefcheck-us11-${randomUUID()}`
function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || 'Docker failed; start Docker Desktop and retry.')
  return result.stdout.trim()
}
let pool
let created = false
try {
  docker('run', '--name', name, '-e', 'POSTGRES_PASSWORD=us11-local-only', '-e', 'POSTGRES_DB=reliefcheck_us11_test',
    '-p', '127.0.0.1::5432', '-d', 'pgvector/pgvector:pg17')
  created = true
  const port = docker('port', name, '5432/tcp').split(':').at(-1)
  const url = `postgresql://postgres:us11-local-only@127.0.0.1:${port}/reliefcheck_us11_test`
  pool = new pg.Pool({ connectionString: url })
  let ready = false
  for (let attempt = 0; attempt < 50; attempt++) {
    try { await pool.query('SELECT 1'); ready = true; break } catch { await setTimeout(300) }
  }
  if (!ready) throw new Error('Disposable Postgres did not become ready.')
  await pool.query("CREATE ROLE reliefcheck_app LOGIN PASSWORD 'us11-app-local-only'")
  for (const migration of localMigrations()) {
    const verify = migration.number === '0008' ? await seedDatasetUpgrade(pool) : null
    await pool.query(migration.sql)
    await verify?.()
  }
  await pool.query(`GRANT USAGE ON SCHEMA relief, extensions TO reliefcheck_app;
    GRANT SELECT ON relief.staff_roles, relief.disasters, relief.active_corpus, relief.published_chunks TO reliefcheck_app;
    CREATE POLICY staff_roles_app_read ON relief.staff_roles FOR SELECT TO reliefcheck_app USING (true);`)
  for (const file of ['us11-recovery.postgres.ts','us08-registry.postgres.ts','us05-dataset.postgres.ts','operations.postgres.ts']) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', `apps/api/test/${file}`], {
      stdio: 'inherit', env: { ...process.env, US11_TEST_DATABASE_URL: url },
    })
    if (result.status !== 0) { process.exitCode=result.status ?? 1; break }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Recovery database tests failed.')
  process.exitCode = 1
} finally {
  await pool?.end()
  if (created) docker('rm', '-f', name)
}
