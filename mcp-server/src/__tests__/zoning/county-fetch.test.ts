import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { CountySiteError, fetchCountyHtml, fetchCountyPdf, limiterState, resetCountySession } from '../../lib/county-fetch.js'
import { TtlCache, extractPins, settleWithin, cleanText } from '../../lib/settle.js'

const URL_OK = 'https://www.greenvillecounty.org/apps/zoning/Default.aspx?yr=2026'

function fakeResponse(opts: { status?: number; type?: string; body?: string; location?: string; setCookie?: string }) {
  const body = Buffer.from(opts.body ?? '<html>ok</html>')
  const headers = new Headers({ 'content-type': opts.type ?? 'text/html; charset=utf-8' })
  if (opts.location) headers.set('location', opts.location)
  if (opts.setCookie) headers.append('set-cookie', opts.setCookie)
  const status = opts.status ?? 200
  return {
    ok: status < 300,
    status,
    headers,
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  }
}

/** A fetch mock that answers each URL (by pathname) from a list of responses, in order. */
function routes(map: Record<string, Array<Parameters<typeof fakeResponse>[0]>>) {
  const seen: Array<{ url: string; cookie?: string }> = []
  const fn = vi.fn(async (url: URL | string, init?: RequestInit) => {
    const u = new URL(String(url))
    seen.push({ url: u.toString(), cookie: (init?.headers as Record<string, string> | undefined)?.Cookie })
    const queue = map[u.hostname + u.pathname]
    const next = queue && (queue.length > 1 ? queue.shift()! : queue[0])
    if (!next) throw new TypeError('fetch failed')
    return fakeResponse(next)
  })
  vi.stubGlobal('fetch', fn)
  return seen
}

const ZONING = 'www.greenvillecounty.org/apps/zoning/Default.aspx'

beforeEach(() => resetCountySession())
afterEach(() => vi.unstubAllGlobals())

describe('fetchCountyHtml', () => {
  it('returns the page when it is the page asked for', async () => {
    routes({ [ZONING]: [{ body: '<html>grid</html>' }] })
    await expect(fetchCountyHtml(URL_OK)).resolves.toBe('<html>grid</html>')
  })

  it('replays the bot filter cookie through its redirect', async () => {
    const seen = routes({
      [ZONING]: [{ status: 302, location: URL_OK, setCookie: 'visid_incap_1=abc; path=/; HttpOnly' }, { body: '<html>grid</html>' }],
    })
    await expect(fetchCountyHtml(URL_OK)).resolves.toBe('<html>grid</html>')
    expect(seen[0].cookie).toBeUndefined()
    expect(seen[1].cookie).toBe('visid_incap_1=abc')
  })

  it.each([
    ['the county error page', { [ZONING]: [{ status: 302, location: '/apps/zoning/Error.aspx' }], 'www.greenvillecounty.org/apps/zoning/Error.aspx': [{ body: 'oops' }] }, /error page/],
    ['an off-site redirect', { [ZONING]: [{ status: 302, location: 'https://example.com/login' }] }, /off-site/],
    ['a bot filter block', { [ZONING]: [{ status: 403 }] }, /bot filter is refusing/],
    ['an HTTP error', { [ZONING]: [{ status: 503 }] }, /HTTP 503/],
    ['the wrong content type', { [ZONING]: [{ type: 'application/json' }] }, /Expected text\/html/],
    ['a bot challenge page', { [ZONING]: [{ body: '<html><head><META NAME="robots" CONTENT="noindex,nofollow"></head><body><iframe id="main-iframe" src="/_Incapsula_Resource?CWUDNSAI=1"></iframe></body></html>' }] }, /challenge/],
    ['an Incapsula incident page', { [ZONING]: [{ body: '<html>Request unsuccessful. Incapsula incident ID: 123</html>' }] }, /challenge/],
    ['an endless redirect', { [ZONING]: [{ status: 302, location: URL_OK }] }, /kept redirecting/],
  ])('throws on %s instead of returning it as a page', async (_, map, message) => {
    routes(map as Record<string, Array<Parameters<typeof fakeResponse>[0]>>)
    const error = await fetchCountyHtml(URL_OK).catch((e) => e)
    expect(error).toBeInstanceOf(CountySiteError)
    expect(error.message).toMatch(message)
  })

  it('accepts a normal page that ends with the async bot filter script', async () => {
    const page = `<html>${'x'.repeat(20_000)}<script src="/_Incapsula_Resource?SWJIYLWA=1" async></script></html>`
    routes({ [ZONING]: [{ body: page }] })
    await expect(fetchCountyHtml(URL_OK)).resolves.toBe(page)
  })

  it('accepts a compact page that carries only the async filter script', async () => {
    const page = '<html><span id="lbl_NoRecords">No records were found for this month.</span><script src="/_Incapsula_Resource?x=1" async></script></html>'
    routes({ [ZONING]: [{ body: page }] })
    await expect(fetchCountyHtml(URL_OK)).resolves.toBe(page)
  })

  it('stops reading a body as soon as it passes the size limit', async () => {
    let pulled = 0
    const chunk = new Uint8Array(1024 * 1024)
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(chunk)
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { headers: { 'content-type': 'application/pdf' } })))
    await expect(fetchCountyPdf(URL_OK)).rejects.toThrow(/too large/)
    expect(pulled).toBeLessThan(60)
  })

  it('retries once after a dropped connection', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      if (calls === 1) throw new TypeError('fetch failed')
      return fakeResponse({ body: 'second try' })
    }))
    await expect(fetchCountyHtml(URL_OK)).resolves.toBe('second try')
    expect(calls).toBe(2)
  })

  it('rejects HTML where a PDF was expected', async () => {
    routes({ [ZONING]: [{}] })
    await expect(fetchCountyPdf(URL_OK)).rejects.toThrow(/Expected application\/pdf/)
  })

  it('never runs more than 2 county requests at once', async () => {
    let peak = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        peak = Math.max(peak, limiterState().active)
        await new Promise((r) => setTimeout(r, 10))
        return fakeResponse({})
      }),
    )
    await Promise.all(Array.from({ length: 5 }, () => fetchCountyHtml(URL_OK)))
    expect(peak).toBe(2)
    expect(limiterState()).toEqual({ active: 0, waiting: 0 })
  })
})

describe('settleWithin', () => {
  it('keeps finished results and marks the rest incomplete at the deadline', async () => {
    const fast = async () => 'fast'
    const slow = (signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        const t = setTimeout(() => resolve('slow'), 1000)
        signal.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new Error('aborted'))
        })
      })
    const [a, b] = await settleWithin([fast, slow], 30)
    expect(a).toEqual({ value: 'fast' })
    expect(b.incomplete).toBe(true)
  })

  it('does not call an early failure incomplete when a slower task hits the deadline', async () => {
    const failsFast = async () => { throw new Error('county error page') }
    const slow = (signal: AbortSignal) =>
      new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const [a, b] = await settleWithin([failsFast, slow], 30)
    expect(a).toEqual({ error: 'county error page' })
    expect(b.incomplete).toBe(true)
  })

  it('reports a failure that is not a timeout as an error', async () => {
    const [r] = await settleWithin([async () => { throw new Error('boom') }], 1000)
    expect(r).toEqual({ error: 'boom' })
  })
})

describe('TtlCache', () => {
  it('expires entries and caps its size', () => {
    vi.useFakeTimers()
    const cache = new TtlCache<number>(1000, 2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('c')).toBe(3)
    vi.advanceTimersByTime(1001)
    expect(cache.get('c')).toBeUndefined()
    vi.useRealTimers()
  })
})

describe('text helpers', () => {
  it('extracts parcel numbers', () => {
    expect(extractPins('0533020100600, 0533020100701 and 05330201007137')).toEqual([
      '0533020100600',
      '0533020100701',
      '05330201007137',
    ])
    expect(extractPins('P004000100100 and P004000100200')).toEqual(['P004000100100', 'P004000100200'])
    expect(extractPins('')).toEqual([])
  })

  it('cleans markup and entities', () => {
    expect(cleanText('<td>November&nbsp;2026 &amp; <b>more</b></td>')).toBe('November 2026 & more')
    expect(cleanText('literal &amp;lt; stays')).toBe('literal &lt; stays')
    expect(cleanText('&#39;quoted&#x27; &unknown;')).toBe("'quoted' &unknown;")
  })
})
