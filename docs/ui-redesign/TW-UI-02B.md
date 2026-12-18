# TW-UI-02B Apple Health

This local increment implements the dependency-ready Health scope of TW-03A-HANDOFF-01 rev 1. It is stacked on independently reviewed UI-02A `970c430bbb271dbe391ca0bb1cafcea44ff535b3`. The product handoff, production plan, frozen TW-PROTOTYPE-03A, and immutable acceptance register define the scope. The frozen HTML SHA-256 is `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`.

## Local acceptance

| Surface | Implemented behavior and synthetic proof |
|---|---|
| Overview | The selected date or ring period bounds sleep, resting HR, Apple Health VO₂ max, and recorded weight plus associated same-date BMI. Latest available observations retain their dates. The fixture excludes an out-of-range VO₂ value and checks dated weight and BMI. Existing Apple Move, Exercise, Stand, Steps and Sleep rings retain the same scoring, dated denominator, Total and Daily Avg controls. Current-day activity is labeled as synced so far. |
| Recovery | The exact wake-date inspector uses the date on the existing Apple record. It preserves recorded clock values in the existing display timezone, distinguishes a recorded zero from absence, and displays the date-effective sleep goal. It keeps awake duration and resting HR independent from sleep duration and reports unavailable HRV and stages separately. The fixture checks a missing sleep field beside a recorded awake value, a covered date with no document, and a failed goal read. |
| Calendar | Existing weekly, monthly and YTD Apple ring views and their coverage requests remain in place. A selected daily panel opens Recovery on that same date. Calendar and Trends move keyboard focus to the selected wake-date control. Changing that date uses currently loaded records. |
| Trends | Existing bounded and demand-only All periods and metric controls remain. The bounded sleep chart leaves missing observations as gaps and steps the dated goal. Mixed weekday goals do not color a weekday mean. The archive shows discrete observations and does not assert a complete denominator. Awake time stays independent. Apple VO₂, dental and hourly heart-rate history remain separate. Sleep Trends links back to a selectable wake date. |
| Cold route | The authenticated layout harness enters Recovery directly, verifies the dated sleep and awake values, and counts zero workout, plan, race, override and training-settings reads, matching/PR work, training listeners, and batch writes. It uses the existing Health read path. Existing retained-cache, re-entry and session-isolation regressions remain part of the suite. |

## Independent review remediation

The review of `1253ced2b2945f4f4ee6ca22c3210b85d1ab8171` found two Health presentation gaps.

- Overview and Trends now count finite recorded sleep durations, including zero, in the observed-night average. Recovery keeps the same exact wake-date reading. The fixtures cover positive and zero observations mixed with missing or invalid readings, the existing three-night summary minimum, and a weekday with different dated goals. The changed goals withhold a common weekday status. The historical Apple ring denominator and goal resolver retain their original behavior.
- Sleep and awake charts draw a marker at every recorded daily value and preserve gaps for unrecorded dates. The regressions inspect the actual rendered SVG for both charts, verify distinct zero and positive markers, and check that a line does not span the missing dates.

## Local verification

- Passed production and fixture TypeScript checks, repository lint with 96 existing warnings, strict lint for the modified Health sources and targeted fixtures, and 150 focused checks. These include the authenticated cold-route regressions.
- The credential-free webpack production build passed with local Geist assets. The post-build suites passed 5,484 application tests with 96 existing gated skips and all 74 synthetic worker tests. The build and test processes inherited outbound network denial.
- The default local build encountered the known Turbopack helper-port restriction while processing Next.js fonts. Rev 1 requires the standard GitHub Quality Gate on the exact candidate when hosted delivery is authorized.

## Review boundaries

FR05, FR07, FR09, FR13, FIN02/03/07/08 and the Health portion of FA01 inform these cases. Recorded Apple VO₂ measurements lack sport qualification and are labeled accordingly. Fitness Age, HRV and sleep stages require evidence beyond the existing ledger fields. Garmin recovery, new provider metrics, cross-provider comparisons, new overnight measurement policy, and approved source dates remain gated. The existing Health goal editors and data services have their original write paths. This increment added no storage, schema, or query breadth.

The review is local and synthetic. Device and hosted acceptance and the exact GitHub Quality Gate remain pending. To remove UI-02B, revert the remediation commit and then the original UI-02B commit. UI-01 and UI-02A stay in their own clean checkouts.
