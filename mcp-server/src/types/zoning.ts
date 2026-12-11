/**
 * One docket in a parcel's zoning history (get_zoning_history, get_property_details). The first
 * fields keep the shape these tools returned before 1.2.0; the rest are additions.
 */
export interface ZoningCase {
  recId: string
  year: string
  docketNumber: string
  /** Street or frontage text from the county grid. */
  description?: string
  /** The latest result (Council action, else committee, else Planning Commission). */
  action?: string
  /** Council final date, when there is one. */
  actionDate?: string
  detailUrl: string
  owner?: string
  outcome?: DocketOutcome
  outcomeError?: string
  parcels?: DocketSummary['parcels']
  /** 'tax_sheet' when the PIN matched nothing and the parcel's tax sheet was searched instead. */
  matchedBy?: 'pin' | 'tax_sheet'
}

/** One row of the county docket search grid (one per parcel). */
export interface DocketGridRow {
  recId: string
  owner: string
  year: string
  docketNumber: string
  taxSheet: string
  lot: string
  pinText: string
  pins: string[]
  street: string
}

export interface DocketGridResult {
  /** Count from the page's "N records found" label. */
  totalRecords: number
  rows: DocketGridRow[]
}

/** Grid rows grouped by docket number. */
export interface DocketSummary {
  docketNumber: string
  year: string
  owners: string[]
  streets: string[]
  parcels: Array<{ recId: string; taxSheet: string; lot: string; pinText: string; pins: string[] }>
  /** RecID of the docket's first grid row; its detail page supplies the outcome. */
  recId: string
  detailUrl: string
  outcome?: DocketOutcome
  outcomeError?: string
}

/**
 * Where a docket stands. A Planning Commission or committee result is a recommendation; only a
 * Council action is final.
 */
export interface DocketOutcome {
  stage: 'council' | 'committee' | 'planning_commission' | 'none'
  value: string
  date?: string
  final: boolean
}

export interface DocketDetail {
  recId: string
  docketNumber: string
  /** Red notice printed beside the docket number, when present. */
  notice?: string
  monthYear: string
  pinText: string
  pins: string[]
  taxSheet: string
  block: string
  lot: string
  numberOfLots: string
  owners: string
  frontage: string
  jurisdiction: string
  currentZoning: string
  requestedZoning: string
  areaPlan: string
  compPlanCharacterArea: string
  consistentWithCompPlan: string
  consistentWithAreaPlan: string
  planningCommission: string
  committee: string
  councilAction: string
  councilDistrict: string
  finalDate: string
  outcome: DocketOutcome
  staffReportUrl?: string
  zoningMapUrl?: string
  platUrl?: string
  detailUrl: string
}

/** One docket row of the county's Active County Zoning Dockets PDF. */
export interface ActiveDocket {
  docket: string
  subject: string
  request: string
  publicHearing: string
  firstReading: string
  staffRecommendation: string
  planningCommission: string
  pdCommittee: string
  secondReading: string
  thirdReading: string
  /** Text that spanned several columns, so it could not be placed in one. */
  note?: string
  warnings?: string[]
}

export interface ActiveDocketsResult {
  asOf: string
  dockets: ActiveDocket[]
  /** Text the parser could not tie to a docket. Present means the table needs a human look. */
  warnings?: string[]
}

/** One Board of Zoning Appeals case from the monthly hearing page. */
export interface BzaCase {
  docketNumber: string
  month: number
  year: number
  notice?: string
  applicant: string
  location: string
  pinText: string
  pins: string[]
  request: string
  reason: string
  hearingDate: string
  decision: string
  conditions: string
  otherFields?: Record<string, string>
}

export interface PlanningFile {
  name: string
  kind: 'agenda' | 'minutes'
  url: string
  size: string
  lastUpdated: string
}

export interface PlanningItem {
  docket: string
  heading: string
  excerpt: string
}
