import { COUNTY_ORIGIN, CountyParseError, fetchCountyPdf } from '../county-fetch.js'
import { pdfToText } from '../pdf-text.js'
import type { ActiveDocket, ActiveDocketsResult } from '../../types/zoning.js'

export const ACTIVE_DOCKETS_URL = `${COUNTY_ORIGIN}/SharedFolders/Zoning/activedockets.pdf`

const COLUMNS = [
  'docket',
  'subject',
  'request',
  'publicHearing',
  'firstReading',
  'staffRecommendation',
  'planningCommission',
  'pdCommittee',
  'secondReading',
  'thirdReading',
] as const
type Column = (typeof COLUMNS)[number]

const DOCKET_RE = /^[A-Z]{2,3}-\d{4}-\d+$/

interface Paragraph {
  page: number
  text: string
  left: number
  right: number
  top: number
  bottom: number
  xc: number
  yc: number
}

/**
 * Parse `pdftotext -tsv` output of the Active County Zoning Dockets PDF.
 *
 * pdftotext groups each table cell into one paragraph. A paragraph is identified by
 * (page, block, par): the title and the "Docket" header are both par 0, in blocks 0 and 1.
 * Header paragraphs give the column centers; each data paragraph goes to the nearest column and
 * to the nearest docket line, since multi-line cells are centered on their docket's line.
 */
export function parseActiveDocketsTsv(tsv: string): ActiveDocketsResult {
  const paragraphs = mergeSplitDockets(groupParagraphs(tsv))
  const warnings: string[] = []
  const allText = paragraphs.map((p) => p.text).join(' ')
  const asOf = allText.match(/as of (\d{1,2}\/\d{1,2}\/\d{4})/i)?.[1] ?? ''

  const pages = [...new Set(paragraphs.map((p) => p.page))].sort((a, b) => a - b)
  const dockets: ActiveDocket[] = []
  let columns: number[] | null = null
  let headerSeen = false

  for (const page of pages) {
    const onPage = paragraphs.filter((p) => p.page === page)
    const anchors = onPage.filter(isAnchor).sort((a, b) => a.yc - b.yc)
    if (anchors.length === 0) continue

    const firstAnchorTop = anchors[0].top
    const header = onPage
      .filter((p) => p.bottom <= firstAnchorTop && !/as of \d/i.test(p.text))
      .sort((a, b) => a.xc - b.xc)
    let dataTop = firstAnchorTop - 12
    if (header.length === COLUMNS.length && /docket/i.test(header[0].text) && /3rd/i.test(header[header.length - 1].text)) {
      columns = header.map((p) => p.xc)
      dataTop = Math.max(...header.map((p) => p.bottom))
      headerSeen = true
    } else if (!columns) {
      throw new CountyParseError(
        `Active dockets PDF: could not find the 10-column header on page ${page} (found ${header.length} header cells)`,
      )
    }
    const centers = columns
    const gaps = centers.slice(1).map((c, i) => c - centers[i]).sort((a, b) => a - b)
    const columnWidth = gaps[Math.floor(gaps.length / 2)]

    const rows = new Map<string, { cells: Record<Column, string[]>; notes: string[] }>()
    for (const a of anchors) {
      const cells = Object.fromEntries(COLUMNS.map((c) => [c, [] as string[]])) as Record<Column, string[]>
      cells.docket.push(a.text.replace(/\s+/g, ''))
      rows.set(a.text + '@' + a.yc, { cells, notes: [] })
    }
    const anchorKeys = anchors.map((a) => a.text + '@' + a.yc)

    const data = onPage
      .filter((p) => !isAnchor(p))
      .filter((p) => p.top >= dataTop - 1)
      .filter((p) => !/^All Dates are Subject to Change/i.test(p.text))
      .sort((a, b) => a.top - b.top || a.left - b.left)

    const anchorGaps = anchors.slice(1).map((a, i) => a.yc - anchors[i].yc).sort((a, b) => a - b)
    const typicalGap = anchorGaps.length ? anchorGaps[Math.floor(anchorGaps.length / 2)] : 40
    const maxDistance = Math.max(20, 0.9 * typicalGap)
    const docketRight = Math.max(...anchors.map((a) => a.right))

    for (const p of data) {
      // Text overlapping the docket numbers' own span that is not a docket number means a row we
      // cannot name. (Subjects start just right of that span, so a short subject is not caught.)
      if (p.left < docketRight - 1) {
        warnings.push(`Page ${page}: text in the docket column that is not a docket number: "${p.text}"`)
        continue
      }
      // Nearest docket line, within a row's reach
      let rowIndex = 0
      for (let i = 1; i < anchors.length; i++) {
        if (Math.abs(anchors[i].yc - p.yc) < Math.abs(anchors[rowIndex].yc - p.yc)) rowIndex = i
      }
      if (Math.abs(anchors[rowIndex].yc - p.yc) > maxDistance) {
        warnings.push(`Page ${page}: could not tie "${p.text}" to a docket`)
        continue
      }
      const row = rows.get(anchorKeys[rowIndex])!
      if (p.right - p.left > 1.5 * columnWidth) {
        row.notes.push(p.text)
        continue
      }
      // Nearest column, never the docket column (it holds only the docket number)
      let col = 1
      for (let c = 2; c < centers.length; c++) {
        if (Math.abs(centers[c] - p.xc) < Math.abs(centers[col] - p.xc)) col = c
      }
      row.cells[COLUMNS[col]].push(p.text)
    }

    for (const key of anchorKeys) {
      const { cells, notes } = rows.get(key)!
      const docket = Object.fromEntries(COLUMNS.map((c) => [c, cells[c].join(' ').trim()])) as unknown as ActiveDocket
      if (notes.length) docket.note = notes.join(' ')
      const warnings: string[] = []
      if (!docket.subject) warnings.push('subject is empty')
      if (!docket.request) warnings.push('request is empty')
      if (warnings.length) docket.warnings = warnings
      dockets.push(docket)
    }
  }

  if (!headerSeen) {
    throw new CountyParseError('Active dockets PDF: no docket table found')
  }
  return { asOf, dockets, ...(warnings.length > 0 && { warnings }) }
}

function isAnchor(p: Paragraph): boolean {
  return DOCKET_RE.test(p.text.replace(/\s+/g, ''))
}

/** pdftotext can split a docket number into two paragraphs on one line; join them back. */
function mergeSplitDockets(paragraphs: Paragraph[]): Paragraph[] {
  const out = [...paragraphs].sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left)
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i]
    for (let j = i + 1; j < out.length; j++) {
      const b = out[j]
      if (b.page !== a.page || b.top > a.bottom) break
      const sameLine = Math.abs(a.yc - b.yc) < 2
      const touching = b.left - a.right >= -1 && b.left - a.right < 6
      if (sameLine && touching && !isAnchor(a) && DOCKET_RE.test((a.text + b.text).replace(/\s+/g, ''))) {
        const merged: Paragraph = {
          page: a.page,
          text: (a.text + b.text).replace(/\s+/g, ''),
          left: a.left,
          right: b.right,
          top: Math.min(a.top, b.top),
          bottom: Math.max(a.bottom, b.bottom),
          xc: (a.left + b.right) / 2,
          yc: (Math.min(a.top, b.top) + Math.max(a.bottom, b.bottom)) / 2,
        }
        out.splice(j, 1)
        out[i] = merged
        break
      }
    }
  }
  return out
}

function groupParagraphs(tsv: string): Paragraph[] {
  const groups = new Map<string, { page: number; words: Array<{ text: string; left: number; top: number; width: number; height: number; line: number }> }>()
  const lines = tsv.split('\n')
  for (const line of lines.slice(1)) {
    const f = line.split('\t')
    if (f.length < 12 || f[0] !== '5') continue
    const text = f.slice(11).join('\t').trim()
    if (!text || text.startsWith('###')) continue
    const page = Number(f[1])
    const key = `${page}:${f[3]}:${f[2]}`
    const word = { text, left: Number(f[6]), top: Number(f[7]), width: Number(f[8]), height: Number(f[9]), line: Number(f[4]) }
    const g = groups.get(key)
    if (g) g.words.push(word)
    else groups.set(key, { page, words: [word] })
  }

  return [...groups.values()].map(({ page, words }) => {
    const left = Math.min(...words.map((w) => w.left))
    const right = Math.max(...words.map((w) => w.left + w.width))
    const top = Math.min(...words.map((w) => w.top))
    const bottom = Math.max(...words.map((w) => w.top + w.height))
    const ordered = [...words].sort((a, b) => a.line - b.line || a.left - b.left)
    return {
      page,
      text: ordered.map((w) => w.text).join(' '),
      left,
      right,
      top,
      bottom,
      xc: (left + right) / 2,
      yc: (top + bottom) / 2,
    }
  })
}

export async function getActiveDockets(signal?: AbortSignal): Promise<ActiveDocketsResult> {
  const pdf = await fetchCountyPdf(ACTIVE_DOCKETS_URL, { signal })
  const tsv = await pdfToText(pdf, 'tsv', signal)
  return parseActiveDocketsTsv(tsv)
}

export function filterActiveDockets(dockets: ActiveDocket[], query?: string): ActiveDocket[] {
  if (!query) return dockets
  const q = query.toLowerCase()
  return dockets.filter((d) => [d.docket, d.subject, d.request].some((v) => v.toLowerCase().includes(q)))
}
