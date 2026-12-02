import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib'
import ipaddr from 'ipaddr.js'

const MAX = 2_097_152
export function approvedHttps(value: string): URL {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    isIP(url.hostname) ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
    /[\\\s]/u.test(value)
  )
    throw new Error('URL_NOT_ALLOWED')
  return url
}
export function publicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast'
  } catch {
    return false
  }
}
/** No automatic redirects/proxy, no shared agent, pinned DNS address and original TLS servername. */
export async function fetchApprovedPage(
  value: string,
  allowedHosts: readonly string[],
  stillApproved: () => Promise<void>,
  signal: AbortSignal,
  transport: {
    lookup: (
      host: string,
      options: { all: true; verbatim: true },
    ) => Promise<{ address: string; family: number }[]>
    get: typeof https.get
  } = { lookup, get: https.get },
): Promise<Uint8Array> {
  let url = approvedHttps(value)
  for (let redirect = 0; redirect <= 3; redirect++) {
    if (!allowedHosts.includes(url.hostname)) throw new Error('URL_NOT_ALLOWED')
    await stillApproved()
    signal.throwIfAborted()
    const answers = await new Promise<{ address: string; family: number }[]>(
      (resolve, reject) => {
        const aborted = () => {
          signal.removeEventListener('abort', aborted)
          reject(new Error('FETCH_TIMEOUT'))
        }
        signal.addEventListener('abort', aborted, { once: true })
        void transport
          .lookup(url.hostname, { all: true, verbatim: true })
          .then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', aborted))
      },
    )
    signal.throwIfAborted()
    if (!answers.length || answers.some((a) => !publicAddress(a.address)))
      throw new Error('URL_NOT_ALLOWED')
    const selected = answers[0]!
    const outcome = await new Promise<{
      location?: string
      bytes?: Uint8Array
    }>((resolve, reject) => {
      const request = transport.get(
        url,
        {
          agent: false,
          servername: url.hostname,
          rejectUnauthorized: true,
          signal,
          lookup: (_host, _options, callback) =>
            callback(null, [
              { address: selected.address, family: selected.family },
            ]),
          headers: {
            Accept: 'text/html',
            'Accept-Encoding': 'gzip, deflate, br',
            'User-Agent': 'ReliefCheck-reviewed-ingestion/1',
          },
        },
        (response) => {
          if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
            response.destroy()
            resolve({ location: response.headers.location ?? '' })
            return
          }
          if (
            response.statusCode !== 200 ||
            !/^text\/html(?:;|$)/i.test(response.headers['content-type'] ?? '')
          ) {
            response.destroy()
            reject(new Error('UNSUPPORTED_CONTENT'))
            return
          }
          let compressed = 0,
            expanded = 0
          response.on('data', (chunk: Buffer) => {
            compressed += chunk.length
            if (compressed > MAX) response.destroy(new Error('FILE_TOO_LARGE'))
          })
          const encoding = response.headers['content-encoding']
          if (
            encoding &&
            !['identity', 'gzip', 'deflate', 'br'].includes(encoding)
          ) {
            response.destroy()
            reject(new Error('UNSUPPORTED_CONTENT'))
            return
          }
          const decoder =
            encoding === 'gzip'
              ? createGunzip()
              : encoding === 'deflate'
                ? createInflate()
                : encoding === 'br'
                  ? createBrotliDecompress()
                  : null
          const stream = decoder ? response.pipe(decoder) : response
          const chunks: Buffer[] = []
          response.on('error', reject)
          stream.on('error', reject)
          stream.on('data', (chunk: Buffer) => {
            expanded += chunk.length
            if (expanded > MAX) {
              stream.destroy()
              response.destroy()
              reject(new Error('FILE_TOO_LARGE'))
            } else chunks.push(chunk)
          })
          stream.on('end', () => resolve({ bytes: Buffer.concat(chunks) }))
        },
      )
      request.setTimeout(8_000, () =>
        request.destroy(new Error('FETCH_TIMEOUT')),
      )
      request.on('error', reject)
    })
    if (outcome.bytes) {
      await stillApproved()
      return outcome.bytes
    }
    if (!outcome.location || redirect === 3) throw new Error('REDIRECT_LIMIT')
    url = approvedHttps(new URL(outcome.location, url).href)
  }
  throw new Error('REDIRECT_LIMIT')
}
