import { readFile } from 'node:fs/promises'
import { loadConfig } from '../../config/env.js'
import { createPool } from '../../db/pool.js'
import { importRegistry } from './importRegistry.js'

async function main() {
  const [path, ...extra] = process.argv.slice(2)
  if (!path || extra.length) throw new Error('Usage: npm run dataset:registry -- <reviewed-registry.json>')
  const config = loadConfig({ ...process.env, DATABASE_URL: process.env.CORPUS_OPERATOR_DATABASE_URL })
  if (!config.database) throw new Error('Set CORPUS_OPERATOR_DATABASE_URL')
  const raw = JSON.parse((await readFile(path, 'utf8')).replace(/^\ufeff/u, ''))
  const pool = createPool(config.database)
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const ids = await importRegistry(client, raw)
      await client.query('COMMIT')
      console.log(`Imported ${ids.length} reviewed versions; no release was published.`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } finally {
    await pool.end()
  }
}
main().catch(() => {
  console.error(
    'Registry import failed. Check reviewed metadata, source references, grants, and duplicate version IDs.',
  )
  process.exitCode = 1
})
