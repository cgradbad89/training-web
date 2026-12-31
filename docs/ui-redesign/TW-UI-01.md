# TW-UI-01 · 03A foundations and characterization

Local engineering handoff for UI-01A/B/C. Candidate scope is limited to this document, `src/components/ui/redesign/` and `src/utils/reporting/`. All 18 workflow rows and all 40 original requirements are accounted for below. Product acceptance and provider qualification remain pending.

## Baseline and ownership

- Owner handoff TW-03A-HANDOFF-01 rev 1 governs the original prepared assignment. The isolated worktree began at `b5ba46620abc18f78d308aac8f2ac9ca7ef81e97` and uses `codex/tw-ui-01`. A remote read confirmed main at the same revision and found no matching remote task branch at start. Compared with the #141 merge at `5983ecdcc86d96034daca105c363e63823081405`, #142–144 touch 15 private-worker paths. The #141 reviewed head and squash merge share tree `bca04164b6d72813218f9ea29be7b7c073b04944`.
- Frozen HTML SHA-256 `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`. Original register SHA-256 `b67e50ec9f58cd06346a04e20312ae0d4b20ec73e19c282c5c65ea7efc574c43`. The UI-00 RTF and original tracker supply the source findings and status mapping. This record carries forward the tracker clarifications.
- UI owns layout, display contracts and synthetic evidence. Backend owns authorization, capability decisions, read routes, admission, storage, link/undo and live configuration. Production layout, pages, services, provider lifetimes, routing instrumentation, runner mounts, storage, reads, writes and activation are outside this diff. The isolated fixture mounts one React tree with no application providers.

## What the candidate provides

| Package | Candidate | Evidence boundary |
| --- | --- | --- |
| 01A | Scoped Geist/system typography, light/dark/system surfaces, 228 px rail, 1,300 px content region, existing navigation definitions, mobile More sheet, period selector, metrics, availability, status, chart/table, disclosure and native modal. | `ReportingFixture.tsx` runs with synthetic data. The shell accepts the owning layout's links and supports its existing instrumentation in the future adoption. |
| 01B | Civil-date ranges and coverage, method/configuration identity, recorded clocks and channels, observations and availability, original vs corrected evidence, sleep attainment, proposed athlete and exercise identity contracts. | `analyticsCharacterization.test.ts`, `dashboardCharacterization.test.tsx`, `historyCharacterization.test.tsx`, `presentation.test.ts`. Existing scorer, effective selector, matchers, ring math and services supply the characterization. |
| 01C | Lifecycle-gated adapter reuse and independent Garmin facts. Synthetic Workout Detail adjunct uses the existing fixture DTO decoder and production formatter helpers. | `qualifiedWorkoutDetail.test.tsx` and existing Settings, qualified read/route, private link/undo, routine admission, Coach egress, Hub and Training 265 suites. No release gates change. |

Keep each independently eligible Garmin fact separate. In the later Run Detail and shared Workout Detail overview, the owning view should supply a fresh scope per verified session, capability, canonical ID, mounted opening and link/undo revision. Set the scope to null on close, disable, sign-out or navigation. Capture it before the read and discard results from every prior scope. Keep the token getter stable during one scope. Existing one-shot pilot status and explicit refresh behavior are governed separately by the shipped Settings surface. The 5.00-mile correction and its plan/no-shoe association remain canonical when 4.98 mi appears as separate companion evidence. An invalid, absent, withdrawn or stale private response supplies no companion block. The verified owner, allowlisted association and hosted restart/undo rehearsal are still required for any future enablement. [Shipped Garmin handoff](../garmin/PRIVATE-OWNER-SYNC-UI-HANDOFF.md)

## Findings and dispositions

**TW-PLAN-CREDIT-01 update.** This table records the original audit. The Sunday-to-Monday case below now contributes four miles only to Monday’s plan week. Plan Insights, Dashboard plan mileage and completed Plans agree. The recorded activity remains on Sunday.

| Fixture or inspected path | Current behavior and affected consumers | Expected outcome and next package |
| --- | --- | --- |
| Dashboard, navigated upcoming week with historical positive baseline | Displays 100 with zero elapsed days and zero scheduled targets. A genuinely empty week produces the existing empty placeholder. | UI-02A withholds future performance and keeps explicit zero-target credit for eligible current/past inputs. |
| Dashboard, failed Workout/Settings state, pending overrides, failed Plan control | Plan failure gates the score. Workout/Settings failures and unsettled overrides can still yield an “Excellent week.” | UI-02A requires successful readiness and complete input coverage where applicable. |
| Dashboard on Monday, advanced past midnight without remount | Through-day label stays on Monday; remount resolves Tuesday. The pure rolling helper included 29 civil keys at exact midnight, 28 at noon. Internal consumers share this rolling helper. | UI-02A can correct when presentation refreshes. Historical endpoint and any numerical window correction require an explicit policy decision. |
| Same 10 mi, 120 effort, 2 sessions against 100 and 140 weekly baselines | Existing scorer gives 100 and 90. The Dashboard caps 40/35/25 independently, applies 120% full effort credit, counts shorter running miles, excludes sub-1-mi / sub-900-s effort, and counts persisted completion. | Keep scorer, readiness and method labeling distinct. The 28 days ending today vs the proposed 28 before selected Monday, and the use of today's active plan on historical days, remain owner decisions. |
| `settingsRecompute.ts`, `healthWorkouts.ts`, `trainingLoad.ts`, `zoneBreakdown.ts` | Stored V2 (including zero) can win. Fallback can move with current anchors. An anchor change requests recompute. Tests cover retry and enrichment. Retry evidence across reload remains unproven. PRD §4 #11 conflicts with the existing recompute path described in §5 and §6. | Keep current write paths and cache rules. UI-04 can clarify the documented behavior. Athlete versions, prospective rules, legacy fallback, revision/audit and durable retry need owner decisions. |
| Suppression, mirror, exclusion, withdrawal and correction fixtures | Unresolved possible copies remain visible. Confirmed suppression removes the exact supplied IDs. Independent Apple records survive. The override preserves original ID and source row. Held candidates remain private under backend publication guards. | UI-02A consumes one effective set and labels provisional totals. Backend owns authoritative suppression and holds. Exercise identity, shoe and race links follow original IDs. |
| Sunday run matched to the next Monday | `planMatching.ts` matches once, but `planAdherence.ts` reports 4 mi Sunday bonus plus the same 4 mi as Monday matched, totaling 8 mi. | Deduplicate cross-week credit across the assignment, preserve the valid match and four effective miles. Plan Insights and plan-completion consumers need parity. |
| Repeated same-day strength matching | `workoutPlanMatching.ts` reuses the only recording for a new pending entry even when another entry already holds it. | TW-PLAN-CREDIT-01 reserves existing links on later passes. AutoMatch, Calendar and completion tests cover one recording, refreshes and a second recording. Existing links are preserved. |
| 1,000 raw workouts with one withdrawal | Real service filtering yields 999 and AppData reports complete. Shoes, records, performance and history consumers can overstate archive coverage. In a separate fixture, a same-day delta filters the withdrawal before merge, retaining a stale workout. | Display partial/unknown where unproven. A separate reconciliation package should carry raw coverage and tombstones. Preserve specialized Shoes/PR fallbacks, Run Detail windows, Health caches and VO₂'s 180-day window. Any reads expansion is separately gated. |
| Six eight-hour measured nights and one missing | Historical ring progress is 48/56 h. Dated measured-night attainment is 6/6, coverage is 6/7. A measured zero stays in the measured denominator. | UI-02B uses wake-date goals for historical displays while preserving five-ring math. Future effective-goal dates, prospective four-ring schedule, weekly intensity, cutover and verified height need separate decisions. |
| `routes/page.tsx`, `routePerformance.ts`, `shoeProjection.ts` | Routes caps candidates at the first 500 raw rows before filtering. Route performance averages member paces. Replacement pace can count the 29th civil date under its current timestamp window. | UI-02C uses stable groups and corrected eligible members with weighted pace on the new report, and an independent exactly-28-date rotation. Preserve replacement and lifetime meanings. Audit 499/500/501 membership during Routes integration. |
| Workout Session `handleFinish`, `planCopy.ts`, Workout Detail | Local performed sets do not establish a durable log. Finish can clear a prior match. The calendar fallback cannot establish execution identity. | UI-02 shows unavailable. UI-03B needs authorization for append-only or revisioned execution, exact source/prescription association, set identity, partial coverage, idempotency and reload/undo. |
| `hrTarget.ts`, `zoneBreakdown.ts`, `observedWorkoutHeartRate.ts`, `metrics.ts` and prediction paths | Existing 85% completion and weekly volume are distinct. Average HR uses 2 bpm grace; time above uses literal cap and bounded gaps. Native drift, active-time weighting, exact distance comparisons and historical zone definitions are distinct evidence. | Preserve existing method and stored values. Require observed crossings/channels, comparable scopes, HR/zone and compatibility qualification. Preserve existing Hybrid/legacy and prediction implementations. |
| Annual and historical period contracts | A bounded result cannot prove annual coverage. Calendar controls must also model elapsed-day cutoff, leap dates, comparable scopes and independent full-calendar race evidence. | UI-03D supplies explicit cutoff and coverage. Production calendar/timezone and comparison mapping require owner review. |

## Workflow crosswalk

| Frozen view | UI-01 contribution and receiving increment |
| --- | --- |
| Dashboard | Score/readiness/rollover and membership evidence. Existing return tests cover both calendar and weekly run links. UI-02A owns integrated week, next-session and return proof. |
| Health | Dated sleep and coverage, metric/card foundations. UI-02B owns Health screens and preserves historical rings. Prospective rings gated. |
| Runs | Membership, period, table and method contracts. UI-02A owns filters, grouped lists, corrections and return. |
| Run Detail | Recorded clocks and synthetic qualifier. UI-02A owns exact Overview reuse and return. Streams and additional Garmin fields gated. |
| Workouts | Shared membership and metric states. UI-02A owns independent workout evidence and measured-only load card when qualified. |
| Shared Workout Detail | Actual modal foundation and synthetic adjunct. UI-02A uses existing Dashboard, Workouts and Calendar entry points. Durable exercise and GM11 evidence gated. |
| Shoes | Replacement timestamp boundary and canonical lineage. UI-02C owns rotation, year usage, retirement and explicit no-shoe parity. |
| Routes | Bounded candidates, original membership facts and pace method caveat. UI-02C owns filtered stable groups and qualified comparisons. |
| Plans | Same-day matching and exact entry identity contracts. UI-03A owns display and draft-preserving edit/identity behavior. |
| Goals | Effective membership and period/coverage contracts. UI-03A owns goal UI and integration, respecting persistence decisions. |
| Training Calendar | Matching/duplicate evidence and adaptive dialog. UI-03A owns week/month, multiple sessions, exact links and selected-context return. |
| Workout Session | Verified execution identity proposal and absent-log presentation. UI-03A preserves existing follow-along; UI-03B depends on separately approved durable execution. |
| Races | Original vs corrected evidence and method identity. UI-03A owns existing official evidence, exact associations, current/event/future labeling and edits. |
| Personal Insights | Comparison/method contracts and dated observations. UI-03C owns tabs and VO₂ placement. Garmin and historical comparison gates remain. |
| Plan Insights | Adherence/matching characterization and disclosures. UI-03C owns current vs closed weeks, exceptions and forecast presentation. |
| Annual Insights | Period/coverage contracts. UI-03D depends on sufficient history and approved equivalence policy. |
| Settings | Isolated navigation/appearance and synthetic pilot/Training 265 evidence. UI-04 owns integration. Backend retains all operation authority. |
| AI Coach | Existing exact mocked egress test and synthetic fixture isolation. UI-04 owns interaction and copy. G16 and the separate Garmin processing gate remain. |

## Original requirement index

Each row refers to the immutable 03A acceptance wording. Evidence status applies only to the local foundation.

| ID | Relevant UI-01 evidence and remaining acceptance dependency |
| --- | --- |
| FIN01 | Dashboard/scorer characterization. UI-02A readiness and future presentation, owner historical basis. |
| FIN02 | Period, coverage and definition contracts. No cross-source numeric change until method, window and coverage match. |
| FIN03 | Existing dated resolver and fixed 48/56 vs 6/6 check. UI-02B chart/goal line and wake-date scope. |
| FIN04 | Replacement window characterized. UI-02C exact reporting dates and lifetime separation. |
| FIN05 | Coverage and canonical lineage. UI-02C year filters on Shoes and Routes. |
| FIN06 | Source date and cutoff types only. Owner must approve effective dates by data family. Synthetic dates carry no production authority. |
| FIN07 | Identity, original/corrected evidence, suppression and real matching/history tests. Integrated UI-02/03 consumer parity remains. |
| FIN08 | Strict optional DTO and independent eligibility. Additional provider fields remain gated across all consumers. |
| FR01 | Independent rounding, denominator, future/readiness/rollover and baseline characterization. Historical policy unresolved. |
| FR02 | Source/method equivalence and independent observation types. GM02 windows, scope, precision and denominator qualification pending. |
| FR03 | Native vs weighted/recorded comparison contract. Exact crossing, gaps and Apple/Garmin parity remain gated under GM13. |
| FR04 | Full method and configuration identity plus stored/fallback settings evidence. Historical versions and classified interval time need approval. |
| FR05 | Date, ring resolver, missing night and measured zero. UI-02B dated Health chart and tooltip integration. |
| FR06 | Observed time, pause/gap and qualified recorded-coordinate contracts. Production stream qualification and chart integration deferred. |
| FR07 | Dated cutoffs and unit/measurement definitions. Weight/BMI, verified height and Fitness Age need bounded integration. |
| FR08 | Existing timestamp window and stable activity/shoe identity. UI-02C adds exact-date rotation, year and unassigned evidence. |
| FR09 | Source/date/sport/freshness and comparison contracts. UI-03C must share latest eligible running VO₂ as-of across all tabs. |
| FR10 | Independent availability and observation definitions. Qualified values remain pending for Dashboard, Health and Personal Insights. |
| FR11 | Channel clocks, units and gaps. UI-02 needs independently qualified dynamics and chart keyboard evidence. |
| FR12 | Known candidate and pace constraints. UI-02C must apply canonical filtered members before weighted chart, ranking and drill-through. |
| FR13 | Historical coverage and independent measurement cutoff/availability. Per-field completeness and late revision policy pending. |
| FA01 | One effective activity model through correction, restoration and suppression. Consumer reconciliation continues in UI-02/03. |
| FA02 | Existing plan denominator and association evidence. UI-02A next-day exact prescription and multiple sessions. |
| FA03 | Double-credit and repeated-session characterization. Preserve two separate 85% contexts and HR grace. UI-02A/03C owns exception review and links. |
| FA04 | Date count, coverage and definition guards. UI-03D equivalent periods, leap policy, signed changes and drill-through remain. |
| FA05 | Proposed verified execution identity and missing-log UI. UI-03B depends on separately approved durable records and exact association. |
| GM01 | Training Readiness shown as unqualified in fixture. Provider score, factors and timestamp separate from Week Score. |
| GM02 | Definitions required for Acute, Chronic and Ratio. Preserve supplied values and independent windows across Dashboard and Personal Insights. |
| GM03 | Load Focus remains unqualified. Preserve original classes, period and scope, including Dashboard. |
| GM04 | Training Status remains unqualified. Validate vocabulary, original observation and history for applicable Dashboard and insights views. |
| GM05 | Nightly HRV, weekly average, baseline and sample coverage independently gated. |
| GM06 | Stored/fallback/settings tests. Manual anchors and explicit prospective threshold use remain separate and gated. |
| GM07 | Wake-date and unit context only. Overnight fields, source windows and signal support gated. |
| GM08 | Waking vs latest vs recharge/levels need separate qualified observations. No derived substitutes. |
| GM09 | Recovery Time needs observed hours, staleness and applicable Dashboard scope. |
| GM10 | Main sleep, configured goal, Sleep Need and naps remain independent. New measurements gated. |
| GM11 | Owner self-evaluation persistence and provider originals/scale qualification require separate evidence and approval. |
| GM12 | Recorded channel contract only. Timed Performance Condition and benefit label independently gated. |
| GM13 | Separate native drift and weighted segments; measured exact split evidence and provider method approval are required. |
| GM14 | Recorded zone/version and unclassified duration contract. Comparable methods, streams and measured duration remain gated. |

The unnumbered historical score/profile, recorded evidence, membership/adherence/logging and calendar/provider contracts are tracked in the findings and crosswalk. FA06 and GM15–GM18 remain deferred. G01 and G02 retain their narrow planning and A1 closures, G03 and G19 retain provisional status, and G04–G18 plus G20–G22 retain their open statuses per the controlling register. R01 account binding, R02 independently bounded packages, R03 original ownership, R04 all-consumer withdrawal, R05 exact outbound privacy and R06 use-specific permissions remain mandatory. [Validation gates and safeguards](../garmin/GARMIN_VALIDATION_PLAN.md#validation-gate-register)

## UI-02A handoff and rollback

Use the ordinary Apple/manual week as the first integration package, with Garmin closed. Exercise one corrected run with explicit no-shoe, one legitimate unmatched activity, a partial or missed exception, a strength session without verified performed sets, and two pending sessions on the next day. Check exact IDs and context when entering both detail surfaces and returning, including filters, week, scroll and focus. Verify one effective activity once across calendar, progress, lists, goals and applicable comparisons. Reconcile matching and readiness defects separately from historical policy. Rerun the same evidence on the combined revision if the backend handoff changes.

Rollback is a local revert of this additive candidate, with no data or production operation involved. Independently inspect the exact candidate and confirm safe preview scope before any public push. Protected-main Quality Gate, required Vercel check, integration QA and visual owner approval remain separate release gates.

## Exact file inventory

| Added path | Purpose |
| --- | --- |
| `docs/ui-redesign/TW-UI-01.md` | Scope, findings, traceability and handoff |
| `src/components/ui/redesign/ReportingShell.tsx` | Scoped responsive shell with shared navigation definitions |
| `src/components/ui/redesign/ReportingPrimitives.tsx` | Headings, sections, period controls, metrics, states, accessible chart/table, disclosure and modal |
| `src/components/ui/redesign/reporting.module.css` | Isolated appearance, typography, dimensions and responsive styling |
| `src/components/ui/redesign/QualifiedWorkoutFacts.tsx` | Source-labeled field renderers |
| `src/components/ui/redesign/useQualifiedWorkoutDetail.ts` | Cancellation, clearing and exact view-scoped adapter reuse |
| `src/components/ui/redesign/fixtures/ReportingFixture.tsx` | Browser-only Mature, Early, Apple and Mixed fixtures |
| `src/components/ui/redesign/__tests__/ReportingShell.test.tsx` | Mobile navigation dismissal and focus restoration |
| `src/components/ui/redesign/__tests__/qualifiedWorkoutDetail.test.tsx` | Mocked adjunct and lifecycle evidence |
| `src/utils/reporting/contracts.ts` | Reporting, measurement, coverage, proposed profile/log identity |
| `src/utils/reporting/presentation.ts` | Civil-date, coverage, comparison-definition and unit helpers |
| `src/utils/reporting/qualifiedWorkoutDetail.ts` | Pure scope identity and selected Garmin display facts |
| `src/utils/reporting/recordedEvidence.ts` | Recorded channel, clock, zone and segment evidence |
| `src/utils/reporting/sleepAttainment.ts` | Measured-night attainment over existing dated goals |
| `src/utils/reporting/__tests__/analyticsCharacterization.test.ts` | Scoring, membership, matching, shoes/routes and sleep characterization |
| `src/utils/reporting/__tests__/dashboardCharacterization.test.tsx` | Existing Dashboard at its normal entry point with mocked services/context |
| `src/utils/reporting/__tests__/historyCharacterization.test.tsx` | Existing AppData and workout readers with mocked Firestore |
| `src/utils/reporting/__tests__/presentation.test.ts` | Coverage and method compatibility tests |
| `src/utils/reporting/__tests__/fixtures.ts` | Shared invented workout factory |

## Verification appendix

- Local verification used Node 22.23.2, America/New_York, placeholder Firebase configuration and macOS outbound network denial inherited by application/worker test processes. Browser evidence used one offline Chromium 159.0.8154.6 context and a fixture CSP with `connect-src 'none'`.
- Browser verification exercised 80 layout cases from 320 to 1,440 CSS pixels, light/dark, four detail scenarios, system theme, keyboard focus and Escape, More at the 1,023/1,024 boundary, chart keyboard interaction and table equivalent, a landscape case with 200% root text size, and reduced motion. Zero fixture HTTP(S) requests. The frozen desktop capture was compared to the isolated component fixture for palette, typography and layout dimensions. The fixture has separate demo controls and uses existing app navigation, without adding the proposed Annual link. Firefox, WebKit, physical devices and screen-reader/VoiceOver remain pending. The fixture gives no production performance, data or release evidence.
- The normal `npm run validate` reached the production build after project typecheck, tracked-file lint, 5,438 passing application tests (96 skipped) and 74 passing worker tests. Default Turbopack could not access Google Fonts under network denial. The offline-font retry exposed the known local helper-port failure, `binding to a port: Operation not permitted (os error 1)`. Under rev 1, the exact candidate still needs GitHub **Quality Gate / Validate production build**. Keep the Vercel check and production release authorization separate.
- The UI-only diff adds no imports from pre-existing app entry points. Existing synthetic Dashboard links, Settings pilot status, backend disabled route, link/undo, Coach transport, Hub and Training 265 suites supply retained behavior evidence. Per-collection operation counts, hosted smoke, preview data isolation and combined backend revision evidence belong to integrated review.
- The offline webpack production build passed with existing local Geist files substituted for the remote font response. Final focused application suites passed 929 tests with 22 gated skips. The new sources and tests passed explicit lint with zero warnings and an additional test-inclusive TypeScript check.
- Independent review is pending at this first local handoff. Review the complete candidate diff for scope and correctness before a public push, then run required checks on that exact head. The documented Apple/manual integration, device and assistive-technology checks, approved provider rehearsal and owner acceptance all remain pending.
- The required full application suite after the successful webpack build passed 5,439 tests of 5,535. The 96 skipped cases retained their existing gates. This candidate adds 32 tests. Initial `validate` ran before the last route-pace case was added, which accounts for the one-test difference.

## Independent review remediation

- Coverage now requires explicit verified complete enumeration or a bounded query with both raw values present. A bounded query proves exhaustion only when its raw count and positive cap are safe integers and the nonnegative count is strictly below the cap. Missing, dropped, contradictory, capped and malformed proof cannot produce a complete result. A verified source range that is disjoint from the requested dates also remains partial.
- The mobile More dialog belongs to the pathname where it opened. An external pathname change closes it, clears that opening and restores focus to More. Returning to the original pathname leaves the dialog closed. Escape and link selection use the same close behavior.
- Regressions exercise the explicit source proof, omitted and malformed metadata, capped queries, disjoint dates, the external navigation path, Escape and link selection through the shell. The navigation tests model the mobile media query and native dialog cancel event in the existing DOM test environment.
- The remediation passed all 24 targeted checks, the offline webpack build, TypeScript and lint. The full post-build suite passed 5,460 of 5,556 tests with 96 existing skips, and all 74 worker tests passed. The exact candidate remains local for independent re-review. The default Turbopack build remains a required GitHub Quality Gate check under the established offline build exception.
