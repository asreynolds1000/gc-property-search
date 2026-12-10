import { CountyParseError, fetchCountyHtml } from '../county-fetch.js'
import { TtlCache, cleanText, extractPins } from '../settle.js'
import { ZONING_APP_URL } from './dockets.js'
import type { BzaCase } from '../../types/zoning.js'

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

export function bzaUrl(year: number, month: number): string {
  return `${ZONING_APP_URL}/BZAPublicHearing.aspx?year=${year}&month=${month}`
}

const KNOWN: Record<string, keyof BzaCase> = {
  'Applicant': 'applicant',
  'Property Location': 'location',
  'PIN': 'pinText',
  'Request': 'request',
  'Reason': 'reason',
  'Hearing Date': 'hearingDate',
  'Decision': 'decision',
  'Conditions': 'conditions',
}

/**
 * Parse a Board of Zoning Appeals monthly hearing page. Returns no cases only when the page
 * shows the county's own no-records message for the requested month.
 */
export function parseBzaPage(html: string, year: number, month: number): BzaCase[] {
  const label = html.match(/lbl_MonthYear"[^>]*>\s*([A-Za-z]+)\s+(\d{4})/)
  if (!label) throw new CountyParseError(`BZA page for ${month}/${year}: no month label`)
  const shownMonth = MONTHS.indexOf(label[1].toLowerCase()) + 1
  if (shownMonth !== month || Number(label[2]) !== year) {
    throw new CountyParseError(`BZA page shows ${label[1]} ${label[2]}, not ${MONTHS[month - 1]} ${year}`)
  }

  const blocks = html.split(/<table class="body2">/i).slice(1)
  if (blocks.length === 0) {
    if (/lbl_NoRecords"[^>]*>\s*No records were found/i.test(html)) return []
    throw new CountyParseError(`BZA page for ${month}/${year}: no cases and no no-records message`)
  }

  const cases: BzaCase[] = []
  for (const block of blocks) {
    const table = block.slice(0, block.search(/<\/table>/i))
    const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
      [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => cleanText(c[1])),
    )
    const first = rows[0] ?? []
    if (!/Docket Number/i.test(first[0] ?? '') || !first[1]) {
      throw new CountyParseError(`BZA page for ${month}/${year}: a case block has no docket number`)
    }
    const c: BzaCase = {
      docketNumber: first[1],
      month,
      year,
      applicant: '',
      location: '',
      pinText: '',
      pins: [],
      request: '',
      reason: '',
      hearingDate: '',
      decision: '',
      conditions: '',
    }
    if (first[3]) c.notice = first[3]
    for (const cells of rows.slice(1)) {
      const name = (cells[1] ?? '').replace(/:$/, '').trim()
      if (!name) continue
      const value = cells[3] ?? ''
      const key = KNOWN[name]
      if (key) (c as unknown as Record<string, unknown>)[key] = value
      else if (value) c.otherFields = { ...(c.otherFields ?? {}), [name]: value }
    }
    c.pins = extractPins(c.pinText)
    cases.push(c)
  }
  return cases
}

const monthCache = new TtlCache<BzaCase[]>(60 * 60 * 1000)

export async function getBzaMonth(year: number, month: number, signal?: AbortSignal): Promise<BzaCase[]> {
  const key = `${year}-${month}`
  const hit = monthCache.get(key)
  if (hit) return hit
  const cases = parseBzaPage(await fetchCountyHtml(bzaUrl(year, month), { signal }), year, month)
  monthCache.set(key, cases)
  return cases
}

export function matchesQuery(c: BzaCase, query?: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  const values = [c.docketNumber, c.applicant, c.location, c.pinText, c.request, c.reason, c.decision, c.conditions, ...Object.values(c.otherFields ?? {})]
  return values.some((v) => v.toLowerCase().includes(q))
}
