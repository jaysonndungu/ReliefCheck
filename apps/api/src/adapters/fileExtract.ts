import { createHash } from 'node:crypto'
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { IngestionInputError, MAX_EXTRACTED_CHARS, MAX_PDF_PAGES, MAX_SOURCE_BYTES, type ExtractedDocument } from './ingestionTypes.js'

export type FileInput = {
  sourceId: string
  bytes: Uint8Array
  filename: string
  mimeType: string
  retrievedAt?: string
}

const TEXT_MIME_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/x-markdown',
])

function normalizeText(value: string): string {
  return value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\t ]+/g, ' ').trim()
}

function splitBlocks(text: string): Array<{ text: string; page: null; heading: string | null }> {
  return text
    .split(/\n\s*\n/u)
    .map(normalizeText)
    .filter(Boolean)
    .map(block => ({ text: block, page: null, heading: null }))
}

function isPdf(input: FileInput): boolean {
  return input.mimeType.toLowerCase() === 'application/pdf' && /\.pdf$/iu.test(input.filename)
}

function validateInput(input: FileInput): void {
  if (input.bytes.byteLength === 0) {
    throw new IngestionInputError('EMPTY_FILE', 'The uploaded file is empty.')
  }
  if (input.bytes.byteLength > MAX_SOURCE_BYTES) {
    throw new IngestionInputError('FILE_TOO_LARGE', `Files must be at most ${MAX_SOURCE_BYTES} bytes.`)
  }
  if (!TEXT_MIME_TYPES.has(input.mimeType.toLowerCase()) && !isPdf(input)) {
    throw new IngestionInputError(
      'UNSUPPORTED_FILE_TYPE',
      'Only UTF-8 TXT, Markdown, and text-based PDF files are supported.',
    )
  }
  if (!isPdf(input) && !/\.(?:txt|md|markdown)$/iu.test(input.filename)) {
    throw new IngestionInputError('UNSUPPORTED_FILE_TYPE', 'The filename must end in .txt, .md, or .markdown.')
  }
}

async function extractPdf(input: FileInput): Promise<ExtractedDocument> {
  try {
    const loadingTask = getDocument({ data: input.bytes, useSystemFonts: false })
    const pdf = await loadingTask.promise
    if (pdf.numPages > MAX_PDF_PAGES) {
      await loadingTask.destroy()
      throw new IngestionInputError('PDF_TOO_MANY_PAGES', `PDF files must be at most ${MAX_PDF_PAGES} pages.`)
    }
    const blocks: ExtractedDocument['blocks'] = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const text = content.items
        .map((item) => 'str' in item ? item.str : '')
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim()
      if (text) blocks.push({ text, page: pageNumber, heading: null })
      page.cleanup()
    }
    await loadingTask.destroy()
    const cleaned = blocks.map((block) => block.text).join('\n\n')
    if (!cleaned) throw new IngestionInputError('EMPTY_EXTRACTION', 'No text could be extracted from the PDF.')
    if (cleaned.length > MAX_EXTRACTED_CHARS) {
      throw new IngestionInputError('EXTRACTED_TEXT_TOO_LARGE', `Extracted text must be at most ${MAX_EXTRACTED_CHARS} characters.`)
    }
    return {
      sourceId: input.sourceId,
      contentHash: createHash('sha256').update(input.bytes).digest('hex'),
      title: input.filename.replace(/\.pdf$/iu, ''), language: null, publicationDate: null,
      retrievedAt: input.retrievedAt ?? new Date().toISOString(), blocks, warnings: [],
    }
  } catch (error) {
    if (error instanceof IngestionInputError) throw error
    throw new IngestionInputError('PDF_EXTRACTION_FAILED', 'The PDF could not be read as text. It may be encrypted, malformed, or image-only.')
  }
}

export async function extractTextFile(input: FileInput): Promise<ExtractedDocument> {
  validateInput(input)
  if (isPdf(input)) return extractPdf(input)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes)
  } catch {
    throw new IngestionInputError('INVALID_FILE_ENCODING', 'Text and Markdown files must be valid UTF-8.')
  }
  const normalizedText = normalizeText(text)
  if (!normalizedText) {
    throw new IngestionInputError('EMPTY_EXTRACTION', 'No text could be extracted from the file.')
  }
  if (normalizedText.length > MAX_EXTRACTED_CHARS) {
    throw new IngestionInputError('EXTRACTED_TEXT_TOO_LARGE', `Extracted text must be at most ${MAX_EXTRACTED_CHARS} characters.`)
  }

  return {
    sourceId: input.sourceId,
    contentHash: createHash('sha256').update(input.bytes).digest('hex'),
    title: input.filename.replace(/\.(?:txt|md|markdown)$/iu, ''),
    language: null,
    publicationDate: null,
    retrievedAt: input.retrievedAt ?? new Date().toISOString(),
    blocks: splitBlocks(text),
    warnings: [],
  }
}
