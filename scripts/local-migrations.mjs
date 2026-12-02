import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'

/** Historical sync copies are identical; conflicting numbered migrations are never guessed. */
export function localMigrations(directory = 'db/migrations') {
  const found = new Map()
  for (const name of readdirSync(directory)
    .filter((n) => /^\d{4}.*\.sql$/.test(n))
    .sort()) {
    const number = name.slice(0, 4),
      sql = readFileSync(`${directory}/${name}`, 'utf8')
    const digest = createHash('sha256').update(sql).digest('hex'),
      previous = found.get(number)
    if (previous && previous.digest !== digest) throw new Error(`Conflicting migration number ${number}`)
    if (!previous) found.set(number, { number, name, sql, digest })
  }
  return [...found.values()]
}
