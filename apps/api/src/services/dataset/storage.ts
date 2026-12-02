/** Private, server-only snapshots. Keys are immutable content addresses, never filenames. */
export interface SnapshotStorage {
  available(): Promise<boolean>
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>
  get(key: string): Promise<Uint8Array>
}
export function createSnapshotStorage(
  env: NodeJS.ProcessEnv,
): SnapshotStorage | null {
  const {
    SUPABASE_URL: base,
    SUPABASE_SERVICE_ROLE_KEY: key,
    DATASET_STORAGE_BUCKET: bucket,
  } = env
  if (!base || !key || !bucket) return null
  const root = new URL(`/storage/v1/`, base)
  if (root.protocol !== 'https:') return null
  const headers = { Authorization: `Bearer ${key}`, apikey: key }
  async function call(path: string, init: RequestInit = {}) {
    const response = await fetch(new URL(path, root), {
      ...init,
      headers: { ...headers, ...init.headers },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error('STORAGE_UNAVAILABLE')
    return response
  }
  const path = (name: string) =>
    `object/${encodeURIComponent(bucket!)}/${name.split('/').map(encodeURIComponent).join('/')}`
  return {
    async available() {
      try {
        const response = await call(`bucket/${encodeURIComponent(bucket!)}`)
        const info = (await response.json()) as { public?: boolean }
        return info.public === false
      } catch {
        return false
      }
    },
    async put(name, bytes, mime) {
      // Content addressed retries may overwrite only identical bytes.
      await call(path(name), {
        method: 'POST',
        headers: { 'Content-Type': mime, 'x-upsert': 'true' },
        body: Buffer.from(bytes),
      })
    },
    async get(name) {
      const response = await call(path(name))
      if (Number(response.headers.get('content-length')) > 2_097_152)
        throw new Error('FILE_TOO_LARGE')
      const reader = response.body?.getReader()
      if (!reader) throw new Error('STORAGE_UNAVAILABLE')
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        size += next.value.length
        if (size > 2_097_152) {
          await reader.cancel()
          throw new Error('FILE_TOO_LARGE')
        }
        chunks.push(next.value)
      }
      return Buffer.concat(chunks)
    },
  }
}
