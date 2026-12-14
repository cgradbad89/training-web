# TW-UI-02C Shoes, Routes and activity provenance

This local increment is stacked on independently reviewed UI-02B `ebc3277287e531dbec1a6409c0c916ecea5f83e7`. TW-03A-HANDOFF-01 rev 1, the product and production handoffs, and the immutable acceptance register govern the scope. The frozen prototype SHA-256 is `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`.

## Review evidence

| Scope | Behavior and synthetic evidence |
|---|---|
| Routes, FR12 and FIN05/07 | The existing approximate distance/start groups retain their recorded representative IDs for grouping. The report applies year, distance and canonical overrides after clustering. Totals, the map representative and member links, the pace ranking and the trend window use that filtered membership. The route summary weights qualified pace by each effective distance and identifies missing pace coverage. Tests exercise corrected distance crossing a band, excluded and withdrawn records, one navigation and Back through the original year, band and focus, and the 499/500/501 raw-candidate boundary. |
| Maps and Created routes | The Recorded view uses existing lightweight start-point queries and in-memory summaries. Full route geometry is requested on explicit Map opening. Existing integration tests count no full GPS, preview, tile or network acquisition on initial Recorded render and filtering. Created is a separate view, including when Recorded has no members. Synthetic fixtures retain the existing draw, edit, delete and template handlers. |
| Shoes, FR08 and FIN04/05/07 | The inventory shows Active, Retired or All. The trailing 28 local calendar dates use effective runs and report shares of assigned miles, with unassigned miles separately disclosed. The DST test checks both edge dates and excludes a future start. Usage history applies year and recorded source independently of lifetime mileage, offsets and replacement projection. Tests revisit the same shoe, year and control after Back, retain retired inventory and verify an explicit null assignment stays visible as “No shoe selected”. |
| Activity provenance | Apple imports display their recorded source name and manual records use the existing manual-entry marker. Missing source labels remain unavailable. Run and Workout Detail keep their canonical IDs, correction paths and original facts. The Apple/manual ordinary-week fixture exercises both detail surfaces. |

## Independent review remediation

The review of `ddedf7154a27ef2f2b81c05ab15143b458d8e90a` found two gaps. The drawer now uses the exact start instant of the newest member in the full filtered route group. It shows that member's pace or “Pace unavailable”. Synthetic coverage includes a newer unpaced run, an invalid start, and a slower run later on the same day.

Browser Back restores the originating year and distance filter, opens the same route panel or inline member list, and reveals and focuses the selected row. A map reopens only when the history entry records explicit map intent. The synthetic map return reused the existing trace cache, with no trace or tile acquisition on the initial Recorded view. Shoe usage returns to the same shoe, year and recorded source and restores both the page scroll and the inner history scroll. Browser-like regressions cover delayed drawer/data readiness and accessible fallback when a route group disappears.

## Verification

- Production and fixture TypeScript passed. Repository lint reported 95 existing warnings and zero errors. Strict lint passed across all touched production sources. All 163 focused checks passed, including browser-like Back in the delayed drawer under React Strict Mode.
- The exact credential-free webpack production build passed using local Geist assets. Post-build checks passed 5,497 application tests with 96 existing gated skips and 74 synthetic worker tests. Build and test processes inherited outbound network denial.
- Local Turbopack failed during font processing when its helper could not bind a port under network isolation. The standard Turbopack build remains required on the exact candidate through the GitHub Quality Gate.
- Hosted delivery remains pending. This branch has no remote PR or check result.

## Review boundaries

The Recorded view keeps the 500-raw-candidate limit and the existing trend window. It discloses that older records may be outside that coverage. The route report uses weighted pace within the selected membership. Run Detail retains its separate historical route calculation and does not inherit the Routes report filters. Owner-defined names for approximate recorded groups, changes to the replacement projection, and new cross-provider or longitudinal metrics require separate authorization. Garmin services, flags, writers and stored records were outside this local change.

Hosted and device acceptance and the exact GitHub Quality Gate are pending. Revert the remediation to restore the first local candidate. Revert the original UI-02C commit after that to remove the entire increment. The earlier UI-01, UI-02A and UI-02B checkouts remain independent.
