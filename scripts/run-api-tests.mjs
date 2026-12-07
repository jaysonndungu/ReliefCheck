// Explicit filenames work on both Windows shells and POSIX; no shell glob expansion.
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const files = readdirSync('apps/api/test').filter(name => name.endsWith('.test.ts')).sort()
// Parser/jsdom workers have real memory and deadline limits. Bound suite concurrency
// so a cold Windows checkout does not start every heavy dependency tree at once.
const concurrency = process.platform === 'win32' ? 1 : 2
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', `--test-concurrency=${concurrency}`, ...files.map(name => `apps/api/test/${name}`)], { stdio: 'inherit' })
process.exit(result.status ?? 1)
