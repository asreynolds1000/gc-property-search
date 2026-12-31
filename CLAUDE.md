# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Greenville County Property Search — MCP server for unified property search across GIS (public), ROD (authenticated), county zoning, tax, and scanned archive systems. Published as `gc-property-search-mcp` on npm.

**GitHub**: https://github.com/asreynolds1000/gc-property-search

## Commands

```bash
cd mcp-server
npm install     # Install dependencies
npm test        # Run tests
npm run build   # Compile to dist/
npm run dev     # Run with tsx (no build step)
```

## Architecture

All code lives in `mcp-server/`. The root package.json is a thin wrapper that delegates to `mcp-server/`.

```
mcp-server/
  src/
    index.ts              # Entry point, 12 MCP tools + registerZoningTools
    lib/
      api/gis-client.ts       # GIS API wrapper (public, no auth)
      api/rod-client.ts       # ROD API wrapper (session-based auth)
      county-fetch.ts         # greenvillecounty.org fetch: bot-filter cookies, 2 at a time, throws on error/challenge pages
      pdf-text.ts             # pdftotext (-layout / -tsv) wrapper
      settle.ts               # settleWithin (deadline + partial results), text helpers
      zoning/                 # dockets, active-dockets (PDF), bza, planning-commission
      constants.ts            # Shared USER_AGENT
      fetchers.ts             # HTML fetch helpers with 30s timeouts
      rod-archive.ts          # Scanned archive PDF→PNG pipeline
      historical-records.ts   # Historical Records Search URL builder + JPG fetcher
      parsers/                # HTML parsers (tax, vehicle, other, historical-records)
    tools/zoning-tools.ts # 6 zoning tools (registerTool, read-only annotations)
    types/                # TypeScript interfaces
    __tests__/            # Unit tests
  dist/                   # Compiled output (gitignored)
```

Runtime: Node.js 22.12 or later, compiled with tsc (NodeNext module resolution). ROD credentials via `ROD_USERNAME`/`ROD_PASSWORD` env vars. Archive page conversion requires `pdftoppm` (from poppler, `brew install poppler`).

## MCP Tools (18)

| Tool | Description | Auth |
|------|-------------|------|
| `search_properties` | Search by owner, PIN, address, or combined. Up to 50 results with zoning/flood. | None |
| `get_property_details` | Full property details: GIS + zoning + flood + community + tax + zoning history. Includes archive URLs. | None |
| `get_zoning_history` | Rezoning dockets on one parcel, with outcomes; optional fallback to the parcel's tax sheet | None |
| `search_zoning_dockets` | Search rezoning dockets by owner, street, docket, PIN, tax sheet or year (1970s to now) | None |
| `get_zoning_docket` | One docket in full: parcels, zoning, staff report, Planning Commission / committee / Council results | None |
| `get_active_dockets` | Open rezoning cases with reading dates and results so far (needs poppler) | None |
| `search_bza_cases` | Board of Zoning Appeals variances and special exceptions, with decisions | None |
| `search_planning_commission` | Planning Commission agendas and minutes: plats, subdivision variances, motions and votes (needs poppler) | None |
| `get_tax_details` | Tax assessment: owners, valuations, sale history. | None |
| `search_rod_documents` | Search Register of Deeds by name or book/page. Deduplicates, merges multi-party names. Volume defaults to DE (deeds). | ROD creds |
| `get_rod_document_page` | Fetch document page as PNG from electronic ROD viewer. Accepts inst_id or instId. | ROD creds |
| `get_rod_archive_page` | Fetch scanned archive page (1780s–present) as PNG. max_width controls output size (default 1200px). | None |
| `list_historical_records` | Browse historical court records directory (probate, common pleas, general sessions, sheriff, ROD, council). | None |
| `get_historical_record_page` | Fetch a page image (JPEG) from a historical record volume. Path from list_historical_records. | None |
| `search_vehicle_tax` | Search vehicle tax records by name, VIN, or account number. | None |
| `get_vehicle_tax_details` | Vehicle detail: year/make/model/VIN, tax breakdown. | None |
| `search_other_tax` | Search personal property tax: boats, aircraft, business F&E, mobile homes. | None |
| `get_other_tax_details` | Detailed personal property tax record. | None |

## External APIs

### GIS (gcgis.org)
- Public, no auth required
- ArcGIS REST API: `https://www.gcgis.org/arcgis3/rest/services/GreenvilleNJ`
- **Migrated Feb 2026** from `arcgis/GreenvilleJS` to `arcgis3/GreenvilleNJ` — monolithic MapServer split into dedicated services
- Field names unchanged (PIN, OWNAM1, STRNUM, LOCATE, etc.)

### Register of Deeds (ROD) — Electronic Index
- Requires account: https://viewer.greenvillecounty.org/countyweb
- Session-based auth with JSESSIONID cookies
- Covers ~1937+ (searchable by name, date, doc type)

### Register of Deeds (ROD) — Scanned Archive
- Public, no auth: `greenvillecounty.org/apps/DirectoryListings/ROD_DirectoryListing/`
- PDF pages converted to PNG via pdftoppm
- Covers 1780s–present: deeds, plats, indexes, land grants, mortgages, affidavits, satisfactions, tax maps
- Public web interface: `greenvillecounty.org/rod/searchrecords.aspx` > "Deeds Before 1985" tab (same underlying data, different entry point)

### Historical Records Search
- Public, no auth: `greenvillecounty.org/apps/Historical_Records_Search/`
- Scanned court documents (JPEG images, 55-502KB each)
- 6 offices: Probate Court, Court of Common Pleas, Court of General Sessions, Register of Deeds, Sheriff's Office, Council Commissioners
- Directory browsing via RecLoc query param; images are static files at predictable URLs
- Folder names have unpredictable formatting — must discover exact names via directory listing

### Zoning & Tax Systems
- Public endpoints, no auth
- HTML responses parsed server-side
- `greenvillecounty.org/apps/zoning/` - Zoning records
- `greenvillecounty.org/appsas400/RealProperty/` - Tax property details
- `greenvillecounty.org/appsas400/votaxqry/` - Vehicle & personal property tax

## Search Types

- `owner` - Search by owner name (OWNAM1 and OWNAM2 fields, handles joint ownership)
- `address` - Search by street address with optional number
- `pin` - Search by PIN (numeric or letter-prefixed: G=Greer, T=Taylors, M=Mauldin, S=Simpsonville)
- `combined` - **Default** - Searches owner AND address fields

## Cross-Reference Pattern

GIS returns book/page fields that link to ROD documents:
- `CUBOOK`/`CUPAGE` → Deed (volume "DE")
- `PLTBK1`/`PPAGE1` → Plat (volume "PL")

## API Reference

Full API documentation with endpoints and Python examples:
`docs/greenville_unified_property_api.md`

## Known Limitations

| Area | Limitation | Notes |
|------|-----------|-------|
| ROD Archive | Deed books end at 1230 | Books 1231+ are electronic-only — use search_rod_documents |
| ROD Archive | Plat groups end at 12 | Groups 13+ not in scanned archive |
| ROD Viewer | Pagination may fail on pre-2000 e-filed docs | viewImagePNG.do relies on server-side session state |
| Historical Records | Page counts are approximate | Actual pages may extend a few beyond reported count |
| Historical Records | Folder names are unpredictable | Must use exact names from list_historical_records |
| Zoning | County only | Cases inside a city are decided by that city and are absent; empty does not mean none |
| Zoning | Lots created after a rezoning have no docket | Search owner or street, or set `tax_sheet_fallback` on `get_zoning_history` |
| Zoning | Docket field ignores the letter prefix | The tool searches `2026-060` and filters for `CZ-2026-060`; padding varies (CZ-2019-45) |
| Zoning | Detail page lags the active-dockets PDF | `get_zoning_docket` adds the PDF row while a docket is open |
| Zoning | Bot filter on greenvillecounty.org | Max 2 concurrent, 400 ms spacing, cookies kept; docket details, BZA months and PC minutes cached 1 hour; a 403 is reported as a block. About 25 requests in a minute can still trip it |
| LOW | `doc_types` filter for some types | AGREEMENT, MISCELLANEOUS DEED may need different INSTTYPE codes |
