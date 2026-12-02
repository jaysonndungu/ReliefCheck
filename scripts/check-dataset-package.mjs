// Trace the emitted API and the separately executed parser worker, then smoke-test in isolation.
import { nodeFileTrace } from '@vercel/nft'
import { stat, mkdtemp, mkdir, copyFile, rm, readFile } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { syntheticPdf } from './synthetic-pdf.mjs'

const root = resolve('.'),
  worker = 'apps/api/dist/services/dataset/parserWorker.js'
const outputPackage = JSON.parse(await readFile(join(root,'apps/api/dist/package.json'),'utf8'))
if (outputPackage.type !== 'module' || outputPackage.main !== 'index.js') {
  throw new Error('Compiled API must preserve its ES module scope and server entrypoint')
}
await stat(join(root,'apps/api/dist/app.js')).then(() => { throw new Error('App factory shadows the server entrypoint') }, error => { if (error.code !== 'ENOENT') throw error })
const trace = await nodeFileTrace(['apps/api/dist/index.js', worker], {
  base: root,
})
const fileList = new Set(
  [...trace.fileList].map((path) => path.replaceAll('\\', '/')),
)
for (const required of [
  worker,
  'node_modules/pdfjs-dist/legacy/build/pdf.mjs',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  'node_modules/jsdom/lib/api.js',
]) {
  if (!fileList.has(required))
    throw new Error(`Missing parser dependency: ${required}`)
}
let bytes = 0
const directory = await mkdtemp(join(tmpdir(), 'reliefcheck-package-'))
try {
  for (const file of fileList) {
    const source = join(root, file),
      dest = join(directory, file)
    const info = await stat(source)
    if (!info.isFile()) continue
    bytes += info.size
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(source, dest)
  }
  if (bytes > 200 * 1024 * 1024)
    throw new Error('API package exceeds the 200 MiB project budget')
  async function smoke(mime, data) {
    // Child process exit also releases native PDF/canvas DLL handles on Windows.
    const code = `import { Worker } from 'node:worker_threads';import { readFileSync } from 'node:fs';
      const worker=new Worker(new URL(process.argv[1]),{execArgv:[],workerData:{mime:process.argv[2],bytes:readFileSync(0)},resourceLimits:{maxOldGenerationSizeMb:128}});
      worker.once('message',async message=>{await worker.terminate();process.exit(message.blocks?.length?0:1)});
      worker.once('error',error=>{console.error(error.message);process.exit(1)});`
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        code,
        pathToFileURL(join(directory, worker)).href,
        mime,
      ],
      { input: Buffer.from(data), timeout: 25000, encoding: 'utf8' },
    )
    if (result.status !== 0)
      throw new Error(`Isolated ${mime} parser failed: ${result.stderr}`)
  }
  await smoke(
    'text/plain',
    'Synthetic retained relief evidence for isolated worker verification.',
  )
  await smoke('application/pdf', syntheticPdf())
  await smoke(
    'text/html',
    `<article><h1>Relief evidence</h1><p>${'Synthetic documented relief services provide food and shelter. '.repeat(30)}</p></article>`,
  )
  console.log(
    `Isolated API/worker package: ${fileList.size} files, ${(bytes / 1024 / 1024).toFixed(1)} MiB. Text, PDF and HTML workers passed.`,
  )
} finally {
  // Only this freshly created OS-temp directory is removed.
  if (!directory.startsWith(join(tmpdir(), 'reliefcheck-package-')))
    throw new Error('Unexpected package directory')
  await rm(directory, { recursive: true, force: true })
}
