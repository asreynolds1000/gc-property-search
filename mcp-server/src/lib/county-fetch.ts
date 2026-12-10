import { USER_AGENT, TIMEOUT_MS } from './constants.js'

export const COUNTY_ORIGIN = 'https://www.greenvillecounty.org'
const COUNTY_HOSTS = new Set(['www.greenvillecounty.org', 'greenvillecounty.org'])
const MAX_BYTES = 50 * 1024 * 1024
/** The county site sits behind a bot filter that blocks bursts, so go gently. */
const MAX_CONCURRENT = 2
const MIN_GAP_MS = 400
const MAX_REDIRECTS = 5

/**
 * The county site answered, but not with the page we asked for: its error page, a bot filter
 * block, a redirect off the site, or the wrong kind of file. Callers must not treat this as
 * "no results".
 */
export class CountySiteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CountySiteError'
  }
}

/** A county page arrived but its markup is not what the parser knows. */
export class CountyParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CountyParseError'
  }
}

// One limiter for the whole process, so parallel tool calls cannot stack up requests.
let active = 0
let lastStart = 0
const waiting: Array<() => void> = []

function acquire(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal))
  if (active < MAX_CONCURRENT) {
    active++
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const go = () => {
      signal?.removeEventListener('abort', onAbort)
      active++
      resolve()
    }
    const onAbort = () => {
      const i = waiting.indexOf(go)
      if (i >= 0) waiting.splice(i, 1)
      reject(abortReason(signal!))
    }
    waiting.push(go)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function release(): void {
  active--
  const next = waiting.shift()
  if (next) next()
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Request aborted')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(abortReason(signal))
    }, { once: true })
  })
}

/** Space request starts out across the whole process. */
async function pace(signal?: AbortSignal): Promise<void> {
  const now = Date.now()
  const startAt = Math.max(now, lastStart + MIN_GAP_MS)
  lastStart = startAt
  if (startAt > now) await sleep(startAt - now, signal)
}

// The bot filter answers a new visitor with a redirect that sets cookies and expects them back.
// fetch() keeps no cookies, so keep them here, for the county's domain only.
const cookies = new Map<string, string>()

function storeCookies(headers: Headers): void {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const line of list) {
    const [pair] = line.split(';')
    const eq = pair.indexOf('=')
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
}

function cookieHeader(): string {
  return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ')
}

/** Test hook. */
export function resetCountySession(): void {
  cookies.clear()
  lastStart = 0
}

export interface CountyFetchOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError && /fetch failed|network|socket|ECONNRESET/i.test(`${error.message} ${String((error as { cause?: unknown }).cause ?? '')}`)
}

async function countyFetch(url: string, expect: 'html' | 'pdf', options: CountyFetchOptions = {}): Promise<Buffer> {
  try {
    return await countyFetchOnce(url, expect, options)
  } catch (error) {
    if (!isNetworkError(error) || options.signal?.aborted) throw error
    await sleep(1000, options.signal)
    return countyFetchOnce(url, expect, options)
  }
}

async function countyFetchOnce(url: string, expect: 'html' | 'pdf', options: CountyFetchOptions): Promise<Buffer> {
  const { signal, timeoutMs = TIMEOUT_MS } = options
  await acquire(signal)
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort(abortReason(signal!))
  signal?.addEventListener('abort', onOuterAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${timeoutMs / 1000}s: ${url}`)), timeoutMs)

  try {
    let current = new URL(url)
    let response: Response | undefined
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!COUNTY_HOSTS.has(current.hostname)) {
        throw new CountySiteError(`County site redirected off-site (${current.hostname}) for ${url}`)
      }
      await pace(controller.signal)
      const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
      if (cookies.size) headers.Cookie = cookieHeader()
      response = await fetch(current, { headers, redirect: 'manual', signal: controller.signal })
      storeCookies(response.headers)
      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        await discard(response)
        current = new URL(location, current)
        continue
      }
      break
    }
    if (!response) throw new CountySiteError(`No response from ${url}`)
    try {
      if (response.status >= 300 && response.status < 400) {
        throw new CountySiteError(`County site kept redirecting (more than ${MAX_REDIRECTS} times) for ${url}`)
      }
      if (/\/error\.aspx$/i.test(current.pathname)) {
        throw new CountySiteError(`County site returned its error page for ${url}`)
      }
      if (response.status === 403 || response.status === 429) {
        throw new CountySiteError(
          `The county site's bot filter is refusing requests right now (HTTP ${response.status}). Wait a few minutes and try again.`,
        )
      }
      if (!response.ok) {
        throw new CountySiteError(`County site returned HTTP ${response.status} for ${url}`)
      }
      const contentType = response.headers.get('content-type') || ''
      const wanted = expect === 'pdf' ? 'application/pdf' : 'text/html'
      if (!contentType.toLowerCase().includes(wanted)) {
        throw new CountySiteError(`Expected ${wanted} from ${url}, got "${contentType || 'no content type'}"`)
      }
      const declared = Number(response.headers.get('content-length') || 0)
      if (declared > MAX_BYTES) {
        throw new CountySiteError(`File too large (${declared} bytes): ${url}`)
      }
    } catch (error) {
      await discard(response)
      throw error
    }

    // The abort timer is still running here, so a stalled body read times out too.
    const body = await readLimited(response, url)
    if (expect === 'html') {
      // Every county page ends with an async Incapsula script tag, so the marker alone means
      // nothing. Only the challenge page's own markup counts; the endpoint parsers reject any
      // other page they do not recognize.
      const html = body.toString('utf8')
      if (/Incapsula incident/i.test(html) || /<iframe[^>]+_Incapsula_Resource/i.test(html)) {
        throw new CountySiteError(`The county site's bot filter served a challenge instead of ${url}. Wait a few minutes and try again.`)
      }
    }
    return body
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
    release()
  }
}

/** Drop a body we will not read, so its connection closes before the slot is released. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // already consumed or closed
  }
}

/** Read a body, stopping as soon as it passes the size limit. */
async function readLimited(response: Response, url: string): Promise<Buffer> {
  if (!response.body) return Buffer.from(await response.arrayBuffer())
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new CountySiteError(`File too large (over ${MAX_BYTES} bytes): ${url}`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

export async function fetchCountyHtml(url: string, options?: CountyFetchOptions): Promise<string> {
  return (await countyFetch(url, 'html', options)).toString('utf8')
}

export async function fetchCountyPdf(url: string, options?: CountyFetchOptions): Promise<Buffer> {
  return countyFetch(url, 'pdf', options)
}

/** Test hook: how many requests hold or wait for a slot. */
export function limiterState(): { active: number; waiting: number } {
  return { active, waiting: waiting.length }
}
