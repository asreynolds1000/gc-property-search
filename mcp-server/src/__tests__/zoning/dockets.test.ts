import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  buildDocketSearchUrl,
  docketVariants,
  groupDockets,
  outcomeFrom,
  parseDocketDetail,
  parseDocketGrid,
  sameDocket,
  toZoningCase,
} from '../../lib/zoning/dockets.js'
import { CountyParseError } from '../../lib/county-fetch.js'

const fixture = (name: string) => readFileSync(join(__dirname, '..', 'fixtures', 'zoning', name), 'utf8')

describe('buildDocketSearchUrl', () => {
  it('sends every parameter exactly once, in the county form order', () => {
    const url = new URL(buildDocketSearchUrl({ owner: 'Main Street Holdings', year: '2025' }))
    expect([...url.searchParams.keys()]).toEqual(['yr', 'own', 'doc', 'pID', 'st', 'pin', 'actID'])
    expect(url.searchParams.get('own')).toBe('Main Street Holdings')
    expect(url.searchParams.get('yr')).toBe('2025')
    expect(url.searchParams.get('st')).toBe('')
  })
})

describe('parseDocketGrid', () => {
  it('reads every row of a real results page', () => {
    const { totalRecords, rows } = parseDocketGrid(fixture('docket-grid.html'))
    expect(totalRecords).toBe(22)
    expect(rows).toHaveLength(22)
    const judson = rows.find((r) => r.docketNumber === 'CZ-2025-008')!
    expect(judson.recId).toBe('8182')
    expect(judson.owner).toBe('Judson Mill Ventures, LLC')
    expect(judson.taxSheet).toBe('011400')
    expect(judson.pins).toHaveLength(7)
  })

  it('extracts PINs from free text, including letter prefixes and portions', () => {
    const { rows } = parseDocketGrid(fixture('docket-grid.html'))
    expect(rows.find((r) => r.docketNumber === 'CZ-2025-022')!.pins).toEqual(['T008000402100'])
    const portion = rows.find((r) => r.docketNumber === 'CZ-2025-010')!
    expect(portion.pinText).toBe('Portion of 0117000401800')
    expect(portion.pins).toEqual(['0117000401800'])
  })

  it('returns no rows only on the county no-results page', () => {
    expect(parseDocketGrid(fixture('docket-grid-empty.html'))).toEqual({ totalRecords: 0, rows: [] })
  })

  it('throws on a page that is neither results nor no-results', () => {
    expect(() => parseDocketGrid(fixture('bza-2026-12.html'))).toThrow(CountyParseError)
    expect(() => parseDocketGrid('<html><body>Service unavailable</body></html>')).toThrow(CountyParseError)
  })

  it('throws when fewer rows are read than the page reports', () => {
    const html = fixture('docket-grid.html').replace(/<tr>\s*<td>\s*<a href='Details\.aspx\?RecID=8192'[\s\S]*?<\/tr>/, '')
    expect(() => parseDocketGrid(html)).toThrow(/22 records but 21 rows/)
  })
})

describe('groupDockets', () => {
  it('groups by docket, newest docket number first', () => {
    const dockets = groupDockets(parseDocketGrid(fixture('docket-grid.html')).rows)
    expect(dockets).toHaveLength(22)
    expect(dockets[0].docketNumber).toBe('CZ-2025-068')
    expect(dockets.at(-1)!.docketNumber).toBe('CZ-2025-002')
    expect(dockets.filter((d) => d.owners.includes('UCP Heddle Greenville, LLC')).map((d) => d.docketNumber)).toEqual([
      'CZ-2025-032',
      'CZ-2025-007',
    ])
  })

  it('merges parcel rows of one docket and keeps the first RecID', () => {
    const rows = parseDocketGrid(fixture('docket-grid.html')).rows
    const two = [rows[0], { ...rows[0], recId: '9999', pinText: '0000000000001', pins: ['0000000000001'] }]
    const [d] = groupDockets(two)
    expect(d.parcels).toHaveLength(2)
    expect(d.recId).toBe(rows[0].recId)
    expect(d.detailUrl).toBe(`https://www.greenvillecounty.org/apps/zoning/Details.aspx?RecID=${rows[0].recId}`)
  })
})

describe('parseDocketDetail', () => {
  it('reads a decided docket with its final Council action', () => {
    const d = parseDocketDetail(fixture('docket-detail-8182.html'), '8182')
    expect(d.docketNumber).toBe('CZ-2025-008')
    expect(d.owners).toBe('Judson Mill Ventures, LLC')
    expect(d.currentZoning).toBe('PD')
    expect(d.requestedZoning).toBe('PD - MC')
    expect(d.areaPlan).toBe('Judson Area Plan')
    expect(d.councilDistrict).toBe('23')
    expect(d.outcome).toEqual({ stage: 'council', value: 'APPROVED AS AMENDED', date: '03/04/2025', final: true })
    expect(d.staffReportUrl).toBe('https://www.greenvillecounty.org/apps/zoning/Uploads/StaffReport8182.pdf')
    expect(d.zoningMapUrl).toBe('https://www.greenvillecounty.org/apps/zoning/Uploads/ZoningMap8182.png')
    expect(d.platUrl).toBeUndefined()
  })

  it('reads an open docket: blank owner, Planning Commission result only', () => {
    const d = parseDocketDetail(fixture('docket-detail-8308.html'), '8308')
    expect(d.docketNumber).toBe('CZ-2026-060')
    expect(d.owners).toBe('')
    expect(d.pins).toEqual(['053302100100', '0533020100102', '0533020100105', '0539030100200'])
    expect(d.pinText).toContain('053302100100')
    expect(d.outcome).toEqual({ stage: 'planning_commission', value: 'DENIED', final: false })
    expect(d.finalDate).toBe('')
  })

  it('throws on a page without the details table', () => {
    expect(() => parseDocketDetail(fixture('docket-grid.html'), '1')).toThrow(CountyParseError)
  })
})

describe('outcomeFrom', () => {
  it('prefers Council, then committee, then Planning Commission', () => {
    expect(outcomeFrom('DENIED', 'DENIED', '', '')).toEqual({ stage: 'committee', value: 'DENIED', final: false })
    expect(outcomeFrom('', '', '', '')).toEqual({ stage: 'none', value: '', final: false })
  })
})

describe('docket numbers', () => {
  it('searches without the letter prefix, which the county field does not match', () => {
    const url = new URL(buildDocketSearchUrl({ docket: 'cz-2026-060' }))
    expect(url.searchParams.get('doc')).toBe('2026-060')
  })

  it('tries the number as given, then unpadded and padded', () => {
    expect(docketVariants('cz-2019-045')).toEqual(['2019-045', '2019-45'])
    expect(docketVariants('CZ-2019-45')).toEqual(['2019-45', '2019-045'])
    expect(docketVariants('CZ-2026-7')).toEqual(['2026-7', '2026-07', '2026-007'])
  })

  it('compares dockets ignoring padding, and the prefix only when given', () => {
    expect(sameDocket('CZ-2019-45', 'cz-2019-045')).toBe(true)
    expect(sameDocket('CZ-2026-060', '2026-60')).toBe(true)
    expect(sameDocket('CB-2026-060', 'CZ-2026-060')).toBe(false)
    expect(sameDocket('CZ-2026-061', 'CZ-2026-060')).toBe(false)
  })
})

describe('toZoningCase', () => {
  it('keeps the parcel-history fields callers read before 1.2.0', () => {
    const [d] = groupDockets(parseDocketGrid(fixture('docket-grid.html')).rows.filter((r) => r.docketNumber === 'CZ-2025-008'))
    d.outcome = { stage: 'council', value: 'APPROVED AS AMENDED', date: '03/04/2025', final: true }
    const c = toZoningCase(d)
    expect(c).toMatchObject({
      recId: '8182',
      year: '2025',
      docketNumber: 'CZ-2025-008',
      action: 'APPROVED AS AMENDED',
      actionDate: '03/04/2025',
      detailUrl: 'https://www.greenvillecounty.org/apps/zoning/Details.aspx?RecID=8182',
      owner: 'Judson Mill Ventures, LLC',
    })
    expect(c.description).toContain('701 Easley Bridge Rd.')
    expect(c.matchedBy).toBeUndefined()
    expect(toZoningCase(d, 'tax_sheet').matchedBy).toBe('tax_sheet')
  })
})
