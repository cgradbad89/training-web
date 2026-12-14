# TW-UI-02C Shoes, Routes and activity provenance

This local increment is stacked on independently reviewed UI-02B `ebc3277287e531dbec1a6409c0c916ecea5f83e7`. TW-03A-HANDOFF-01 rev 1, the product and production handoffs, and the immutable acceptance register govern the scope. The frozen prototype SHA-256 is `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`.

## Review evidence

| Scope | Behavior and synthetic evidence |
|---|---|
| Routes, FR12 and FIN05/07 | The existing approximate distance/start groups retain their recorded representative IDs for grouping. The report applies year, distance and canonical overrides after clustering. Totals, the map representative and member links, the pace ranking and the trend window use that filtered membership. The route summary weights qualified pace by each effective distance and identifies missing pace coverage. Tests exercise corrected distance crossing a band, excluded and withdrawn records, one navigation and Back through the original year, band and focus, and the 499/500/501 raw-candidate boundary. |
| Maps and Created routes | The Recorded view uses existing lightweight start-point queries and in-memory summaries. Full route geometry is requested on explicit Map opening. Existing integration tests count no full GPS, preview, tile or network acquisition on initial Recorded render and filtering. Created is a separate view, including when Recorded has no members. Synthetic fixtures retain the existing draw, edit, delete and template handlers. |
| Shoes, FR08 and FIN04/05/07 | The inventory shows Active, Retired or All. The trailing 28 local calendar dates use effective runs and report shares of assigned miles, with unassigned miles separately disclosed. The DST test checks both edge dates and excludes a future start. Usage history applies year and recorded source independently of lifetime mileage, offsets and replacement projection. Tests revisit the same shoe, year and control after Back, retain retired inventory and verify an explicit null assignment stays visible as “No shoe selected”. |
| Activity provenance | Apple imports display their recorded source name and manual records use the existing manual-entry marker. Missing source labels remain unavailable. Run and Workout Detail keep their canonical IDs, correction paths and original facts. The Apple/manual ordinary-week fixture exercises both detail surfaces. |

## Verification

- Production TypeScript, repository lint with 95 warnings and no errors, strict lint of the new reporting sources, and 157 focused checks passed.
- The exact credential-free webpack production build passed with local Geist assets. Post-build checks passed 5,491 application tests with 96 existing gated skips, and all 74 synthetic worker tests. Application build and test workers inherited outbound network denial.
- The default local Turbopack build hit the established helper-port restriction during font processing. The standard build remains required on the exact candidate through the GitHub Quality Gate.
- Hosted delivery status is local only. This branch has no remote PR or check result. PRD changes were outside this presentation increment.

## Review boundaries

The Recorded view keeps the 500-raw-candidate limit and the existing trend window. It discloses that older records may be outside that coverage. The route report uses weighted pace within the selected membership. Run Detail retains its separate historical route calculation and does not inherit the Routes report filters. Owner-defined names for approximate recorded groups, changes to the replacement projection, and new cross-provider or longitudinal metrics require separate authorization. Garmin services, flags, writers and stored records were outside this local change.

Hosted and device acceptance and the exact GitHub Quality Gate are pending. Roll back UI-02C as a single local commit. The earlier UI-01, UI-02A and UI-02B checkouts remain independent.
