# TW-UI-03D Annual Insights

Local candidate stacked on independently reviewed UI-03C `7812d7587e0c646c834fef580a3cf3f4965d1603`. Owner rev 1, the product-to-engineering handoff, UI-00 reconciliation and the frozen design control this increment. The frozen HTML SHA-256 is `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`. The acceptance register SHA-256 is `b67e50ec9f58cd06346a04e20312ae0d4b20ec73e19c282c5c65ea7efc574c43`.

## Implemented and tested

| Scope | Evidence |
|---|---|
| Navigation and FIN07 | The authenticated desktop sidebar and mobile More include Annual Insights. The current year is the default and the month survives a year change. Month mileage drills into the exact records it summarizes. Run links use canonical IDs. Race links open the existing exact race anchor. Back from a linked recording restores the selection, scroll and focus after data settles, with the annual heading as a fallback when the recording is unavailable. |
| Observed year and month records | The page shows explicit calendar dates and day counts, plus the completed-day workout interval using the existing device-local date convention. It reports observed runs, recorded mileage and duration, weighted pace, longest recorded run and non-run duration by category. The run distance, duration and pace rows show their recorded denominators. Membership uses the existing exclusion/correction projection, leaves ambiguous IDs unavailable and excludes direct Garmin. An expandable non-run row shows its existing recorded duration. Ordinary Run and Race detail paths remain intact. |
| Race calendar | The race section uses the complete selected calendar, including scheduled races beyond the workout cutoff and supported years containing only a race. A saved result is labeled as saved. Upcoming or pending results are represented using the existing date and record fields. |
| Source coverage | The same bounded workout result and its corrections supply both totals and the matching list. The report discloses the observed date range and manual/synced counts. Successful empty or capped reads describe loaded observations only. Failed workouts or corrections withhold aggregates. The workout and race sections remain independently usable when their own sources are ready. The annual route mounts no automated matching, PR computation, weather backfill or shoe data activation. |

## Unavailable and pending

FA04 comparable YTD, month and full-year signed changes remain unavailable. Device-local observation dates do not settle a reporting timezone, travel/DST rules or leap-day alignment. The workout reader returns a filtered, bounded set. Its response cannot attest whole-period coverage, even when it contains few records. Annual Health, goal, performance and performed-strength trends remain unavailable without verified history or execution evidence. The page reuses the existing data readers and historical scoring policies. Automated acceptance here covers the same-page month member list and exact existing run/race destinations. A new date-range link for the standalone Runs or Workouts page and cumulative comparison charts were outside this supported subset.

## Validation

- Production TypeScript and strict lint of all changed TypeScript sources passed. Repository lint reported zero errors and 95 existing warnings.
- 398 focused checks passed, including 10 new Annual Insights entry-point cases and one layout integration case. The entry-point fixtures cover a completed leap day, midnight in the device timezone, overrides, weather and provider isolation at the shell, source errors, capped history, known prior records with comparison withheld, URL month preservation, and delayed Back with accessible fallback. All 10 entry-point cases also passed in UTC and Asia/Tokyo.
- The credential-free webpack production build passed using offline Geist assets. The standard local Turbopack font helper hit the isolated environment's port restriction. The post-build application suite passed 5,541 tests with 96 existing skips. All 74 offline synthetic worker tests passed. The build and test processes inherited outbound network denial.

Independent exact review, the standard GitHub Quality Gate, and hosted and physical-device acceptance remain pending. The checkout is local on `codex/tw-ui-03d`. Reverting this single commit restores independently reviewed UI-03C at `7812d758`.
