import { COUNTY_ORIGIN, CountyParseError, fetchCountyHtml, fetchCountyPdf } from '../county-fetch.js'
import { pdfToText } from '../pdf-text.js'
import { TtlCache, cleanText, decodeEntities } from '../settle.js'
import type { PlanningFile, PlanningItem } from '../../types/zoning.js'

export const PLANNING_DIR_URL = `${COUNTY_ORIGIN}/apps/DirectoryListingGC/Default.aspx`

export interface FolderListing {
  folders: string[]
  files: Array<Omit<PlanningFile, 'kind'>>
}

export function folderUrl(path: string): string {
  return `${PLANNING_DIR_URL}?d=PlanningAgendas&f=${encodeURIComponent(path)}`
}

/**
 * Parse a Planning Commission directory page into sub-folders and files. Every row must be a
 * folder link (back to Default.aspx) or a file link (to Details.aspx); any other row throws, so an
 * error row is never read as an empty folder.
 */
export function parseFolderListing(html: string): FolderListing {
  if (!/class=["']TableHeader/i.test(html)) {
    throw new CountyParseError('Planning Commission folder page has no file table')
  }
  const tbodyStart = html.search(/<tbody>/i)
  if (tbodyStart < 0) throw new CountyParseError('Planning Commission folder page has no table body')
  const tbodyEnd = html.indexOf('</tbody>', tbodyStart)
  const body = html.slice(tbodyStart, tbodyEnd < 0 ? undefined : tbodyEnd)
  const folders: string[] = []
  const files: FolderListing['files'] = []
  for (const tr of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = tr[1]
    const cells = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1])
    if (cells.length === 0) continue
    const link = [...rowHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].find((m) => /class=["']dirLink["']/i.test(m[1]))
    const href = link?.[1].match(/href=(["'])(.*?)\1/i)?.[2]
    if (!link || !href) {
      throw new CountyParseError(`Planning Commission folder page has a row it does not recognize: "${cleanText(rowHtml).slice(0, 120)}"`)
    }
    const name = cleanText(link[2])
    if (/^Default\.aspx/i.test(href)) {
      folders.push(name)
    } else if (/^Details\.aspx/i.test(href)) {
      files.push({
        name,
        url: new URL(decodeEntities(href), PLANNING_DIR_URL).toString(),
        size: cleanText(cells[1] ?? ''),
        lastUpdated: cleanText(cells[3] ?? ''),
      })
    } else {
      throw new CountyParseError(`Planning Commission folder page links somewhere unexpected: ${href}`)
    }
  }
  return { folders, files }
}

export async function listFolder(path: string, signal?: AbortSignal): Promise<FolderListing> {
  return parseFolderListing(await fetchCountyHtml(folderUrl(path), { signal }))
}

/**
 * Folder names vary ("2026 Agendas", "2018 agendas"), so find the year's folder by listing its
 * parent. `folder` is undefined when the county has no folder for that year.
 */
export async function listYearFiles(
  kind: 'agenda' | 'minutes',
  year: number,
  signal?: AbortSignal,
): Promise<{ folder?: string; files: PlanningFile[] }> {
  const parent = kind === 'agenda' ? '//Agenda' : '//Minutes'
  const listing = await listFolder(parent, signal)
  const folder = listing.folders.find((f) => f.trim().startsWith(String(year)))
  if (!folder) return { files: [] }
  const inner = await listFolder(`${parent}//${folder}`, signal)
  return { folder, files: inner.files.map((f) => ({ ...f, kind })) }
}

// PDF text cache: county minutes do not change once posted.
const textCache = new TtlCache<string>(60 * 60 * 1000, 100)

export async function getPdfText(url: string, signal?: AbortSignal): Promise<string> {
  const hit = textCache.get(url)
  if (hit !== undefined) return hit
  const pdf = await fetchCountyPdf(url, { signal })
  const text = await pdfToText(pdf, 'layout', signal)
  textCache.set(url, text)
  return text
}

const DOCKET_HEADING = /^\s{0,12}([A-Z]{2,3}-\d{4}-\d+)(?:\s*$|\s*[–—-]\s+\S|\s+[A-Z0-9(])/
const SECTION = /^\s{0,14}\d{1,2}\.\s{2,}[A-Z]/
const PAGE_NUMBER = /^\s{15,}\d{1,3}\s*$/

export interface MinutesItem {
  docket: string
  heading: string
  lines: string[]
}

/**
 * Split minutes into items. An item starts at a line that begins with a docket number followed by
 * nothing, a dash, or a capitalized word ("VA-2026-112 – Lyle Dr. LDR Table 8.1 Setback Variance"), and runs to the
 * next item or numbered section. A docket number that starts a sentence mid-paragraph is followed
 * by a lowercase word, so it does not start an item.
 */
export function splitItems(text: string): { items: MinutesItem[]; outside: string[] } {
  // pdftotext marks each new page with a form feed at the start of its first line; keep the line.
  const lines = text.replace(/\f/g, '').split('\n').filter((l) => !PAGE_NUMBER.test(l))
  const items: MinutesItem[] = []
  const outside: string[] = []
  let current: MinutesItem | null = null
  for (const line of lines) {
    const heading = line.match(DOCKET_HEADING)
    if (heading) {
      current = { docket: heading[1], heading: line.trim(), lines: [] }
      items.push(current)
      continue
    }
    if (SECTION.test(line)) {
      current = null
      outside.push(line)
      continue
    }
    if (current) current.lines.push(line)
    else outside.push(line)
  }
  return { items, outside }
}

/** The heading, every Motion paragraph, any hold or withdrawal, then the opening of the item. */
export function itemExcerpt(item: MinutesItem, maxChars = 2000): string {
  const paragraphs: string[] = []
  let buf: string[] = []
  for (const line of item.lines) {
    if (line.trim() === '') {
      if (buf.length) paragraphs.push(buf.join(' '))
      buf = []
    } else buf.push(line.trim())
  }
  if (buf.length) paragraphs.push(buf.join(' '))

  const decisive = paragraphs.filter((p) => /^Motion:/i.test(p) || /\b(was held|held until|withdrawn|tabled)\b/i.test(p))
  const opening = paragraphs.find((p) => !decisive.includes(p)) ?? ''
  const parts = [item.heading, ...decisive]
  let out = parts.join('\n\n')
  if (out.length < maxChars && opening) {
    out += `\n\n${opening.slice(0, Math.max(0, maxChars - out.length - 2))}`
  }
  return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out
}

/** Matching items, or for text with no items (agendas), matching lines with one line of context. */
export function searchText(text: string, query: string, maxResults = 10): { items: PlanningItem[]; lines: string[] } {
  const q = query.toLowerCase()
  const { items, outside } = splitItems(text)
  const matched = items
    .filter((it) => it.heading.toLowerCase().includes(q) || it.lines.some((l) => l.toLowerCase().includes(q)))
    .slice(0, maxResults)
    .map((it) => ({ docket: it.docket, heading: it.heading, excerpt: itemExcerpt(it) }))

  const lines: string[] = []
  for (let i = 0; i < outside.length && lines.length < maxResults; i++) {
    if (outside[i].toLowerCase().includes(q)) {
      lines.push(outside.slice(Math.max(0, i - 1), i + 2).map((l) => l.trim()).filter(Boolean).join(' / '))
    }
  }
  return { items: matched, lines }
}
