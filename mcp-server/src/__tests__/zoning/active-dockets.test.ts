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

  it('reports no warnings on the real PDF', () => {
    expect(result.warnings).toBeUndefined()
  })

  const replaceWord = (tsv: string, word: string, make: (f: string[]) => string[][]) => {
    const lines = tsv.split('\n')
    const i = lines.findIndex((l) => l.endsWith(`\t${word}`))
    lines.splice(i, 1, ...make(lines[i].split('\t')).map((f) => f.join('\t')))
    return lines.join('\n')
  }

  it('rebuilds a docket number split into two words or two paragraphs', () => {
    for (const par of ['same', 'other']) {
      const tsv = replaceWord(TSV, 'CZ-2026-055', (f) => {
        const left = Number(f[6])
        const a = [...f]
        a[8] = '30'
        a[11] = 'CZ-2026-'
        const b = [...f]
        b[5] = String(Number(f[5]) + 1)
        b[6] = String(left + 30)
        b[8] = '10'
        b[11] = '055'
        if (par === 'other') b[2] = '999'
        return [a, b]
      })
      const parsed = parseActiveDocketsTsv(tsv)
      expect(parsed.dockets.map((d) => d.docket)).toContain('CZ-2026-055')
      expect(parsed.dockets.find((d) => d.docket === 'CZ-2026-055')!.secondReading).toBe('Sent back to P&D 11/17/26 TBD')
      expect(parsed.warnings).toBeUndefined()
    }
  })

  it('warns instead of guessing when a row has no readable docket number', () => {
    const tsv = replaceWord(TSV, 'CZ-2026-055', (f) => {
      const g = [...f]
      g[11] = 'CZ-2O26-055'
      return [g]
    })
    const parsed = parseActiveDocketsTsv(tsv)
    expect(parsed.dockets.map((d) => d.docket)).not.toContain('CZ-2026-055')
    expect(parsed.warnings?.join(' ')).toContain('CZ-2O26-055')
    // its cells must not be added to a neighbour
    expect(parsed.dockets.find((d) => d.docket === 'CZ-2026-054')!.secondReading).toBe('Approval with Conditions as Amended 11/17/26')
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
