import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { filterActiveDockets, parseActiveDocketsTsv } from '../../lib/zoning/active-dockets.js'
import { CountyParseError } from '../../lib/county-fetch.js'

const TSV = readFileSync(join(__dirname, '..', 'fixtures', 'zoning', 'active-dockets-2026-12-02.tsv'), 'utf8')

describe('parseActiveDocketsTsv', () => {
  const result = parseActiveDocketsTsv(TSV)
  const byDocket = (d: string) => result.dockets.find((x) => x.docket === d)!

  it('reads the as-of date and every docket', () => {
    expect(result.asOf).toBe('12/02/2026')
    expect(result.dockets.map((d) => d.docket)).toEqual([
      'CZ-2026-051',
      'CZ-2026-054',
      'CZ-2026-055',
      'CZ-2026-056',
      'CZ-2026-059',
      'CZ-2026-060',
      'CZ-2026-061',
      'CZ-2026-062',
      'CZ-2026-063',
    ])
  })

  it('places single-line cells', () => {
    expect(byDocket('CZ-2026-060')).toEqual({
      docket: 'CZ-2026-060',
      subject: '3670, 3674, & 3690 S. Hwy 14',
      request: 'R-S to R-15',
      publicHearing: '11/16/26',
      firstReading: '11/17/26',
      staffRecommendation: 'Approval',
      planningCommission: 'Denial 11/18/26',
      pdCommittee: 'Denial 11/30/26',
      secondReading: '1/19/27',
      thirdReading: '2/2/27',
    })
  })

  it('places multi-line cells centered on their docket line', () => {
    const d054 = byDocket('CZ-2026-054')
    expect(d054.planningCommission).toBe('Approval with Conditions as Amended 10/28/26')
    expect(d054.thirdReading).toBe('Approval with Conditions as Amended 12/1/26')
    const d055 = byDocket('CZ-2026-055')
    expect(d055.pdCommittee).toBe('Approval 11/2/26 Next - TBD')
    expect(d055.secondReading).toBe('Sent back to P&D 11/17/26 TBD')
    expect(d055.thirdReading).toBe('TBD')
    expect(byDocket('CZ-2026-056').pdCommittee).toBe('Held 11/2/26 Denial 11/30/26')
  })

  it('never puts a short subject in the docket column', () => {
    // Shrink "Dublin Rd" to a 5-point word at the subject's left edge.
    const lines = TSV.split('\n')
    const i = lines.findIndex((l) => l.endsWith('\tDublin'))
    const f = lines[i].split('\t')
    f[8] = '5.00'
    f[11] = 'X'
    lines[i] = f.join('\t')
    const rd = lines.findIndex((l, k) => k > i && l.endsWith('\tRd'))
    lines.splice(rd, 1)
    const d = parseActiveDocketsTsv(lines.join('\n')).dockets.find((x) => x.docket === 'CZ-2026-056')!
    expect(d.docket).toBe('CZ-2026-056')
    expect(d.subject).toBe('X')
  })

  it('throws when the table header is not there', () => {
    const noHeader = TSV.split('\n')
      .filter((l) => !/\t(Docket|Subject|Request|Hearing|Reading|Recommendation)$/.test(l))
      .join('\n')
    expect(() => parseActiveDocketsTsv(noHeader)).toThrow(CountyParseError)
    expect(() => parseActiveDocketsTsv('level\tpage_num\n')).toThrow(CountyParseError)
  })
})

describe('filterActiveDockets', () => {
  it('matches docket, subject or request text', () => {
    const { dockets } = parseActiveDocketsTsv(TSV)
    expect(filterActiveDockets(dockets, 'hwy 14').map((d) => d.docket)).toEqual(['CZ-2026-059', 'CZ-2026-060'])
    expect(filterActiveDockets(dockets, 'PD-MC').map((d) => d.docket)).toEqual(['CZ-2026-054'])
    expect(filterActiveDockets(dockets)).toHaveLength(9)
  })
})
