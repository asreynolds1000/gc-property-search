# Greenville County Zoning App Patterns

Source: HAR capture of the county zoning pages and live requests, 2026-12-10. The tools that use
these pages are in `mcp-server/src/lib/zoning/` and `mcp-server/src/tools/zoning-tools.ts`.

Scope: unincorporated Greenville County. Rezonings inside a city (Greer, Mauldin, Simpsonville and
others) go through that city and never appear here.

## The bot filter (read first)

Every page sits behind Incapsula.

- A new visitor gets a `302` back to the same URL with `visid_incap_*` and `incap_ses_*` cookies.
  The client must send them back. `fetch()` keeps no cookies, so it loops until it fails with a bare
  `fetch failed`. `county-fetch.ts` follows redirects itself and keeps the cookies.
- A burst of requests (about 40 in a few seconds on 2026-12-10) turns the filter hostile: `403`
  for a while, sometimes a challenge page. Keep to 2 concurrent requests with spacing, and report a
  403 as a block, never as "no results".
- Every normal page ends with `<script src="/_Incapsula_Resource?..." async>`. The marker alone
  does not mean a challenge; a challenge page is small and has none of the app's markup.

## Why PIN search misses things

A docket is filed on the parcel as it existed then. When a tract is later subdivided, the lots
get new PINs, and a PIN search on a lot returns nothing. The county's own no-results page suggests
searching the Parcel ID field with the first 6 digits of the PIN (the tax sheet), which is filled on
older records. Search by owner or street, or walk back to the parent parcel.

Outcomes are only on the detail page; the results grid has none.

## Rezoning dockets: `apps/zoning/Default.aspx`

Plain GET, no viewstate.

```
https://www.greenvillecounty.org/apps/zoning/Default.aspx?yr=&own=&doc=&pID=&st=&pin=&actID=
```

| Param | Field | Behavior (tested 2026-12-10) |
|-------|-------|------------------------------|
| `yr` | Year | Blank searches every year. `yr=2026` alone lists the year (59 rows on 12/10). |
| `own` | Owner(s) Name | Contains match, case-insensitive. Sometimes blank on recent dockets. |
| `doc` | Docket Number | Matches **without the letter prefix**: `2026-060` finds CZ-2026-060, `CZ-2026-060` finds nothing. Not a contains match. Padding varies (CZ-2019-45 next to CZ-2018-030). |
| `pID` | Parcel ID (tax sheet) | First 6 digits of a PIN. Filled mainly on older records. |
| `st` | Street (Frontage) | Contains match anywhere in the frontage text. |
| `pin` | PIN | Also matches a PIN inside a multi-PIN list. See the subdivision gap above. |
| `actID` | unknown | left blank |

⚠️ Send each parameter once. ASP.NET joins repeated values with a comma (`st=","`), which
silently narrows the search to rows whose street contains a comma.

Grid `#tbl_ZoningSearch`: ID (RecID), Owner(s) Name, Year, Docket Number, Parcel ID, Lot, PIN,
Street. One row per parcel; a multi-parcel docket repeats. The footer label reads "N records found"
("1 record found" for one). No results: "No records found for your search." The PIN cell is free
text ("Portion of 0117000401800", "... and ...", occasional 12- or 14-digit typos).

## Docket detail: `apps/zoning/Details.aspx?RecID=<ID>`

Plain GET. `<th>Label:</th><td>value</td>` pairs in `table.listViewTable`: Month/Year, Docket
Number (a red `<span>` beside it can hold a notice), PIN, Tax Sheet, Block, Lot, Number of Lots,
Owner(s), Frontage, Jurisdiction, Zoned, Requested Zone, Area Plan, Comp Plan Character Area,
Consistent with Comp Plan, Consistent with Area Plan, Planning Commission Recommendation, Committee
Recommendation, Council Action, Council District (twice; the second is blank), Final Date, and
links Staff Report, Zoning Map, Plat. Links are relative (`Uploads/StaffReport8182.pdf`); a link
with `display: none` or pointing at `Uploads/` means none.

A Planning Commission or committee result is a recommendation; only a Council action is final.
The detail page lags: an open docket can show a blank committee result that the active-dockets PDF
already has.

## Active dockets: `SharedFolders/Zoning/activedockets.pdf`

Every open docket: subject, request, public hearing, 1st reading, staff, Planning Commission and
P&D committee results, 2nd and 3rd readings. Title line "Active County Zoning Dockets as of
MM/DD/YYYY". Gray text marks superseded results and a yellow box the next action; both are lost in
text extraction.

Parse `pdftotext -tsv`: each table cell is one pdftotext paragraph (page, block, par). Header
paragraphs give 10 column centers. Multi-line cells are centered on their docket's line, so each
data paragraph belongs to the nearest docket line and the nearest column (never the docket column,
which holds only the number). Subjects are left-aligned close to the docket column, so a short
subject sits near the boundary.

## Board of Zoning Appeals: `apps/zoning/BZAPublicHearing.aspx?year=Y&month=M`

One page per month with decisions. `#ctl00_PageContent_lbl_MonthYear` names the month shown. Each
case is a `table.body2`: a row `Docket Number : | CB-2026-095 | | <red notice>`, then rows
`'' | Label: | '' | value` for Applicant, Property Location, PIN, Request, Reason, Hearing Date,
Decision, Conditions. No cases: `lbl_NoRecords` "No records were found for this month."

The rezoning hearing page (`apps/zoningpublichearing/default.aspx?month=M&year=Y`) uses the same
markup, but its Applicant field is blank and it has no outcomes, so the tools do not read it.

## Planning Commission agendas and minutes

```
https://www.greenvillecounty.org/apps/DirectoryListingGC/Default.aspx?d=PlanningAgendas&f=//Minutes
https://www.greenvillecounty.org/apps/DirectoryListingGC/Default.aspx?d=PlanningAgendas&f=//Minutes//2026 Minutes
```

Also `//Agenda` with year folders like "2026 Agendas" (case varies: "2018 agendas"). Every row has
`<a class='dirLink' href='...'>`: folders link to `Default.aspx?...`, files to
`Details.aspx?d=PlanningAgendas&f=<server path>`. A GET of a file link redirects to
`Details.aspx?q=...` and returns the PDF. No postback is needed.

This is the only place that records work inside an approved development: preliminary plats (PP-)
and subdivision variances (VA-), none of which appear in the docket search.

Minutes items start on a line beginning with the docket number followed by a dash or a capitalized
word ("VA-2026-112 – Lyle Dr. LDR Table 8.1 Setback Variance"); a docket number that starts a
sentence mid-paragraph is followed by a lowercase word. The motion ("Motion: by ..., to deny ...")
can sit 20 or more lines below the heading, often on the next page. pdftotext marks a page break
with a form feed at the start of the next line, so keep that line. Agendas are lists
("8. PP-2026-150 ..."), so search them by line.

## County Council and P&D committee agendas

```
https://www.greenvillecounty.org/Council/_Agenda/Meetings%20of%202026/<Body>/<YYYY.MM.DD>/agenda.htm
```

`<Body>`: `County Council`, `Planning and Development`, `Committee of the Whole`. Folder listings
return 403, so you need the meeting date. Minutes are PDFs in the folder of the following meeting.
Not used by the tools yet.
