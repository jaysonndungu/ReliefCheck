import { Worker } from 'node:worker_threads'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  preprocessDocument,
  type ExtractedBlock,
} from '../ingestion/preprocess.js'
import type { SourceMetadata } from '@reliefcheck/contracts'

export function extractorVersionFor(mime: string): string {
  return mime === 'text/html'
    ? 'dataset-html-readability-v2'
    : 'dataset-text-pdf-readability-v1'
}
export const sha256 = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex')
export async function extractSnapshot(
  bytes: Uint8Array,
  mime: string,
  id: string,
  metadata: SourceMetadata,
) {
  if (bytes.length > 2_097_152) throw new Error('FILE_TOO_LARGE')
  const built = new URL('./parserWorker.js', import.meta.url)
  const packaged = new URL(
    '../../../.dataset-runtime/apps/api/dist/services/dataset/parserWorker.js',
    import.meta.url,
  )
  // Source-mode tests use the built worker too: npm run build is a prerequisite.
  const workerPath = existsSync(packaged)
    ? packaged
    : existsSync(built)
      ? built
      : new URL(
          '../../../dist/services/dataset/parserWorker.js',
          import.meta.url,
        )
  const blocks = await new Promise<ExtractedBlock[]>((resolve, reject) => {
    const worker = new Worker(workerPath, {
      execArgv: [],
      workerData: { bytes, mime },
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    })
    const timer = setTimeout(() => {
      void worker.terminate()
      reject(new Error('EXTRACTION_TIMEOUT'))
    }, 20_000)
    const finish = () => {
      clearTimeout(timer)
      void worker.terminate()
    }
    worker.once(
      'message',
      (message: { blocks?: ExtractedBlock[]; error?: string }) => {
        finish()
        message.blocks
          ? resolve(message.blocks)
          : reject(new Error(message.error ?? 'EXTRACTION_FAILED'))
      },
    )
    worker.once('error', () => {
      finish()
      reject(new Error('EXTRACTION_FAILED'))
    })
    worker.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer)
        reject(new Error('EXTRACTION_FAILED'))
      }
    })
  })
  if (blocks.reduce((n, b) => n + b.text.length, 0) > 100_000)
    throw new Error('TEXT_LIMIT')
  const document = {
    sourceId: id,
    contentHash: sha256(bytes),
    title: metadata.title,
    language: metadata.language,
    publicationDate: metadata.publicationDate,
    retrievedAt: new Date().toISOString(),
    blocks,
    warnings: [],
  }
  const preparation = preprocessDocument(document, {
    id,
    disaster: 'valencia-dana',
    reference: { kind: 'file', path: 'snapshot' },
  })
  return { document, preparation, extractorVersion: extractorVersionFor(mime) }
}
