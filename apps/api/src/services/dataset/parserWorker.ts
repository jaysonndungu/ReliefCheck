import { parentPort, workerData } from 'node:worker_threads'
import type { ExtractedBlock } from '../ingestion/preprocess.js'

async function extract(): Promise<ExtractedBlock[]> {
  const { bytes, mime } = workerData as { bytes: Uint8Array; mime: string }
  if (mime === 'application/pdf') {
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: false,
      disableFontFace: true,
      stopAtErrors: true,
    })
    const document = await task.promise
    try {
      if (document.numPages > 30) throw new Error('PDF_PAGE_LIMIT')
      const blocks: ExtractedBlock[] = []
      let size = 0
      for (let page = 1; page <= document.numPages; page++) {
        const content = await (await document.getPage(page)).getTextContent()
        const text = content.items
          .map((item) =>
            'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '',
          )
          .join('')
        size += text.length
        if (size > 100_000) throw new Error('TEXT_LIMIT')
        blocks.push({ text, page, heading: null })
      }
      if (!blocks.some((b) => b.text.trim())) throw new Error('PDF_NO_TEXT')
      return blocks
    } finally {
      await task.destroy()
    }
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (mime === 'text/html') {
    // jsdom executes no scripts and loads no subresources with these defaults.
    const [{ JSDOM }, { Readability }] = await Promise.all([
      import('jsdom'),
      import('@mozilla/readability'),
    ])
    const dom = new JSDOM(text)
    try {
      const { document } = dom.window
      const checkout = document.querySelector('form#form-steps[action="/b/steps/save"]')
      if (checkout) {
        // This donation template nests help and tax guidance inside the checkout.
        // Keep those sections before Readability flattens the rest of the form.
        checkout.replaceWith(...checkout.querySelectorAll('.step-container > .step-info'))
      }
      const article = new Readability(document).parse()
      if (!article?.textContent?.trim()) throw new Error('EMPTY_DOCUMENT')
      return [
        {
          text: article.textContent,
          page: null,
          heading: article.title?.slice(0, 500) || null,
        },
      ]
    } finally {
      dom.window.close()
    }
  }
  if (text.length > 100_000) throw new Error('TEXT_LIMIT')
  return text
    .split(/\n\s*\n/u)
    .map((text) => ({ text, page: null, heading: null }))
}
void extract().then(
  (blocks) => parentPort!.postMessage({ blocks }),
  (error) =>
    parentPort!.postMessage({
      error:
        error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'EXTRACTION_FAILED',
    }),
)
