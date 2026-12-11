import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { settleWithin, startDeadline, type Deadline } from '../lib/settle.js'
import { findDocket, getDocketDetail, groupDockets, sameDocket, searchDockets, toZoningCase } from '../lib/zoning/dockets.js'
import { ACTIVE_DOCKETS_URL, filterActiveDockets, getActiveDockets } from '../lib/zoning/active-dockets.js'
import { getBzaMonth, matchesQuery } from '../lib/zoning/bza.js'
import { getPdfText, listYearFiles, searchText } from '../lib/zoning/planning-commission.js'
import type { DocketSummary, PlanningFile, PlanningItem } from '../types/zoning.js'

/** Stay under the MCP client's default 60-second request timeout. */
const DEADLINE_MS = 45_000
const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const

const SCOPE_NOTE =
  'Covers unincorporated Greenville County only. Cases inside a city (Greer, Mauldin, Simpsonville, Fountain Inn, Travelers Rest, Greenville) are decided by that city and do not appear, so an empty result does not mean nothing happened.'

function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

function fail(prefix: string, error: unknown) {
  return {
    content: [{ type: 'text' as const, text: `${prefix}: ${error instanceof Error ? error.message : String(error)}` }],
    isError: true,
  }
}

/** Attach each docket's outcome from its detail page, within the deadline. */
async function addOutcomes(dockets: DocketSummary[], dl: Deadline): Promise<string[]> {
  const settled = await settleWithin(
    dockets.map((d) => (s: AbortSignal) => getDocketDetail(d.recId, s)),
    dl.remaining(),
    dl.signal,
  )
  const incomplete: string[] = []
  settled.forEach((r, i) => {
    if (r.value) dockets[i].outcome = r.value.outcome
    else {
      dockets[i].outcomeError = r.error
      if (r.incomplete) incomplete.push(dockets[i].docketNumber)
    }
  })
  return incomplete
}

export function registerZoningTools(server: McpServer): void {
  // -- get_zoning_history ----------------------------------------------------
  server.registerTool(
    'get_zoning_history',
    {
      title: 'Zoning history for one parcel',
      description:
        'Rezoning dockets filed on one parcel, by PIN, as a list: docket number, year, street, latest result (action, actionDate) and detail URL, plus owner, outcome stage and parcels. A docket is filed on the parcel as it existed then, so a lot carved out later usually shows nothing. Set tax_sheet_fallback to search the parcel\'s tax sheet (first 6 digits of the PIN) when the PIN finds nothing, as the county advises for older records; those entries are marked matchedBy "tax_sheet" and may be neighbouring parcels. To search by owner or street, use search_zoning_dockets. ' +
        SCOPE_NOTE,
      inputSchema: {
        pin: z.string().describe('Property PIN, e.g. 0544020103500'),
        include_outcomes: z.boolean().optional().describe('Fetch each docket\'s result (default true, first 10 dockets)'),
        tax_sheet_fallback: z.boolean().optional().describe('When the PIN finds nothing, search its tax sheet instead (default false)'),
      },
      annotations: READ_ONLY,
    },
    async ({ pin, include_outcomes, tax_sheet_fallback }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        let matchedBy: 'pin' | 'tax_sheet' = 'pin'
        let result = await searchDockets({ pin }, dl.signal)
        if (result.rows.length === 0 && tax_sheet_fallback && /^\d{13}$/.test(pin.trim())) {
          result = await searchDockets({ taxSheet: pin.trim().slice(0, 6) }, dl.signal)
          matchedBy = 'tax_sheet'
        }
        const dockets = groupDockets(result.rows)
        if (include_outcomes !== false) {
          await addOutcomes(dockets.slice(0, 10), dl)
          for (const d of dockets.slice(10)) d.outcomeError = 'Not fetched: results cover the first 10 dockets'
        }
        return json(dockets.map((d) => toZoningCase(d, matchedBy === 'tax_sheet' ? 'tax_sheet' : undefined)))
      } catch (error) {
        return fail('Error fetching zoning history', error)
      } finally {
        dl.done()
      }
    },
  )

  // -- search_zoning_dockets -------------------------------------------------
  server.registerTool(
    'search_zoning_dockets',
    {
      title: 'Search rezoning dockets',
      description:
        'Search Greenville County rezoning dockets (CZ- numbers) by owner, street, docket number, PIN, tax sheet or year, back to the 1970s. Owner and street match any part of the text, and a blank year searches all years. Rows are grouped by docket. Set include_outcomes to read each docket\'s Planning Commission, committee and Council result (slower: one page per docket). The owner field is the property owner at filing and is sometimes blank, so also search by street. For open cases and upcoming Council readings use get_active_dockets; for Board of Zoning Appeals variances and special exceptions (CB- numbers) use search_bza_cases; for subdivision plats and variances inside an approved development (PP- and VA- numbers) use search_planning_commission. ' +
        SCOPE_NOTE,
      inputSchema: {
        owner: z.string().optional().describe('Owner name, any part (at least 3 characters), e.g. "development"'),
        street: z.string().optional().describe('Street or frontage, any part (at least 3 characters), e.g. "Hwy 14"'),
        docket: z.string().optional().describe('Docket number, exact, e.g. CZ-2026-060'),
        pin: z.string().optional().describe('PIN'),
        tax_sheet: z.string().optional().describe('Parcel ID / tax sheet (first 6 digits of a PIN); filled mainly on older records'),
        year: z.string().optional().describe('Filing year, e.g. 2026. Leave blank for all years.'),
        include_outcomes: z.boolean().optional().describe('Fetch each docket\'s outcome (default false; up to 25 dockets)'),
        max_results: z.number().int().min(1).max(100).optional().describe('Most dockets to return (default 50)'),
      },
      annotations: READ_ONLY,
    },
    async ({ owner, street, docket, pin, tax_sheet, year, include_outcomes, max_results }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        if (![owner, street, docket, pin, tax_sheet, year].some((v) => v?.trim())) {
          return fail('search_zoning_dockets', new Error('Give at least one of owner, street, docket, pin, tax_sheet or year'))
        }
        for (const [name, v] of [['owner', owner], ['street', street]] as const) {
          if (v !== undefined && v.trim().length > 0 && v.trim().length < 3) {
            return fail('search_zoning_dockets', new Error(`${name} must be at least 3 characters`))
          }
        }
        let result
        if (docket?.trim()) {
          // The docket field is exact and padding varies, so try the variants, then apply the
          // other filters to what comes back.
          const found = (await findDocket(docket, dl.signal)).result
          const has = (value: string, want?: string) => !want?.trim() || value.toLowerCase().includes(want.trim().toLowerCase())
          const rows = found.rows.filter(
            (r) => has(r.owner, owner) && has(r.street, street) && has(r.pinText, pin) && has(r.taxSheet, tax_sheet) && has(r.year, year),
          )
          result = { totalRecords: rows.length, rows }
        } else {
          result = await searchDockets({ owner, street, pin, taxSheet: tax_sheet, year }, dl.signal)
        }
        const all = groupDockets(result.rows)
        const limit = max_results ?? 50
        const dockets = all.slice(0, limit)
        let incomplete: string[] = []
        if (include_outcomes) incomplete = await addOutcomes(dockets.slice(0, 25), dl)
        return json({
          totalRecords: result.totalRecords,
          docketCount: all.length,
          truncated: all.length > dockets.length,
          ...(include_outcomes && dockets.length > 25 && { outcomesFor: 'first 25 dockets' }),
          dockets,
          ...(incomplete.length > 0 && { incomplete }),
        })
      } catch (error) {
        return fail('Error searching zoning dockets', error)
      } finally {
        dl.done()
      }
    },
  )

  // -- get_zoning_docket -----------------------------------------------------
  server.registerTool(
    'get_zoning_docket',
    {
      title: 'Rezoning docket details',
      description:
        'Full record for one rezoning docket: parcels, owner, current and requested zoning, area plan, staff report and map links, and the Planning Commission, committee and Council results. A Planning Commission or committee result is a recommendation; only a Council action is final. When the docket is still open, this also returns its row from the active dockets list, which is updated sooner than the docket page.',
      inputSchema: {
        docket: z.string().optional().describe('Docket number, e.g. CZ-2026-060'),
        rec_id: z.string().optional().describe('RecID from search_zoning_dockets'),
      },
      annotations: READ_ONLY,
    },
    async ({ docket, rec_id }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        let recId = rec_id?.trim()
        let parcels: DocketSummary['parcels'] | undefined
        let matchedDocket: string | undefined
        if (!recId) {
          if (!docket?.trim()) return fail('get_zoning_docket', new Error('Give docket or rec_id'))
          const found = await findDocket(docket, dl.signal)
          const grouped = groupDockets(found.result.rows)
          if (grouped.length === 0) {
            return json({ docket, found: false, note: 'No docket with this number (tried with and without zero padding).' })
          }
          recId = grouped[0].recId
          parcels = grouped[0].parcels
          matchedDocket = found.docketNumber
        }
        const detail = await getDocketDetail(recId, dl.signal)
        let active: unknown
        let activeError: string | undefined
        if (!detail.outcome.final) {
          try {
            const list = await getActiveDockets(dl.signal)
            active = list.dockets.find((d) => sameDocket(d.docket, detail.docketNumber))
            if (active) active = { asOf: list.asOf, ...(active as object) }
          } catch (error) {
            activeError = error instanceof Error ? error.message : String(error)
          }
        }
        return json({
          ...detail,
          ...(matchedDocket && matchedDocket.toUpperCase() !== docket?.trim().toUpperCase() && { matchedDocketNumber: matchedDocket }),
          ...(parcels && { readFrom: `RecID ${recId} (first of ${parcels.length} parcel rows)`, parcels }),
          ...(active ? { activeDocket: active } : {}),
          ...(activeError && { activeDocketError: activeError }),
        })
      } catch (error) {
        return fail('Error fetching zoning docket', error)
      } finally {
        dl.done()
      }
    },
  )

  // -- get_active_dockets ----------------------------------------------------
  server.registerTool(
    'get_active_dockets',
    {
      title: 'Open rezoning cases',
      description:
        'Every open Greenville County rezoning docket from the county\'s Active Zoning Dockets list: subject, request, public hearing and reading dates, and the staff, Planning Commission, committee and Council results so far. This is the quickest way to see where an open case stands and when Council votes next. Needs poppler (pdftotext). ' +
        SCOPE_NOTE,
      inputSchema: {
        query: z.string().optional().describe('Filter: any part of the docket number, subject (address) or request, e.g. "Hwy 14"'),
      },
      annotations: READ_ONLY,
    },
    async ({ query }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        const result = await getActiveDockets(dl.signal)
        const dockets = filterActiveDockets(result.dockets, query)
        return json({
          asOf: result.asOf,
          sourceUrl: ACTIVE_DOCKETS_URL,
          count: dockets.length,
          totalOpen: result.dockets.length,
          ...(result.warnings && { warnings: result.warnings }),
          dockets,
          note: 'The county says all dates are subject to change.',
        })
      } catch (error) {
        return fail('Error fetching active dockets', error)
      } finally {
        dl.done()
      }
    },
  )

  // -- search_bza_cases ------------------------------------------------------
  server.registerTool(
    'search_bza_cases',
    {
      title: 'Board of Zoning Appeals cases',
      description:
        'Greenville County Board of Zoning Appeals cases (CB- numbers): variances and special exceptions, with applicant, location, request, reason, hearing date and decision. Reads one month, or every month of a year when month is left out (up to 12 pages; months still to come are skipped). query matches any part of any field. ' +
        SCOPE_NOTE,
      inputSchema: {
        year: z.number().int().min(2000).max(2100).optional().describe('Year (default this year)'),
        month: z.number().int().min(1).max(12).optional().describe('Month 1 to 12 (default: the whole year)'),
        query: z.string().optional().describe('Text to match, e.g. an applicant, road or PIN'),
      },
      annotations: READ_ONLY,
    },
    async ({ year, month, query }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        const now = new Date()
        const y = year ?? now.getFullYear()
        const lastMonth = y === now.getFullYear() ? now.getMonth() + 1 : 12
        if (y > now.getFullYear()) return json({ year: y, months: [], cases: [], note: 'That year has no hearings yet.' })
        const months = month ? [month] : Array.from({ length: lastMonth }, (_, i) => i + 1)
        const settled = await settleWithin(
          months.map((m) => (s: AbortSignal) => getBzaMonth(y, m, s)),
          dl.remaining(),
          dl.signal,
        )
        const monthStatus = months.map((m, i) => {
          const r = settled[i]
          return r.value ? { month: m, cases: r.value.length } : { month: m, error: r.error, ...(r.incomplete && { incomplete: true }) }
        })
        const unread = settled.filter((r) => r.value === undefined)
        if (unread.length === months.length) throw new Error(unread[0].error ?? 'No month could be read')
        const cases = settled.flatMap((r) => r.value ?? []).filter((c) => matchesQuery(c, query))
        return json({
          year: y,
          ...(query && { query }),
          ...(unread.length > 0 && { warning: `${unread.length} of ${months.length} months could not be read, so this result is partial.` }),
          months: monthStatus,
          count: cases.length,
          truncated: cases.length > 100,
          cases: cases.slice(0, 100),
        })
      } catch (error) {
        return fail('Error searching BZA cases', error)
      } finally {
        dl.done()
      }
    },
  )

  // -- search_planning_commission --------------------------------------------
  server.registerTool(
    'search_planning_commission',
    {
      title: 'Planning Commission agendas and minutes',
      description:
        'Search Greenville County Planning Commission agendas and minutes for a year. This is where work inside an approved development is decided: preliminary subdivision plats (PP-) and subdivision variances (VA-), plus the Commission\'s rezoning recommendations. With a query, each matching minutes item comes back with its heading, every motion and vote, and its opening paragraph; agendas return matching lines. Without a query, lists the files with links. Reads up to about two dozen PDFs, so a year-wide search can take 20 to 40 seconds the first time (later searches use a cache). Needs poppler (pdftotext). ' +
        SCOPE_NOTE,
      inputSchema: {
        year: z.number().int().min(2016).max(2100).optional().describe('Year (default this year; files start in 2016)'),
        kind: z.enum(['agenda', 'minutes', 'both']).optional().describe('Which files (default minutes)'),
        query: z.string().optional().describe('Text to find, e.g. a development name, road, docket number or applicant'),
      },
      annotations: READ_ONLY,
    },
    async ({ year, kind, query }, extra) => {
      const dl = startDeadline(DEADLINE_MS, extra.signal)
      try {
        const y = year ?? new Date().getFullYear()
        const kinds: Array<'agenda' | 'minutes'> = kind === 'both' ? ['agenda', 'minutes'] : [kind ?? 'minutes']
        const listings = await Promise.all(kinds.map((k) => listYearFiles(k, y, dl.signal)))
        const files: PlanningFile[] = listings.flatMap((l) => l.files)
        const missing = kinds.filter((_, i) => !listings[i].folder)
        const missingNote = missing.length > 0 ? { missingFolders: missing.map((k) => `No ${k} folder for ${y} on the county site yet`) } : {}
        if (!query?.trim()) return json({ year: y, count: files.length, ...missingNote, files })

        const settled = await settleWithin(
          files.map((f) => (s: AbortSignal) => getPdfText(f.url, s)),
          dl.remaining(),
          dl.signal,
        )
        const MAX_TOTAL = 20_000
        let used = 0
        let truncated = false
        const results: Array<{ name: string; kind: string; url: string; textChars: number; items: PlanningItem[]; lines: string[] }> = []
        const incomplete: string[] = []
        const failed: Array<{ name: string; error: string }> = []
        const noText: string[] = []
        settled.forEach((r, i) => {
          const f = files[i]
          if (r.value === undefined) {
            if (r.incomplete) incomplete.push(f.name)
            else failed.push({ name: f.name, error: r.error ?? 'unknown error' })
            return
          }
          if (r.value.trim().length < 200) noText.push(f.name)
          const found = searchText(r.value, query)
          if (!found.items.length && !found.lines.length) return
          const entry = { name: f.name, kind: f.kind, url: f.url, textChars: r.value.length, items: [] as PlanningItem[], lines: [] as string[] }
          for (const it of found.items) {
            if (used + it.excerpt.length > MAX_TOTAL) { truncated = true; break }
            used += it.excerpt.length
            entry.items.push(it)
          }
          for (const l of found.lines) {
            if (used + l.length > MAX_TOTAL) { truncated = true; break }
            used += l.length
            entry.lines.push(l)
          }
          results.push(entry)
        })
        const unreadCount = incomplete.length + failed.length
        if (files.length > 0 && unreadCount === files.length) {
          throw new Error(failed[0]?.error ?? 'No file could be read before the deadline')
        }
        return json({
          year: y,
          query,
          ...missingNote,
          ...(unreadCount > 0 && { warning: `${unreadCount} of ${files.length} files could not be read, so this result is partial.` }),
          filesSearched: files.length - unreadCount,
          filesTotal: files.length,
          matches: results,
          ...(truncated ? { truncated: true } : {}),
          ...(incomplete.length > 0 && { incomplete }),
          ...(failed.length > 0 && { failed }),
          ...(noText.length > 0 && { noTextLayer: noText }),
        })
      } catch (error) {
        return fail('Error searching Planning Commission files', error)
      } finally {
        dl.done()
      }
    },
  )
}
