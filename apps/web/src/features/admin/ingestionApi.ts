import { ADMIN_INGESTIONS_FILE_PATH, ADMIN_INGESTIONS_WEB_PATH, API_PREFIX, ingestionPreviewResponseSchema } from '@reliefcheck/contracts'

export async function uploadIngestionFile(token: string, source: Record<string, unknown>, file: File) {
  const form = new FormData()
  form.append('source', JSON.stringify(source))
  form.append('file', file, file.name)
  const response = await fetch(`${API_PREFIX}${ADMIN_INGESTIONS_FILE_PATH}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof body === 'object' && body && 'error' in body && typeof body.error === 'object' && body.error && 'message' in body.error
      ? String(body.error.message)
      : `Upload failed with HTTP ${response.status}.`
    throw new Error(message)
  }
  return ingestionPreviewResponseSchema.parse(body)
}

export async function ingestApprovedWebSource(token: string, source: Record<string, unknown>) {
  const response = await fetch(`${API_PREFIX}${ADMIN_INGESTIONS_WEB_PATH}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source }),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`Web ingestion failed with HTTP ${response.status}.`)
  return ingestionPreviewResponseSchema.parse(body)
}
