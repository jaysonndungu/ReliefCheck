import { useEffect, useState, type FormEvent } from 'react'
import { ingestApprovedWebSource, uploadIngestionFile } from '../features/admin/ingestionApi'
import type { IngestionPreviewResponse } from '@reliefcheck/contracts'

export function AdminIngestionPage() {
  const [token, setToken] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [title, setTitle] = useState('')
  const [disaster, setDisaster] = useState<'valencia-dana' | 'hurricane-melissa'>('valencia-dana')
  const [publisher, setPublisher] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [sourceUrl, setSourceUrl] = useState('')
  const [result, setResult] = useState<IngestionPreviewResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { document.title = 'Admin ingestion · ReliefCheck' }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setResult(null)
    if (!token.trim() || !sourceId.trim() || !title.trim() || (!file && !sourceUrl.trim()) || (file && sourceUrl.trim())) {
      setError('Enter the staff token, source details, and exactly one file or approved HTTPS URL.')
      return
    }
    setBusy(true)
    try {
      const source = {
        id: sourceId.trim(), title: title.trim(), reference: file ? { kind: 'file', path: file.name } : { kind: 'web', url: sourceUrl.trim() },
        publisher: publisher.trim() || null, disaster, sourceType: 'background', language: null,
        publicationDate: null, reviewStatus: 'pending', reviewedBy: null, reviewedAt: null,
        notes: 'Uploaded through the staff ingestion screen; review before publication.',
      }
      setResult(file
        ? await uploadIngestionFile(token.trim(), source, file)
        : await ingestApprovedWebSource(token.trim(), source))
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The upload failed.')
    } finally { setBusy(false) }
  }

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Staff ingestion</h1>
      <p className="lead">Upload an authorized source for extraction and review. Uploads remain pending and are not published automatically.</p>
      <form className="admin-form" onSubmit={submit}>
        <label>Staff access token<input type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" /></label>
        <p className="form-help">The token is kept only in this page’s memory and is sent to the API as a bearer token.</p>
        <label>Source ID<input value={sourceId} onChange={(event) => setSourceId(event.target.value)} placeholder="JAM-09" /></label>
        <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Disaster<select value={disaster} onChange={(event) => setDisaster(event.target.value as typeof disaster)}><option value="valencia-dana">Valencia DANA floods</option><option value="hurricane-melissa">Hurricane Melissa</option></select></label>
        <label>Publisher (optional)<input value={publisher} onChange={(event) => setPublisher(event.target.value)} /></label>
        <label>Authorized document<input type="file" accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
        <label>Or approved HTTPS source URL<input type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://approved.example.org/report" /></label>
        <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Preparing preview…' : 'Prepare source for review'}</button>
      </form>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {result && <div className="ingestion-result" aria-live="polite"><h2>Preview ready</h2><p><strong>Status:</strong> Awaiting staff review</p><p><strong>Source hash:</strong> <code>{result.contentHash}</code></p><p><strong>Chunks:</strong> {result.chunkCount}</p>{result.flags.length > 0 && <p className="notice">Review flags: {result.flags.join(', ')}</p>}<ol>{result.preview.slice(0, 5).map((chunk) => <li key={chunk.ordinal}><p>{chunk.text}</p></li>)}</ol></div>}
    </section>
  )
}
