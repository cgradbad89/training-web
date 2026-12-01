# Training Web — Garmin Phase 2B-1 display reconciliation

November 30, 2026 (America/New_York) · Offline validation · **Overall result PARTIAL**

## Executive assessment

- **A1's core displayed measurements reconcile at their displayed precision.** Distance, timer and elapsed, HR, cadence, elevation gain/loss, power, running dynamics and numeric Training Effect agree with the retained originals and API values where available. The displayed moving metrics reconcile with the retained API. Prior API/manual FIT byte parity applies to this sample.
- **Ground contact time is a rounding difference.** FIT Session `avgStanceTime` is 290.9 ms. It matches the chart and displays as 291 ms at the Stats precision. Independently averaging the 2,546 valid Record values gives 290.9077 ms, which also displays as 290.9 ms. The chart's actual aggregation method remains unverified.
- **Garmin calories reconcile for A1.** The display's 434 active + 62 resting = 496 total kcal. The API and FIT both supply 496 and a separate 62 kcal component. This supports a proposed Garmin-specific mapping for the tested original with complete components. Apple Health workout active-energy equivalence remains open.
- **Lap display supports the durations and distances.** Five displayed lap durations and cumulative times agree with the FIT measurements after rounding. The transcription supplies no absolute lap boundary times. Two previously reported boundary residuals remain, and three lap W/kg values differ by one display digit from ratios calculated using the recorded FIT profile mass.
- **Zone times reconcile with the FIT Session zone arrays.** Garmin's displayed boundaries and durations match the A1 FIT data, including zero-duration zones. Whole-number percentages are compatible with truncation for this sample. No activity-zone durations were retained from the Personal API.

## Evidence, provenance and comparison rules

**T** means the owner's ChatGPT Work browser transcription. It came from the authenticated Garmin Connect activity page's accessible content. It is a single structured transcription without screenshots or independent visual corroboration. Chart hover points and omitted fields were not available. **L** means retained Personal API numeric evidence or explicitly marked field inventory. **F** means the previously matched original FIT, decoded locally with the pinned SDK. **I** means a derivation or inference. The original report evidence labels otherwise apply.

The owner-only transcription, prior validation directory and manual-export directory were present. Permissions and regular-file status were checked before private processing. The API FIT matched the prior acquisition manifest. Used Python 3.13.15, Node 26.7.0 and the retained official FIT JavaScript SDK 21.222.0 at commit `76389067bafab17e2b75b98332a75c20d7699ff5`. Read the A1 retained summary, the original/recheck A1 detail field inventories and the retained OpenAPI schema. The inventories record presence and type, so an unretained value cannot be compared numerically. Prior validation established byte identity between the API and the owner-supplied manual original. No browser navigation, credential access, new API acquisition or network processing of private evidence was involved.

Reviewed `PROMPT_RULES.md`, `CLAUDE.md` and the relevant workout, calculations, zone, load and Garmin sections of `PRD.md` in the retained GitHub main snapshot at `89815ec6257e3ae17753ea2a6143db74663b3955`. The three blob hashes match the preceding validation. Applied the owner-supplied AGENTS instructions and found no applicable on-disk override. Local checkout `hub/glance-training-targets` stayed at `c63bae2033bccfe01c637f40363794ae7156cb36`. References include the [initial API validation](GARMIN_API_VALIDATION_2026-11-30.md), [FIT and terms validation](GARMIN_FIT_AND_TERMS_VALIDATION_2026-11-30.md), [decision log](../../docs/garmin/GARMIN_DECISION_LOG.md), [architecture](../../docs/garmin/GARMIN_ARCHITECTURE.md) and [implementation plan](../../docs/garmin/GARMIN_IMPLEMENTATION_PLAN.md).

Counted one result per 48 summary fields, 20 zone cells (10 duration and 10 percentage), 135 lap cells (five laps × 27 columns) and two distinct workout W/kg values in the lap footer. Verified the footer's 21 repeated values and four repeated dashes without counting them twice. A row can reconcile against either retained source where the third is absent. Exact agreement ignores floating representation noise up to 0.00001 in the compared unit. R uses the observed display resolution and nearest-value rounding, except the tested A1 zone-percentage check below. U records a successful unit conversion with display precision as needed. Use `—` below for unavailable values. A dash in the transcription is missing.

| Code | Classification | Workout | Zones | Laps and distinct footer values | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| E | Exact agreement | 10 | 11 | 25 | 46 |
| R | Agreement within displayed rounding | 8 | 9 | 29 | 46 |
| U | Explained unit conversion | 18 | 0 | 50 | 68 |
| D | Different measurement definition | 2 | 0 | 0 | 2 |
| X | Unresolved discrepancy | 0 | 0 | 3 | 3 |
| N | Unavailable comparison | 9 | 0 | 30 | 39 |
| O | Display-only measurement | 1 | 0 | 0 | 1 |
| | **Total** | **48** | **20** | **137** | **205** |

## Three-way workout measurement reconciliation

Paces are minutes:seconds per mile unless specified. Asterisks mark an API field in the retained payload inventory whose numeric value was not preserved. Derived entries indicate their inputs.

| Measurement | Connect transcription | Retained Personal API | Original FIT or FIT derivation | Class |
| --- | --- | --- | --- | --- |
| Distance | 4.07 mi | 6,544.7 m | 6,544.7 m = 4.066688 mi | U |
| Time / elapsed | Both 42:33 | Both 2,552.507 s | Both 2,552.507 s | R each |
| Moving time | 42:27 | 2,546.739 s | Session moving duration unpopulated | R |
| Average pace / speed | 10:28 / 5.7 mph | `averageSpeed` ≈ 2.564 m/s | 2.564 m/s gives 627.669 s/mi and 5.7355 mph. Timer/distance gives 627.662 s/mi. | U each |
| Moving pace / speed | 10:26 / 5.7 mph | 2.569835 m/s gives 626.244 s/mi and 5.7486 mph | No matching Session moving speed/duration | U each |
| Best pace / max speed | 6:51 / 8.8 mph | `maxSpeed`* | Session 3.919 m/s gives 410.652 s/mi and 8.7666 mph | U each |
| Average grade-adjusted pace / speed | 10:28 / 5.7 mph | `avgGradeAdjustedSpeed`* | 2.563 m/s gives 627.914 s/mi and 5.7333 mph | U each |
| Average / max HR | 139 / 145 bpm | 139 / 145 bpm | 139 / 145 bpm | E each |
| Ascent / descent | 121 / 135 ft | 37 / 41 m | 37 / 41 m gives 121.391 / 134.514 ft | U each |
| Min / max elevation | 6 / 47 ft | `minElevation`, `maxElevation`* | Record extrema 1.8 / 14.2 m give 5.906 / 46.588 ft | U each |
| Average / max running cadence | 159 / 170 spm | 158.90625 / 170 spm | Running cycles/min plus fractional cadence, multiplied by two, yields 158.90625 / 170 spm | U each |
| Average / max power | 295 / 471 W | 295 / 471 W | 295 / 471 W | E each |
| Average stride length | 0.97 m | `strideLength` ≈ 96.54 cm | `avgStepLength` 965.4 mm = 0.9654 m | U |
| Average vertical oscillation | 9.0 cm | ≈ 8.96 cm | 89.6 mm = 8.96 cm | U |
| Average vertical ratio | 9.3% | ≈ 9.28% | 9.28% | R |
| Ground contact chart / Stats | 290.9 / 291 ms | `groundContactTime` ≈ 290.9 ms | `avgStanceTime` 290.9 ms | E / R |
| Calories total / resting / active | 496 / 62 / 434 | `calories` 496, `bmrCalories` 62, derived 434 | `totalCalories` 496, `metabolicCalories` 62, derived 434 | E each |
| Aerobic / anaerobic Training Effect | 3.1 / 0.0 | ≈ 3.1 / 0 | 3.1 / 0 | E each, numeric value |
| Exercise load | 73 | `activityTrainingLoad` 73.281464 | `trainingLoadPeak` 73.281464 | R |
| Run / idle time | 42:25 / 0:07.0 | Category inventory only | `rwdRun` 2,545.491 s / `rwdStand` 7.001 s, both Split Summary timer values | R each |
| Perceived effort | 2/10 | `directWorkoutRpe`* | `workoutRpe` 20 on the tenfold scale | U, numeric value |

The UI's best pace can be reproduced by inverting FIT Session maximum speed. It does not establish a sustained best-effort window. The moving, run-classified and idle clocks are distinct from the timer and wall elapsed clocks. The FIT run split timer is 1.248 s shorter than API moving time. FIT zone/record evidence describes the A1 activity, and GAP remains attributable to Garmin's adjusted-speed measure.

## Ground contact time and running dynamics

The retained API binary float is 290.8999938965 ms and the scaled FIT Session summary is 290.9 ms. The difference is about 0.000006 ms. The display's chart average agrees at one decimal and Stats agrees to the nearest millisecond. The arithmetic mean of valid Record stance values is 290.907698 ms (2,546 of 2,554 Records). A previous-sample time-weighted check over 2,545 valid seconds gives 290.913163 ms. Both agree at the displayed precision. Keep the device-calculated summary and independently computed record statistics separately attributable. The samples do not identify which aggregation the chart uses.

The verified A1 conversions are FIT millimetres to metres for step length and to centimetres for oscillation, API centimetres to metres for stride length, millisecond ground-contact measures, and already-scaled percent for vertical ratio. The UI calls the length stride length. D19's coverage, sport/device and sampling gates still apply before broader use.

## Calorie semantics

Garmin Connect's displayed **total 496, resting 62 and active 434** agree with the retained API `calories` and `bmrCalories` and the FIT Session `totalCalories` and `metabolicCalories`, plus a same-activity subtraction for the active value. All five FIT Lap total-calorie values sum to 496 and their metabolic components sum to 62. Thus the proposed A1-class native contract is to retain source-qualified total and BMR/resting values independently, and derive active only from jointly valid, nonnegative components on the same measurement scope with total at least resting. Carry provenance for the subtraction and preserve unknowns. The reviewed evidence has no independent retained API or FIT active-calorie measurement for A1.

Calorie Net is a separate displayed energy-balance value. The missing Calories Consumed entry does not establish an actual zero intake, and the visible net value is not an active-energy field. The working Garmin-only contract needs additional activities before adoption for other device/activity/edited cases. Keep Apple Health workout active energy a distinct, unvalidated mapping under G19. Any future projection to the existing workout calorie field requires the owner-approved compatibility contract.

## Laps and timing

The transcription's five rows match the FIT Lap order and count. The API detail inventory carried `metadataDTO.lapCount` and three split-category objects, but a numeric API lap count and per-lap measurement values were not retained. Category objects aggregate active/running/standing classifications and offer no per-device-lap counterpart. All times below are durations or offsets from the workout start.

| Lap | Shown duration / cumulative | FIT timer = elapsed, s | FIT cumulative, s | FIT start / start+elapsed, s | Next start or Session end minus calculated end, s | Shown distance / FIT recorded |
| --- | --- | ---: | ---: | --- | ---: | --- |
| 1 | 10:09 / 10:09 | 609.334 | 609.334 | 0 / 609.334 | +1.666 | 1.00 mi / 1,609.34 m |
| 2 | 10:33 / 20:43 | 633.211 | 1,242.545 | 611 / 1,244.211 | −0.211 | 1.00 mi / 1,609.34 m |
| 3 | 10:35 / 31:18 | 635.038 | 1,877.583 | 1,244 / 1,879.038 | −0.038 | 1.00 mi / 1,609.34 m |
| 4 | 10:36 / 41:53 | 635.739 | 2,513.322 | 1,879 / 2,514.739 | +0.261 | 1.00 mi / 1,609.34 m |
| 5 | 0:39.2 / 42:33 | 39.185 | 2,552.507 | 2,515 / 2,554.185 | −1.678 | 0.07 mi / 107.34 m |

All five durations and cumulative sums match their own display precision. The four full laps and the partial lap sum to 6,544.70 m. Rounding each lap separately changes the visible sum, so use summed unrounded intervals for cumulative comparisons. The partial lap's 9:48 average pace is explained by the reciprocal of FIT Lap 5's reported 2.739 m/s, yielding 587.568 s/mi. Timer/distance yields 587.499 s/mi, about 0.001 s below the half-second rounding boundary. This favors retaining the reported speed and the derived pace as separately sourced measurements where subsecond rounding matters.

**All other lap columns.** On each of the five laps, average/max HR, average/max watts and calories agree exactly. Avg/best pace, avg GAP, ascent/descent, avg/max cadence, stride length and vertical oscillation agree after unit conversion. Contact time and vertical ratio agree within displayed rounding. The FIT Lap moving clocks are unpopulated and the display moving time and pace have no like-for-like retained API comparator. Average GCT balance, temperature, and Step Speed Loss in both units are dashes in every row. These six cells per lap are unavailable comparisons.

**Mass-normalized power.** Nine of the 12 reported lap/workout average/max W/kg values match a direct power divided by FIT profile-mass check at hundredth precision. Lap 3 average and max show 3.67 and 4.54 versus 3.66 and 4.53 from the FIT-based point calculation. Lap 4 average shows 3.57 versus 3.56. Allowing ±0.5 W for hypothetical underlying watt quantization makes all three compatible with the displayed rounding intervals, but the Connect denominator and unrounded power source remain unverified. All three are marked unresolved. Preserve absolute watts independently of mass-normalized power.

**Workout versus lap boundaries.** Start, first Record and timer start agree at 0 s. The last Record and terminal timer stop are at 2,553 s, 0.493 s after the fractional workout end. Every FIT Activity/Session/Lap summary timestamp still repeats the workout start. Display cumulative times agree with sums of durations, while the start of Lap 2 is 1.666 s after Lap 1's calculated end and the calculated end of Lap 5 is 1.678 s after the Session end (1.185 s after the terminal stop and last Record). No separate displayed lap start/end instants or mid-activity timer transition resolve these two observations. Keep D12's provisional workout rule of qualified UTC start plus explicit elapsed. Precise sample-to-lap assignment, pause interpretation and affected consumers remain gated.

## HR and power zones

Use the Session-indexed FIT `timeInZone` message. The FIT also has Lap- and Split-referenced zone messages with their own timing scope. A1's session profile records percent-max-HR and percent-FTP modes. For A1 the recorded FIT boundaries align with the displayed ranges, and a diagnostic previous-record re-binning at those thresholds reproduces all shown whole-second zone times. This is a reconciliation check for A1. The retained Personal API inventories have no comparable activity zone durations. The retained OpenAPI describes a heart-rate zone **configuration** route, which was outside the collection scope and does not establish per-activity zone measurements.

| Zone | Garmin HR range | HR display / FIT seconds | Garmin power range | Power display / FIT seconds |
| --- | --- | --- | --- | --- |
| 1 | 128–152 bpm | 41:22 (97%) / 2,482.163 | 274–337 W | 35:08 (82%) / 2,108.163 |
| 2 | 153–178 bpm | 0:00 (0%) / 0 | 338–379 W | 2:02 (4%) / 122.012 |
| 3 | 179–203 bpm | 0:00 (0%) / 0 | 380–421 W | 0:01 (0%) / 1.001 |
| 4 | 204–229 bpm | 0:00 (0%) / 0 | 422–484 W | 0:02 (0%) / 2.000 |
| 5 | ≥230 bpm | 0:00 (0%) / 0 | ≥485 W | 0:00 (0%) / 0 |

Each set of FIT zone durations totals 2,552.460 s, including 70.297 s below HR Zone 1 and 319.284 s below Power Zone 1. The five displayed zones omit the below-Zone-1 time. The FIT total is 0.047 s shorter than the Session timer. Using either total as the denominator, truncating each nonnegative percentage reproduces the transcript, including 82.59% → 82% and 4.78% → 4%. A1 does not identify the exact denominator. The Record diagnostic has an integral 2,553 s time basis and differs slightly from the FIT's subsecond durations. Preserve Garmin settings, bin durations and percentages as provider-specific observations, alongside Training Web's existing max/resting HR anchors, reserve/threshold settings and consumer-specific eligibility/gap rules.

## Display-only and unavailable measurements

- The **83 weighted intensity minutes** are a display-only combined value in this reconciliation. The visible components support 1 + 2 × 41 = 83. The API inventory establishes that moderate and vigorous fields appeared, with no retained numeric equivalents. No change to intensity-goal policy is implied.
- Estimated sweat loss, wind setting, primary-benefit label, Body Battery impact and the individual intensity values have candidate fields or flags in the A1 API inventory with values unretained. `workoutFeel` in FIT is a numeric score. The exact display label mapping for that score is unverified. The report classifies these comparisons as unavailable instead of inferring source values.
- The visible net fluid balance and net calorie balance have their own measurement definitions. Consumed amounts display missing. Recovery HR and a numeric Performance Condition summary were absent from the transcription, although it noted a Performance Condition chart without numeric points. These absent fields are outside the 205 counted comparisons.

## Gates and Phase 3B

| Gate | Previous position | Proposed status with this evidence | Remaining scope or action |
| --- | --- | --- | --- |
| G02 · core same-activity original/display parity | A1 originals passed, display pending. | **Recommend closure of A1 core display/original evidence** for the compared distance, workout clocks, HR, cadence, elevation, absolute power, dynamics, energy mapping and compatible supported summaries. | Owner to accept transcription provenance and explicitly bound unavailable or unresolved counterparts, including exact lap seams and W/kg. The release gate needs scope signoff and any required corroboration. |
| G03 · core activity clocks | A1 workout rule supported provisionally with exact lap boundaries open. | **A1 workout-clock reconciliation passes at display precision.** Preserve the provisional UTC start plus elapsed rule. Exact lap interval and pause acceptance remains open. | Require corroborating timing evidence before exact lap consumers or contract finalization. Gather paused and multisession examples. |
| G19 · metric definitions | Workout active-energy and optional metric semantics remained open. | **A1 Garmin-internal calorie mapping and running-dynamics units/precision supported.** A1 Garmin zone data can remain source-specific. | Validate the calorie mapping across activities and Apple Health active-energy definitions separately. Validate unit/population and zone setting behavior across supported cases. |
| G20 · consumer compatibility | Initial pure functions accepted A1 input with limits. | **Open.** Agreement with Connect is a sample input check. The existing app calculations were not rerun in this addendum. | Preserve Training Web's pace/GAP, zones, per-mile HR and drift, load, PR and prediction methodologies. Confirm legacy compatibility, eligibility and revision/override behavior under P10. Garmin load remains a separate provider metric. |
| G07/G08/G18 · class, recording and time/session scope | Representative validations pending. | **Open beyond the tested unpaused outdoor case.** | Add paused/Auto Pause, indoor/calibrated and long activities, real Smart Recording, multisession, corrections and other supported class/time cases. |

Phase 3B can use this addendum to bound the first outdoor-run contract and separate accepted A1 display evidence from unresolved lap, W/kg and provider-specific analytics. G01 accepted terms, relevant security/hosting and publication gates, and separate release approval remain in force. D05 (original retention), D15 (scheduled cadence) and D20 (outbound Garmin-derived Coach input) stay **DEFERRED**. No approved decision or conditional architecture contract was finalized.

**Recommended next step.** Record owner acceptance of the transcription and its bounded A1 scope in the Phase 3B decision package. Obtain the exact accepted Personal API terms and representative paused and multisession evidence before closing the affected production gates.

## Verification and scope

Ran private file permission checks, reference and source fingerprints, scoped FIT manifest/SDK integrity checks and offline aggregate decoding, a 205-cell classification check, lap/footer arithmetic, W/kg display-precision sensitivity, zone threshold/percentage and record re-binning checks, ground-contact aggregation checks, and final addendum/link/privacy/Git verification. Prior validation supplied the full API/manual FIT parity result. Screenshots, visual re-verification, live endpoints and application/native tests were outside this follow-up.

The only repository deliverable is `audits/garmin/GARMIN_DISPLAY_RECONCILIATION_2026-11-30.md`. The existing audits, approved design documents and private inputs were preserved. Agent choices for this reconciliation were one classification per displayed cell with duplicate footer values excluded, FIT-reported speed as the basis for displayed lap pace, nearest-display precision for most measures, percent truncation as a tested A1 zone hypothesis, and keeping watt-quantization-compatible W/kg differences unresolved. None is a production contract.

**Zero new Garmin Personal API requests or production mutations.** No production Firebase access, Firestore rule/index changes, source or dependency changes, MEA changes, provisioning, commits, pushes, PRs or deployments. Production implementation remains unauthorized.
