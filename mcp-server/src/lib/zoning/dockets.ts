import { COUNTY_ORIGIN, CountyParseError, fetchCountyHtml } from '../county-fetch.js'
import { TtlCache, cleanText, decodeEntities, extractPins } from '../settle.js'
import type { DocketDetail, DocketGridResult, DocketGridRow, DocketOutcome, DocketSummary, ZoningCase } from '../../types/zoning.js'

export const ZONING_APP_URL = `${COUNTY_ORIGIN}/apps/zoning`

export interface DocketSearchParams {
  owner?: string
  street?: string
  docket?: string
  pin?: string
  taxSheet?: string
  year?: string
}

/**
 * Build the docket search URL. Every parameter is sent exactly once: the county joins repeated
 * values with a comma, which silently narrows the search instead of failing.
 */
export function buildDocketSearchUrl(params: DocketSearchParams): string {
  const query = new URLSearchParams()
  query.set('yr', params.year?.trim() ?? '')
  query.set('own', params.owner?.trim() ?? '')
  query.set('doc', docketSearchKey(params.docket))
  query.set('pID', params.taxSheet?.trim() ?? '')
  query.set('st', params.street?.trim() ?? '')
  query.set('pin', params.pin?.trim() ?? '')
  query.set('actID', '')
  return `${ZONING_APP_URL}/Default.aspx?${query.toString()}`
}

/**
 * The county's docket field matches the year and number without the letter prefix: "2026-060"
 * finds CZ-2026-060, while "CZ-2026-060" finds nothing.
 */
export function docketSearchKey(docket?: string): string {
  const clean = (docket ?? '').trim().toUpperCase()
  const m = clean.match(/^([A-Z]{1,3})\s*-?\s*(\d{4})\s*-\s*(\d+)$/)
  return m ? `${m[2]}-${m[3]}` : clean
}

function parseDocketNumber(docket: string): { prefix?: string; year: string; num: number } | null {
  const m = docket.trim().toUpperCase().match(/^(?:([A-Z]{1,3})\s*-?\s*)?(\d{4})\s*-\s*(\d+)$/)
  return m ? { prefix: m[1], year: m[2], num: Number(m[3]) } : null
}

/** Same docket, ignoring zero padding; the prefix counts only when the caller gave one. */
export function sameDocket(candidate: string, wanted: string): boolean {
  const a = parseDocketNumber(candidate)
  const b = parseDocketNumber(wanted)
  if (!a || !b) return candidate.trim().toUpperCase() === wanted.trim().toUpperCase()
  return a.year === b.year && a.num === b.num && (!b.prefix || a.prefix === b.prefix)
}

const NO_RECORDS = 'No records found for your search'

/** Parse the docket search grid. Returns no rows only when the page says so. */
export function parseDocketGrid(html: string): DocketGridResult {
  const tableStart = html.indexOf('id="tbl_ZoningSearch"')
  if (tableStart < 0) {
    if (html.includes(NO_RECORDS)) return { totalRecords: 0, rows: [] }
    throw new CountyParseError('Docket search page has neither a results table nor the county no-results message')
  }
  const tableEnd = html.indexOf('</table>', tableStart)
  const table = html.slice(tableStart, tableEnd < 0 ? undefined : tableEnd)

  const label = table.match(/lbl_Count"[^>]*>\s*(\d+)\s+records?\s+found/i)
  if (!label) throw new CountyParseError('Docket search page has no "records found" count')
  const totalRecords = Number(label[1])

  const rows: DocketGridRow[] = []
  for (const tr of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = tr[1]
    const recId = rowHtml.match(/Details\.aspx\?RecID=(\d+)/i)?.[1]
    if (!recId) continue
    const cells = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cleanText(m[1]))
    if (cells.length < 8) {
      throw new CountyParseError(`Docket search row ${recId} has ${cells.length} cells, expected 8`)
    }
    const [, owner, year, docketNumber, taxSheet, lot, pinText, street] = cells
    rows.push({ recId, owner, year, docketNumber, taxSheet, lot, pinText, pins: extractPins(pinText), street })
  }

  if (rows.length !== totalRecords) {
    throw new CountyParseError(`Docket search page says ${totalRecords} records but ${rows.length} rows were read`)
  }
  return { totalRecords, rows }
}

/** Group grid rows by docket number, newest first. */
export function groupDockets(rows: DocketGridRow[]): DocketSummary[] {
  const byDocket = new Map<string, DocketSummary>()
  for (const row of rows) {
    const key = row.docketNumber.toUpperCase()
    let d = byDocket.get(key)
    if (!d) {
      d = {
        docketNumber: row.docketNumber,
        year: row.year,
        owners: [],
        streets: [],
        parcels: [],
        recId: row.recId,
        detailUrl: detailUrl(row.recId),
      }
      byDocket.set(key, d)
    }
    if (row.owner && !d.owners.includes(row.owner)) d.owners.push(row.owner)
    if (row.street && !d.streets.includes(row.street)) d.streets.push(row.street)
    d.parcels.push({ recId: row.recId, taxSheet: row.taxSheet, lot: row.lot, pinText: row.pinText, pins: row.pins })
  }
  return [...byDocket.values()].sort(compareDockets)
}

function compareDockets(a: DocketSummary, b: DocketSummary): number {
  const ya = Number(a.year) || 0
  const yb = Number(b.year) || 0
  if (ya !== yb) return yb - ya
  const na = Number(a.docketNumber.match(/(\d+)\s*$/)?.[1] ?? 0)
  const nb = Number(b.docketNumber.match(/(\d+)\s*$/)?.[1] ?? 0)
  return nb - na
}

/** The parcel-history shape (kept from before 1.2.0, with additions). */
export function toZoningCase(d: DocketSummary, matchedBy?: 'pin' | 'tax_sheet'): ZoningCase {
  return {
    recId: d.recId,
    year: d.year,
    docketNumber: d.docketNumber,
    description: d.streets.join('; '),
    ...(d.outcome?.value && { action: d.outcome.value }),
    ...(d.outcome?.date && { actionDate: d.outcome.date }),
    detailUrl: d.detailUrl,
    ...(d.owners.length > 0 && { owner: d.owners.join('; ') }),
    ...(d.outcome && { outcome: d.outcome }),
    ...(d.outcomeError && { outcomeError: d.outcomeError }),
    parcels: d.parcels,
    ...(matchedBy && { matchedBy }),
  }
}

export function detailUrl(recId: string): string {
  return `${ZONING_APP_URL}/Details.aspx?RecID=${encodeURIComponent(recId)}`
}

/** A Council action is final; committee and Planning Commission results are recommendations. */
export function outcomeFrom(pc: string, committee: string, council: string, finalDate: string): DocketOutcome {
  if (council) return { stage: 'council', value: council, ...(finalDate && { date: finalDate }), final: true }
  if (committee) return { stage: 'committee', value: committee, final: false }
  if (pc) return { stage: 'planning_commission', value: pc, final: false }
  return { stage: 'none', value: '', final: false }
}

/** Parse a docket detail page (`Details.aspx?RecID=N`). */
export function parseDocketDetail(html: string, recId: string): DocketDetail {
  const start = html.indexOf('class="listViewTable"')
  if (start < 0) throw new CountyParseError(`Docket detail ${recId}: no details table`)
  const end = html.indexOf('</table>', start)
  const table = html.slice(start, end < 0 ? undefined : end)

  const text = new Map<string, string>()
  const raw = new Map<string, string>()
  for (const m of table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) {
    const label = cleanText(m[1]).replace(/:$/, '').trim()
    const value = cleanText(m[2])
    // "Council District" appears twice; keep the first non-empty value.
    if (!text.get(label)) {
      text.set(label, value)
      raw.set(label, m[2])
    }
  }
  const docketNumber = text.get('Docket Number') ?? ''
  if (!docketNumber) throw new CountyParseError(`Docket detail ${recId}: no docket number`)

  const docketRaw = raw.get('Docket Number') ?? ''
  const notice = cleanText(docketRaw.match(/<span[^>]*color:\s*red[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '')
  const bareDocket = cleanText(docketRaw.replace(/<span[\s\S]*?<\/span>/gi, ''))

  const get = (label: string) => text.get(label) ?? ''
  const pc = get('Planning Commission Recommendation')
  const committee = get('Committee Recommendation')
  const council = get('Council Action')
  const finalDate = get('Final Date')
  const pinText = get('PIN')

  const detail: DocketDetail = {
    recId,
    docketNumber: bareDocket || docketNumber,
    ...(notice && { notice }),
    monthYear: get('Month/Year'),
    pinText,
    pins: extractPins(pinText),
    taxSheet: get('Tax Sheet'),
    block: get('Block'),
    lot: get('Lot'),
    numberOfLots: get('Number of Lots'),
    owners: get('Owner(s)'),
    frontage: get('Frontage'),
    jurisdiction: get('Jurisdiction'),
    currentZoning: get('Zoned'),
    requestedZoning: get('Requested Zone'),
    areaPlan: get('Area Plan'),
    compPlanCharacterArea: get('Comp Plan Character Area'),
    consistentWithCompPlan: get('Consistent with Comp Plan'),
    consistentWithAreaPlan: get('Consistent with Area Plan'),
    planningCommission: pc,
    committee,
    councilAction: council,
    councilDistrict: get('Council District'),
    finalDate,
    outcome: outcomeFrom(pc, committee, council, finalDate),
    detailUrl: detailUrl(recId),
  }
  const staff = linkFrom(raw.get('Staff Report'))
  const map = linkFrom(raw.get('Zoning Map'))
  const plat = linkFrom(raw.get('Plat'))
  if (staff) detail.staffReportUrl = staff
  if (map) detail.zoningMapUrl = map
  if (plat) detail.platUrl = plat
  return detail
}

/** A document link, or undefined when the county hides it or it points at an empty folder. */
function linkFrom(cellHtml?: string): string | undefined {
  if (!cellHtml) return undefined
  const a = cellHtml.match(/<a\b([^>]*)>/i)
  if (!a) return undefined
  if (/display:\s*none/i.test(a[1])) return undefined
  const href = a[1].match(/href=['"]([^'"]*)['"]/i)?.[1]
  if (!href || /\/$/.test(href)) return undefined
  return new URL(decodeEntities(href), `${ZONING_APP_URL}/`).toString()
}

export async function searchDockets(params: DocketSearchParams, signal?: AbortSignal): Promise<DocketGridResult> {
  const html = await fetchCountyHtml(buildDocketSearchUrl(params), { signal })
  return parseDocketGrid(html)
}

// Detail pages change only when a docket moves to its next stage, so an hour is safe and it
// keeps repeated outcome lookups from tripping the county's bot filter.
const detailCache = new TtlCache<DocketDetail>(60 * 60 * 1000)

export async function getDocketDetail(recId: string, signal?: AbortSignal): Promise<DocketDetail> {
  const hit = detailCache.get(recId)
  if (hit) return hit
  const detail = parseDocketDetail(await fetchCountyHtml(detailUrl(recId), { signal }), recId)
  detailCache.set(recId, detail)
  return detail
}

/**
 * The county pads docket numbers inconsistently (CZ-2019-45 next to CZ-2018-030). Return search
 * keys for the number as given, then without and with zero padding.
 */
export function docketVariants(docket: string): string[] {
  const d = parseDocketNumber(docket)
  if (!d) return [docketSearchKey(docket)]
  const given = docketSearchKey(docket)
  const n = String(d.num)
  return [...new Set([given, `${d.year}-${n}`, `${d.year}-${n.padStart(2, '0')}`, `${d.year}-${n.padStart(3, '0')}`])]
}

export async function findDocket(docket: string, signal?: AbortSignal): Promise<{ docketNumber: string; result: DocketGridResult }> {
  for (const key of docketVariants(docket)) {
    const result = await searchDockets({ docket: key }, signal)
    const rows = result.rows.filter((r) => sameDocket(r.docketNumber, docket))
    if (rows.length) return { docketNumber: rows[0].docketNumber, result: { totalRecords: rows.length, rows } }
  }
  return { docketNumber: docket, result: { totalRecords: 0, rows: [] } }
}
