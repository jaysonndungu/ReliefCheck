import { IngestionInputError } from './ingestionTypes.js'

export type MultipartPart = {
  name: string
  filename: string | null
  contentType: string | null
  data: Buffer
}

function quoted(value: string): string {
  return value.replace(/^"|"$/gu, '')
}

export function parseSingleFileMultipart(body: Buffer, contentType: string): MultipartPart[] {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/iu.exec(contentType)
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
  if (!boundary) throw new IngestionInputError('INVALID_MULTIPART', 'The upload boundary is missing.')

  const marker = Buffer.from(`--${boundary}`)
  const parts: MultipartPart[] = []
  let cursor = body.indexOf(marker)
  while (cursor >= 0) {
    const partStart = cursor + marker.length
    if (body.subarray(partStart, partStart + 2).toString() === '--') break
    const headerStart = partStart + 2
    const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), headerStart)
    if (headerEnd < 0) throw new IngestionInputError('INVALID_MULTIPART', 'The upload headers are malformed.')
    const headers = body.subarray(headerStart, headerEnd).toString('utf8')
    const nextBoundary = body.indexOf(marker, headerEnd + 4)
    if (nextBoundary < 0) throw new IngestionInputError('INVALID_MULTIPART', 'The upload boundary is incomplete.')
    const dataEnd = nextBoundary - 2
    const disposition = /^content-disposition:\s*form-data;\s*(.+)$/imu.exec(headers)?.[1]
    const name = /(?:^|;)\s*name=("[^"]*"|[^;\s]+)/iu.exec(disposition ?? '')?.[1]
    if (!name) throw new IngestionInputError('INVALID_MULTIPART', 'An upload field is missing its name.')
    const filenameMatch = /(?:^|;)\s*filename=("[^"]*"|[^;\s]+)/iu.exec(disposition ?? '')
    const contentTypeMatch = /^content-type:\s*([^\r\n]+)/imu.exec(headers)
    parts.push({
      name: quoted(name),
      filename: filenameMatch?.[1] ? quoted(filenameMatch[1]) : null,
      contentType: contentTypeMatch?.[1]?.trim().toLowerCase() ?? null,
      data: body.subarray(headerEnd + 4, dataEnd),
    })
    cursor = nextBoundary
  }
  if (!parts.length) throw new IngestionInputError('EMPTY_UPLOAD', 'The upload did not contain any fields.')
  return parts
}
