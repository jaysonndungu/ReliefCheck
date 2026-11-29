// Explicit filenames work on both Windows shells and POSIX; no shell glob expansion.
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const files = readdirSync('apps/api/test').filter(name => name.endsWith('.test.ts')).sort()
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files.map(name => `apps/api/test/${name}`)], { stdio: 'inherit' })
process.exit(result.status ?? 1)
