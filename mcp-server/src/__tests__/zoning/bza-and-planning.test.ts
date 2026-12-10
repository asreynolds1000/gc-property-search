import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { matchesQuery, parseBzaPage } from '../../lib/zoning/bza.js'
import { itemExcerpt, parseFolderListing, searchText, splitItems } from '../../lib/zoning/planning-commission.js'
import { CountyParseError } from '../../lib/county-fetch.js'

const fixture = (name: string) => readFileSync(join(__dirname, '..', 'fixtures', 'zoning', name), 'utf8')

describe('parseBzaPage', () => {
  it('reads cases with their decisions', () => {
    const cases = parseBzaPage(fixture('bza-2026-12.html'), 2026, 12)
    expect(cases.map((c) => c.docketNumber)).toEqual(['CB-2026-093', 'CB-2026-095'])
    expect(cases[0].decision).toBe('Administratively Withdrawn')
    const c = cases[1]
    expect(c).toMatchObject({
      applicant: 'Example Applicant of Shady Grove Energy Storage LLC',
      location: 'Piedmont HWY, Piedmont, SC 29673',
      pins: ['0608040100308'],
      request: 'Use by Special Exception',
      reason: 'To add a substation to the property.',
      hearingDate: '12/9/2026',
      decision: 'Applicant Withdrawn',
      month: 12,
      year: 2026,
    })
  })

  it('returns no cases only on the county no-records page', () => {
    expect(parseBzaPage(fixture('bza-empty-2027-06.html'), 2027, 6)).toEqual([])
  })

  it('throws when the page shows a different month', () => {
    expect(() => parseBzaPage(fixture('bza-2026-12.html'), 2026, 11)).toThrow(/December 2026/)
  })

  it('throws on a page with no month label', () => {
    expect(() => parseBzaPage(fixture('docket-grid.html'), 2026, 12)).toThrow(CountyParseError)
  })

  it('matches a query against any field', () => {
    const [, c] = parseBzaPage(fixture('bza-2026-12.html'), 2026, 12)
    expect(matchesQuery(c, 'substation')).toBe(true)
    expect(matchesQuery(c, '0608040100308')).toBe(true)
    expect(matchesQuery(c, 'nothing like this')).toBe(false)
  })
})

describe('parseFolderListing', () => {
  it('lists files with absolute links', () => {
    const { files, folders } = parseFolderListing(fixture('pc-folder-2026-agendas.html'))
    expect(folders).toEqual([])
    expect(files).toHaveLength(11)
    expect(files[0]).toEqual({
      name: '01. January 28 2026 Agenda.pdf',
      url: 'https://www.greenvillecounty.org/apps/DirectoryListingGC/Details.aspx?d=PlanningAgendas&f=D%3a%5cWebsites%5cGreenville_County%5cSharedFolders%5cPlanningAgendas%5cAgenda%5c2026+Agendas%5c01.+January+28+2026+Agenda.pdf',
      size: '142.3KB',
      lastUpdated: '01/21/2026',
    })
  })

  it('lists year folders, which link back to the folder page', () => {
    const { folders, files } = parseFolderListing(fixture('pc-folder-minutes-root.html'))
    expect(files).toEqual([])
    expect(folders).toContain('2026 Minutes')
    expect(folders[0]).toBe('2014 Minutes')
  })

  it('reads links with double-quoted attributes in any order', () => {
    const html = fixture('pc-folder-2026-agendas.html').replace(
      /<a class='dirLink' target='_blank' href='([^']+)'>/,
      '<a href="$1" target="_blank" class="dirLink">',
    )
    expect(parseFolderListing(html).files).toHaveLength(11)
  })

  it('throws on a row that is neither a folder nor a file, instead of reporting an empty folder', () => {
    const html = fixture('pc-folder-2026-agendas.html').replace(/<tbody>[\s\S]*<\/tbody>/, '<tbody><tr><td>An error occurred while listing files.</td></tr></tbody>')
    expect(() => parseFolderListing(html)).toThrow(/does not recognize/)
  })

  it('throws on a page without the file table', () => {
    expect(() => parseFolderListing('<html><body>Error</body></html>')).toThrow(CountyParseError)
  })
})

describe('minutes items', () => {
  const text = fixture('pc-minutes-excerpt.txt')

  it('splits on docket headings and stops at the next numbered section', () => {
    const { items } = splitItems(text)
    expect(items.map((i) => i.docket)).toEqual(['VA-2026-112', 'VA-2026-126'])
    expect(items[1].lines.join('\n')).not.toContain('Planning Report')
  })

  it('puts the motion in the excerpt even when it is far below the heading', () => {
    const [item] = splitItems(text).items
    const excerpt = itemExcerpt(item)
    expect(excerpt.startsWith('VA-2026-112 – Lyle Dr. LDR Table 8.1 Setback Variance')).toBe(true)
    expect(excerpt).toContain('Motion: by Mr. Parham, seconded by Ms. Manning, to hold VA-2026-112')
    expect(excerpt.length).toBeLessThanOrEqual(2000)
  })

  it('does not start an item where a docket number begins a sentence', () => {
    const t = ['VA-2026-200 – Example Rd. Setback Variance', 'Mr. A moved to approve', '        VA-2026-200 on the basis that the site demands it.', '', '        Motion: by Mr. A, to approve VA-2026-200.'].join('\n')
    const { items } = splitItems(t)
    expect(items).toHaveLength(1)
    expect(itemExcerpt(items[0])).toContain('Motion: by Mr. A, to approve VA-2026-200.')
  })

  it('keeps the first line of a new page', () => {
    const t = ['PP-2026-300 – Example Subdivision', 'Opening.', '', '                                    12', '\f       Motion: by Ms. B, to approve PP-2026-300.'].join('\n')
    expect(itemExcerpt(splitItems(t).items[0])).toContain('Motion: by Ms. B, to approve PP-2026-300.')
  })

  it('searches items, and lines outside items for agendas', () => {
    expect(searchText(text, 'groce meadow').items.map((i) => i.docket)).toEqual(['VA-2026-126'])
    const agenda = ['         8. PP-2026-150 Example Phase 6', '                 a. VA-2026-140 Example Phase 6 Road Width'].join('\n')
    const found = searchText(agenda, 'phase 6')
    expect(found.items).toEqual([])
    expect(found.lines[0]).toContain('8. PP-2026-150 Example Phase 6')
  })
})
