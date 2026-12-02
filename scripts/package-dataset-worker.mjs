// Build a self-contained worker tree; Vercel includes it verbatim, including dynamic PDF assets.
import { nodeFileTrace } from '@vercel/nft'
import { fileURLToPath } from 'node:url'
import { join, dirname, resolve } from 'node:path'
import { mkdir, copyFile, rm } from 'node:fs/promises'
const root = fileURLToPath(new URL('../', import.meta.url)),
  target = resolve(root, 'apps/api/.dataset-runtime')
if (target !== resolve(root, 'apps/api/.dataset-runtime'))
  throw new Error('Unexpected runtime target')
const { fileList } = await nodeFileTrace(
  [join(root, 'apps/api/dist/services/dataset/parserWorker.js')],
  { base: root, processCwd: root },
)
// Fixed generated directory inside this workspace, never a user-supplied path.
await rm(target, {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100,
})
for (const file of fileList) {
  const destination = join(target, file)
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(join(root, file), destination)
}
console.log(`Packaged dataset worker (${fileList.size} files).`)
