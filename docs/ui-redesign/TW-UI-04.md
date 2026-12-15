# TW-UI-04 and combined 03A local acceptance

Owner rev 1 and the immutable acceptance register control this candidate. The frozen HTML SHA-256 is `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`. The register SHA-256 is `b67e50ec9f58cd06346a04e20312ae0d4b20ec73e19c282c5c65ea7efc574c43`. Verify the candidate SHA and tree using the accompanying revision record. The reviewed UI-03D parent is `aed18e1398ec10946a027fce4703ae6742532d08`, and the stack begins at local `origin/main` `b5ba46620abc18f78d308aac8f2ac9ca7ef81e97`.

UI-04 adds the four Settings sections and places the existing controls under their relevant headings without remounting them on section changes. Preferences and athlete values retain their existing validation and Save behavior. The UI explains the existing effect of changing HR anchors. The Apple history link and existing Run and Workout exporters are available directly. Training 265 tests cover the original add, replace, refresh and revoke flows against its synthetic server, plus unsent code retention across Settings sections. The existing Garmin card visibility and one-time import gating are preserved.

Coach suggestions can be edited before submission, including prefills arriving through the existing `q` URL. Stop response cancels the current request and leaves it possible to ask another question. A delayed result from a stopped request cannot replace a newer answer. The client still submits a question-only request. Settings and Coach share the same explanation of the automatic context categories, and the existing server allowlist remains authoritative. Tests use a mocked transport with generated questions. No synthetic payload was sent to a real service.

## Reviewed stack and exact local verification

| Increment | Prior exact independent local pass |
|---|---|
| [UI-01 foundations](TW-UI-01.md) | `e855adcb15515169e7b7e3c846dab10681d40a78` |
| [UI-02A ordinary week](TW-UI-02A.md) | `970c430bbb271dbe391ca0bb1cafcea44ff535b3` |
| [UI-02B Health](TW-UI-02B.md) | `ebc3277287e531dbec1a6409c0c916ecea5f83e7` |
| [UI-02C shoes and routes](TW-UI-02C.md) | `a45313cdfb0fb4a9753146d6faea64bb98ee5cb3` |
| [UI-03A calendar and plans](TW-UI-03A.md) | `965ac6e9c299d16d6bf5cccb5257a058a30e2fb6` |
| [UI-03C Personal and Plan Insights](TW-UI-03C.md) | `7812d7587e0c646c834fef580a3cf3f4965d1603` |
| [UI-03D Annual Insights](TW-UI-03D.md) | `aed18e1398ec10946a027fce4703ae6742532d08`, 36/36 independent tests at 01:45:22 UTC on December 14, 2026 |
| UI-04 and combined stack | Independent exact re-review pending |

- Production TypeScript, strict lint of the changed TypeScript files and repository lint passed. Repository lint reported zero errors and 95 existing warnings.
- 620 focused user-flow and compatibility tests passed with 8 existing skips. The exact candidate includes five new Settings/Coach cases. The fixtures cover ordinary Apple/manual week membership, canceled and late Coach streams, same-route prefills, duplicate submits, Settings Back and unsent drafts, watch lifecycle, owner gating and outbound context filtering.
- The credential-free webpack production build passed using offline Geist assets. The local default Turbopack font helper hit the outbound-network-denied environment's port restriction, and the exact GitHub Quality Gate remains pending.
- The post-build application suite passed 5,546 tests with 96 existing skips. The application suite skipped gated emulators, live data and access checks that require outside services or authorization. All 74 offline synthetic Garmin worker tests passed. Build and test processes inherited outbound network denial.
- [Preview isolation evidence and smallest future verification](TW-UI-04-preview-isolation.md). Independent review and device/visual acceptance remain pending.

## Workflow traceability

This accounts for 18 of 18 workflows. “Local” means the named test evidence covers the supported behavior. Provider-qualified, broader redesign, historical policy, hosted and physical acceptance remain open wherever noted.

| Workflow | Local evidence | Remaining scope |
|---|---|---|
| 01 Weekly Dashboard | Next session and recovery precede Training week after the four summary cards, with a direct dated Calendar link, wrapping day labels on desktop and the approved phone day list. The original five historical Apple rings and week scoring remain. | Historical anchor/window policy and qualified provider readiness/recovery |
| 02 Health | Recovery offers 7 or 30 days of loaded sleep records ending on the selected wake date. The coverage count, average, gaps and exact dates use existing observations. Dated goals remain per night. | Source-date and history decisions, provider fields, cross-device visualization |
| 03 Runs | Compact controls, full-width summary and mileage chart with the existing period pace table. List and Calendar share the selection. Cumulative miles stay unavailable until a measurement and preserve zero. | Full consolidated filter and export parity and qualified optional load |
| 04 Run Detail | Overview leads with Plan & Actual, Training Effect availability and running metrics. Compact route notices retain on-demand maps. The four tabs preserve split and lap evidence, approximate grouping and factual comparisons. | Qualified streams/dynamics, optional provider facts, comparative methods |
| 05 Workouts | Workouts pairs its full-width summary and duration distribution with a List and Calendar switch. Empty states reflect the selected period and exclusions. Export uses a named modal with keyboard containment and focus return. | Qualified Exercise Load and unrestricted comparative coverage |
| 06 Shared Workout Detail | Responsive Apple detail pairs Plan & Actual and Training Effect, followed by recorded samples. Availability and actions use the original record. | Durable performed sets, self-evaluation, optional channel qualification |
| 07 Shoes | Inventory precedes rotation. Correct synthetic fields, explicit unassignment and a flat assignment map exercise lifetime and recent use. Invalid offsets or distances suppress lifetime progress and invalid limits cannot imply wear. | Owner visual/device walkthrough and separate provider gear integration |
| 08 Routes | Recorded groups show the latest available activity label, pace statistics, searchable member titles and approximate distance. Search keeps whole groups and travels with return state. Maps remain on demand. | Live navigation/device and existing writer walkthrough |
| 09 Running and Workout Plans | Tablet and desktop selectors sit alongside the editor. Focus moves after the selected heading commits. The selected week reports scheduled sessions and supported matches, with planned mileage on running plans. New plan and discard use native dialogs. Discard returns focus on cancel and the draft stays available on failed Save. | Broader editor interaction parity, owner approval for any new persistence |
| 10 Goals | Responsive running goal cards show the existing eligible actual and target, percentage, dates, status and labelled edit and delete controls. Unavailable inputs withhold progress. | New cross-training/long-run policy and historical comparisons |
| 11 Training Calendar | Existing projections gain a compact status key and a dated entry from Dashboard. Calendar return state takes precedence. | Browser/device visuals, provider evidence |
| 12 Workout Session | The active session identifies the plan, week and prescription, shows available notes and labels actual sets near their inputs. Exercise navigation retains only the existing in-memory entries. | UI-03B stable association and performed-set history, FA05 |
| 13 Races | Upcoming and Past views preserve race anchors, original target and result fields and actions. The active upcoming goal links to Plan Insights. | Qualified forecast/field evidence and live owner confirmation |
| 14 Personal Insights | Race Readiness retains the 10-mile method and goal-race navigation. Endurance preparation presents observed run count, distance and longest run over 28 days, with explicit coverage limitations. | Sport-qualified VO₂, historical comparability and provider measures |
| 15 Plan Insights | Race estimates and weekly trend panels display when supported. The shared coverage explanation and plan progress stay distinct from the experimental estimate. | Approved historical methods and qualified forecast policy |
| 16 Annual Insights | Calendar coverage and the recordings shortcut lead into the scoped report. Prior-period comparison remains explicitly unavailable below the observed evidence. | Equivalent-period deltas, coverage, annual Health/performance/goal/strength histories |
| 17 Settings and Training 265 | The phone uses a two-by-two section grid with the existing links and integration gates. | Physical pairing/replace/refresh/revoke, new effective-dated settings, unrelated management policy |
| 18 AI Coach | Suggestions precede the question. The same context disclosure appears beside or below the form. Request and denial behavior remain unchanged. | Hosted credential/egress verification and owner acceptance |

## 03A design fidelity verification

The fidelity revision compares the approved Apple scenario with the reviewed generated fixture at 390, 768 and 1440 CSS pixels. The prototype and the application use different generated histories, so compare interaction, placement, source labels and states. The screenshots are local review evidence. Previous device reports and GitHub checks apply only to their original revisions. Desktop, tablet and emulated touch comparisons in both themes require independent visual and functional review. Doubling root text at 390 CSS pixels exercises reflow separately from browser zoom.

| Workflow | Difference addressed or preserved | Remaining acceptance |
|---|---|---|
| 01 Weekly Dashboard | Four-card Week Score, goal race, run distance and workout row, then next session and Training & Recovery. Keeps dated week and five historical Apple rings. | Qualified provider load and recovery measures, historical/policy gates from the prior register. |
| 02 Health | Keeps four approved tabs and wake-date/goal/sleep logic. Recovery status and Sleep analysis now have distinct sections that reflow. | Apple history lacks nightly HRV and stages. Provider-specific recovery and timelines need evidence. |
| 03 Runs | Uses recorded source and date/distance/PR filters, shared totals, export, weekly/monthly/cumulative mileage and weighted period pace. Cumulative mileage starts at the first recorded distance, preserves measured zero, and flags incomplete coverage. Detail Back restores the filtered list. | Qualified Garmin fields, planned-purpose/treadmill classification and broader ranges require independent evidence or implementation. |
| 04 Run Detail | Persistent exact-record header and four accessible tabs. Route display is explicit, app splits and device laps are distinct, and Comparisons leads with factual contribution, states that Run Durability is unavailable, and marks route rankings approximate. | Verified laps, qualified durability and running dynamics remain unavailable. The existing gated model estimates are in a secondary Overview disclosure. |
| 05 Workouts | The header groups review, export, manual entry and refresh. Compact year/month, source and category filters share list, summary, calendar, duration distribution and export membership. Review uses the existing excluded records and duplicate suggestions. | Optional Garmin Exercise Load and TE need qualification. |
| 06 Shared Workout Detail | The accessible Apple modal shows Plan & Actual, Training Effect and recorded samples separately. Recorded activity, duration, average HR and calories retain their existing sources. Plan association, Training Effect and unrecorded samples have explicit availability states. | Verified plan association and executed sets, source-qualified max HR and Training Effect, and wider category-specific designs remain gated. |
| 07 Shoes | Shared reporting shell plus existing rotation, exact assignment/usage and return. | Additional prototype shoe history and wear visualization remain open where the cohort or accepted policy is incomplete. |
| 08 Routes | Existing weighted filtered summaries, lazy maps and exact Back. Comparable-route table drops the historical load badge. | Live map and on-device behavior are outside this fixture. |
| 09 Running and Workout Plans | Active, Draft and Completed groups span both plan types. The selected editor follows the mobile cards and sits beside the desktop selector. Re-selecting the current plan focuses its editor. Calendar, Goals and draft guards retain their existing actions. | Effects of edits, copying and other owner writes are covered separately from the read-only visual fixture. |
| 10 Goals | The populated generated Goals screen exercises existing running distance and run-count cards. | Habit/strength/long-run goal policies and richer goal cards remain open. |
| 11 Training Calendar | Existing day/week/month projection, exact planned/actual entries and return. | Provider weekday/marker evidence remains open. |
| 12 Workout Session | The completed duration-only fixture still verifies exact Back. The active Lower Body session shows the loaded exercise index in a tablet/desktop panel and a mobile disclosure. Index navigation and Previous/Next share the current step and retain edited sets in memory. | Durable performed sets remain gated by FA05 and UI-03B. |
| 13 Races | Personal Insights links to a generated upcoming goal and Annual links to a past event without a recorded result. Each anchor selects its race once, then the reader can switch dates. | Signed-in provider evidence, verified historical results and qualified readiness remain gated. |
| 14 Personal Insights | Race Readiness appears first. The Training Web card keeps the existing method gates and 10-mile evidence. The separate goal race card opens the exact race and Plan Insights. Dated Apple cardio fitness stays above all three views. | Apple Health field is not a verified running-only VO₂ max. Workout progression needs sufficient comparable set evidence. |
| 15 Plan Insights | Existing scope and readiness rules, with generated linked running plan and race for review. | Historical coverage, conflicting matches and unsupported comparisons remain guarded. |
| 16 Annual Insights | Existing date/source-scoped records, and four comparison fields with explicit unavailable prior/change. | Calendar, coverage and leap alignment decisions still gate equivalent-year comparisons and annual provider trends. |
| 17 Settings and Training 265 | Existing Settings sections, generated-session boundaries and Apple history remain reachable in shared navigation. | Real pairing/refresh/revoke, proposal for effective-dated settings and the production phone sign-in issue remain open. |
| 18 AI Coach | Existing editor, synthetic denial and unchanged disclosure and request flow. | No authenticated live chat or external context transfer was exercised in the fixture. |

The existing 40 requirement rows below retain their open conditions. The changed presentation directly exercises FIN01, FIN03, FIN05, FIN07, FR01, FR05, FR06, FR08, FR11–FR13 and FA01–FA04. The Garmin, comparable-history and performed-set entries retain the original qualification gates. The current fixture leaves CSV column names and ordering stable and omits legacy load values from interactive Runs and Workouts downloads.

## Numbered requirements

This accounts for all 40 numbered entries. The register’s controlling wording and dispositions remain intact.

| ID | Local evidence or preserved behavior | Open condition |
|---|---|---|
| FIN01 | UI-01, UI-02A Week Score and dashboard readiness parity | Historical window and version decision |
| FIN02 | UI-01 source definitions, UI-02B Apple coverage, UI-03D gated comparisons | Comparable historical source cohorts and dates |
| FIN03 | UI-02B wake-date goals, ring math and sleep coverage tests | Hosted/device walkthrough |
| FIN04 | UI-02C exact trailing 28 dates and assigned denominator | Device/visual evidence |
| FIN05 | UI-02C selected-year route/shoe parity, stable lifetime and creation paths | Device/visual evidence |
| FIN06 | UI-01 synthetic date stays in fixtures, no activation through UI-04 | Effective-date, source ownership and approved reporting zone |
| FIN07 | UI-02A/C and UI-03A/C/D ordinary/effective membership, ambiguous-assignment guards and original IDs | Unresolved historical associations and UI-03B execution identity |
| FIN08 | UI-01 qualified fixture contracts and closed reader tests; no new eligible fields in the combined UI | Per-class, field, source and consumer qualification |
| FR01 | UI-01/02A weekly calculation and inputs, current/past parity and future/readiness regression tests | Historical version and window policy |
| FR02 | UI-01 nullable provider values and ratio isolation | Approved compatible provider window and measures |
| FR03 | UI-01 characterization and UI-02A/C original native drift/details | Qualified timed/distance comparison, gaps and thresholds |
| FR04 | UI-01 analytics parity; UI-03C existing HRR/pace; UI-04 manual anchors and current save path | Dated definition versions and measured seconds policy |
| FR05 | UI-02B dated goals, zero/missing sleep and five Apple ring denominators | Device/source-day and historical provider qualification |
| FR06 | UI-01 recorded positions/field-null contracts; existing detail lifecycle | Full qualified pause/irregular-position/metric interaction parity |
| FR07 | UI-02B Apple facts; UI-03C dated cardio/estimate boundaries and return | Verified height, longer compatible history, qualified Fitness Age |
| FR08 | UI-02C shoe selection, assignment, 28-day and year boundary fixtures | Visual and live owner-store walkthrough |
| FR09 | UI-03C dated Apple estimate above three tabs with sport-specific value withheld | Running sport qualification and verified source cohorts |
| FR10 | UI-01 independently nullable evidence and UI-02/03 unavailable states | Qualified provider status, range, historical observations and revisions |
| FR11 | UI-01 closed summaries/stream capability; existing run recording details | Verified channel clocks, units and stream coverage at consumer boundary |
| FR12 | UI-02C filtered route set, weighted pace, recency and exact return | Device/visual and live writer evidence |
| FR13 | UI-02B independent sleep/awake/goal evidence and UI-03D scope | Source-day and metric-specific history policies, coverage and estimates |
| FA01 | UI-01–04 scoped characterizations, selected-consumer corrections and existing cross-suite regression | Full cross-profile/source/edit parity and scope-dependent policy |
| FA02 | UI-02A next-session IDs, load failure and week Back; UI-03A exact day/session calendar | Complete device walkthrough and provider recovery boundaries |
| FA03 | UI-03C exact review rows, prior/current/session thresholds, separate mileage | Host/device verification and qualified time targets |
| FA04 | UI-03D explicit observed calendar dates, source coverage, exact drill-through and unavailable comparison | Comparable periods, zone/leap mapping and adequate history |
| FA05 | UI-02A/03A/03C truthful performed-history unavailable states and preserved current completion | UI-03B durable identity, performed logs, edits/reload/undo |
| GM01 | UI-01 synthetic readiness contract preserves separate Week Score | Qualified readiness, factors and times |
| GM02 | UI-01 synthetic independent measures and ratio | Approved original history, range and ratio windows |
| GM03 | UI-01 synthetic load focus contract | Qualify provider classes and intervals |
| GM04 | UI-01 synthetic independent dated status | Qualify original status transitions and gaps |
| GM05 | UI-02B existing Apple readings, separate source provenance | Qualify nightly result, baseline and intra-night measures |
| GM06 | UI-04 manual anchors and gated suggestion preservation | Qualified threshold fields and effective-dated owner consent |
| GM07 | UI-02B measured Apple awake/sleep evidence | Qualified overnight HR, sleep stress and awakening evidence |
| GM08 | UI-01 fixture-only independent recovery evidence | Qualified morning, recharge, drain and sparse observations |
| GM09 | UI-01 fixture-only as-of Recovery Time fields | Qualified observations and staleness |
| GM10 | UI-02B measured main sleep and independent dated goals | Qualified naps and current/next Sleep Need |
| GM11 | UI-02A/03A existing recorded notes and no inferred sets | Separate owner evaluation persistence and scales |
| GM12 | UI-01 qualified-detail contract; unsupported series withheld | Actual timed conditions and separate benefit qualification |
| GM13 | UI-01 existing math characterization and distinct reporting contracts | Verified timer support, exact crossings and comparable durations |
| GM14 | UI-01/03C preserves existing methods and gates unverified time | Dated zone versions and qualified classified/unclassified durations |

## Additional contracts and rollback

- Historical score/profile. Existing scores, fallback rules and the Settings save and recompute implementation remain the baseline. The presentation explains the current recompute behavior. An effective-dated profile or historical snapshot policy remains open.
- Recorded evidence. Exact IDs, original measurements, corrections, exclusions, source names, measured zeros, unsupported observations, and legacy versus newly qualified methods retain their individual evidence rules. Tiered field and stream approval remains open.
- Membership, adherence, and execution. Ordinary-week fixtures reconcile lists, details, calendar and allowed credits. The UI withholds ambiguous or unsupported claims. Durable performed sets, revisioned associations and any contested historical arithmetic remain separately gated.
- Calendar and provider evidence. The Annual workout and race date scopes remain distinct. Calendar alignment and comparison coverage still require policy. Garmin admission, qualification, no-redispatch, owner isolation, Training 265 and Coach egress protections stay in their existing code paths.
- Exact combined review, the GitHub Quality Gate, independently verified safe Preview, physical device, cross-browser and visual approval, and release approval remain pending. Current evidence uses synthetic user flows and local builds. It contains no owner-account session, service data, watched pairing or live visual verification.
- Revert the single UI-04 commit to return to reviewed UI-03D. For the whole local stack, start from `b5ba4662` or revert only the redesign commits in reverse order after review. The candidate makes no database change. A future release rollback must preserve separately delivered backend commits, defer to protected-main delivery, and retest original IDs, membership, scores, route access and integration gates.
