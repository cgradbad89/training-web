# Training Web — Garmin Personal API and FIT validation

**Date:** 2026-11-30 (America/New_York). **Work type:** isolated discovery / validation. **Overall result: PARTIAL.**

**Core feasibility established for one real outdoor run. Production implementation and cutover are not approved.** No production application, Garmin activity, Firestore, MEA configuration, scheduler, object-storage infrastructure, or deployment was changed.

Evidence labels: **O** official documentation; **L** live Personal API response; **F** decoded original FIT; **C** inspected current-main source; **S** offline synthetic fixture; **I** architectural inference; **P** owner decision required. Input compatibility does not establish cross-provider analytical equivalence. A successful HTTP response does not establish a populated measurement.

Activity **A1** is a report-local alias. Names, account/activity identifiers, exact activity times, device serial numbers, coordinates and detailed sensor streams are intentionally omitted. Private paths below identify local artifacts, not shared uploads.

# A. Executive assessment

Official Personal API authentication, activity discovery, detail retrieval, original download, ZIP validation and official SDK decoding succeeded. A1 provides the essential distance, timing, GPS, HR, cadence and elevation inputs for the existing outdoor-run calculations. Running power and most running dynamics are also populated.

The live budget ended at **40 attempts: 38 HTTP responses, comprising 36 HTTP 200 and two HTTP 204 responses, plus two pre-HTTP TLS failures.** There were three successful in-memory token exchanges. No throttling was intentionally induced. No further live requests are included in this report.

The principal findings that change or refine the discovery audit are:

1. **Token response is plain JWT text**, not a JSON access-token object. Successful tokens carried a 24-hour `exp − iat` interval. The official example confirms this contract.
2. **FIT content is stable across repeat downloads; ZIP bytes are not.** Revision tracking must use decompressed member checksums and normalized content, not the archive checksum alone.
3. **The live weight response contradicts the documented unit assumption.** The schema says kilograms; the range response has gram-scale magnitudes and `USER_SETTING` provenance. The physical unit is not independently confirmed. Do not apply the audit's direct kg-to-lb conversion or replace independent Apple weight acquisition until this is resolved.
4. **FIT summary timestamps are unsafe as end times in this sample.** Session, activity and lap `timestamp` values equal the session start, including in raw unscaled decoding. Record timestamps and timer events progress normally. Use the API UTC start plus explicit elapsed duration for the temporary end time; preserve the anomaly for manual-export/support comparison.
5. **Missing observations occur inside HTTP 200 objects.** Sleep endpoints returned placeholders, not measured nights; Pulse Ox arrays contained no actual SpO₂ readings despite nonempty environmental data; HRV returned 204. A1's zero anaerobic effect is an actual returned zero, distinct from those missing states.
6. **Existing pure calculations accept the normalized sample.** Final checks passed, but the Web mile-pace splitter deliberately does not generate per-mile HR, and native HR-drift computation was not run. Smart Recording, indoor/pause behavior and cross-provider parity remain sample gates.
7. **Cloud retention, third-party processing and AI-use permission remain architecture blockers.** Public personal-use guidance does not establish those permissions. No cloud/AI data pipeline was exercised.

**Phase 3 recommendation:** proceed with conditional owner decision planning and explicit unresolved gates. Do not treat this report as production implementation, publication, migration or cutover authorization.

# B. Validation environment and repository baseline

The original chat cwd `/Users/johnfolstrom/Documents/ChatGPT/Training Web` does not exist. This explains a reproducible `No such file or directory` when a process starts there. Commands work with `/bin/zsh`, `login=false`, and `/private/tmp` or the actual Desktop checkout. The alternative Node helper also failed to start; it was not needed after shell execution was restored.

The actual Training Web repository remains on `hub/glance-training-targets`, HEAD `c63bae2033bccfe01c637f40363794ae7156cb36`. Its stale local `main`/`origin/main` remains `82463d6b141df3408110a17d86261c0123d7a226`. GitHub current `main` was independently verified at **`89815ec6257e3ae17753ea2a6143db74663b3955`**, PR #104 reconciliation. The downloaded source archive root is `cgradbad89-training-web-89815ec`. Compatibility inspection/execution used that isolated snapshot, not the feature checkout. No branch, Git ref, index or worktree was switched, reset, fetched into, merged or overwritten.

MEA remains at `/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard`, branch `main`, HEAD `d25c4bb96c38fc5276402ce82813acfc1d732471`. Public GitHub and the connected GitHub file tool returned 404 for its remote; **remote-main freshness remains unverified**. Relevant native behavior was inspected locally and cross-checked against the discovery audit.

Reviewed instructions: latest-main `PRD.md`, `CLAUDE.md`, `PROMPT_RULES.md`, the supplied AGENTS instructions, and the local discovery audit, particularly D–L and P–Q. No additional applicable on-disk AGENTS file was found in the inspected Web ancestry/snapshot. The old feature checkout lacks `PROMPT_RULES.md`; the current-main snapshot supplies it. The user's isolated-validation restrictions govern this session: no application build, commit, PR or deployment is required or authorized.

Pre-existing untracked Web `audits/` and `docs/hub-discovery.md`, and MEA `Diagnostics/`, were preserved. Historical results of 4,564 passing / 62 skipped tests are reference history only; the application suite was not run here.

Private run workspace: `/Users/johnfolstrom/.local/share/garmin-validation/phase2-2026-11-30`. Credential source: `/Users/johnfolstrom/.config/training-web/garmin-api-key`. Both owner-provided directories were 0700; credential file 0600, owner UID 501 matching the process. The credential was opened with no symlink following and checked for owner/mode/type. Its value was read only into process memory. No token cache was written.

Execution environment: macOS 26.6.2 arm64; Node **26.7.0**; Python **3.13.15**, OpenSSL **3.6.3**. System Python 3.9.6 / LibreSSL 2.8.3 could reach documentation hosts but failed Personal API TLS negotiation. The newer Python succeeded with normal certificate verification; no TLS checks were disabled. Initial sandbox DNS failures were resolved with scoped execution/network permission.

Pinned dependencies/references:

- Official `@garmin/fitsdk` **21.222.0**, source commit `76389067bafab17e2b75b98332a75c20d7699ff5`; imported directly from the private snapshot. No npm lifecycle scripts, dev dependencies or repository dependencies were installed.
- SDK archive SHA-256: `d207d9244bcb5b1ffd20f913ac7255096eec4ff8d09a7ca6be2bc4652bff6299`.
- Official Python example commit `958ef5883ba3b74f1b27a5c00dafc4e96351e723`; used to review contract/endpoints. The private urllib harness avoids the example's default persistent token cache.
- ZIP extraction uses reviewed Python 3.13.15 standard-library `zipfile`, DEFLATE/stored members only. Node's zlib 1.2.12 generated gzip size observations. No extra ZIP package was required.
- `DEPENDENCIES.json` records the exact pins. SDK ESM execution is verified on Node 26; the previously identified production Node 24 target was **not executed**, and remains a hosting validation gate.

# C. Authentication and API results

Current [official authentication guidance](https://developer.garmin.com/gc-developer-program/personal/personal-api/) and [official client](https://github.com/garmin/connect-personal-api-python/blob/958ef5883ba3b74f1b27a5c00dafc4e96351e723/src/garmin_personal_api/auth.py) were reviewed before sending the key. **O/L**

Contract exercised: `POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token`, `Authorization: ApiKey …`; resources use `Authorization: Bearer …`. The token body was UTF-8 JWT text. No credential appeared in URLs, command arguments, source literals, inventories or output. Redirects were disabled for authenticated requests.

Three successful exchanges were necessary across separate short-lived processes; tokens remained in memory only. First-token reuse authorized seven resource GETs. A controlled second exchange returned a different token and successfully repeated the activity-type request. The third exchange supported the final bounded reconciliation reads. Token expiration/renewal failure behavior was exercised with offline fixtures, not by expiring/revoking a real credential.

The decoded JWT timing claims indicated `exp − iat = 86,400` seconds, with approximately 86,400 seconds remaining at issue. JWT parsing was for expiry scheduling only; no local signature-verification claim is made. Garmin resource authorization is the live evidence of token acceptance. Claim names, not identifying claim values or tokens, were retained.

[Garmin's FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/) documents 30/90/180-day or one-year key expiry choices, tokens bounded by 24 hours/key expiry, no refresh token, and key deletion invalidating associated access. The owner's selected key expiration was not separately inspected. Real key revocation and invalid-key/401/403 tests were not performed; fixture results must not be represented as observed Garmin responses. **O/S**

All successful API requests went to the documented `.com` host. No unofficial login, account-cookie extraction or access-control bypass was used. No rate-limit or Retry-After header was observed on ordinary responses; absence of headers is not an unlimited-use permission.

# D. Actual endpoint and response-field inventory

The current published schema still has **28 GET paths**. Compact JSON SHA-256 is `ff3ffc1cd615ca594814d7fa52aa24aae4987d1b068860c3334d0d5019b005dd`, matching the discovery audit. The official [Swagger](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/) and client examples were checked for path/parameter names. Nutrition, menstrual-cycle, hydration, profile settings and unrelated account endpoints were not requested. **O/L**

The following are actual calls, not documentation-only claims. Date ranges are local calendar dates. All wellness range reads were bounded to November 29–30; discovery was bounded to November 24–30, with an overlapping November 25–30 search. Detail/file reconciliation stayed on A1.

| Endpoint pattern | HTTP responses | Status | Observed result |
| --- | --- | --- | --- |
| POST token | 3 | 200 ×3 | JWT text; separate first TLS failure also counted in budget |
| GET /activity-service/activity/activityTypes/simple | 2 | 200 | Type hierarchy populated, stable across token renewal |
| GET /activitylist-service/activities/search/activities | 4 | 200 | One activity, empty offset-2 page, overlapping/repeated ID stable |
| GET /activity-service/activity/{activityId} | 2 | 200 | A1 summaryDTO, metadataDTO, timezone and split categories |
| GET /activity-service/activity/{activityId}/workouts | 1 | 200 | Empty array; no associated structured workout |
| GET /download-service/files/activity/{activityId} | 2 | 200 | ZIP; one original FIT each; same FIT hash |
| GET /usersummary-service/usersummary/daily | 3 | 200 | Today populated; yesterday placeholder; today rechecked |
| GET /usersummary-service/v2/dailysummaries | 2 | 200 | One Garmin row for the two-day window |
| GET /usersummary-service/stats/steps/daily/{start}/{end} | 1 | 200 | One populated daily row |
| GET /usersummary-service/stats/stress/daily/{start}/{end} | 1 | 200 | One populated daily row |
| GET /wellness-service/wellness/dailyHeartRate | 3 | 200 | Today populated, yesterday absent; today rechecked |
| GET /sleep-service/sleep/dailySleep | 2 | 200 | Both days lack measured sleep; today has next-sleep-need metadata |
| GET /sleep-service/sleep/dailySleepSummariesByDate | 1 | 200 | One placeholder-like DTO; measured sleep/calendarDate null |
| GET /hrv-service/hrv/{calendarDate} | 1 | 204 | No observation |
| GET /hrv-service/hrv/daily/{from}/{to} | 1 | 204 | No observations |
| GET /wellness-service/wellness/bodyBattery/reports/daily | 1 | 200 | Two DTOs; yesterday empty/null measurement values, today populated |
| GET /metrics-service/metrics/maxmet/daily/{start}/{end} | 2 | 200 | One generic RUNNING/GENERIC VO₂ entry; cycling null |
| GET /weight-service/weight/all/{start}/{end} | 1 | 200 | Three entries with weight/BMI; not proof of three scale measurements |
| GET /weight-service/weight/range/{start}/{end} | 2 | 200 | One daily summary; latest source USER_SETTING; unit mismatch unresolved |
| GET /fitnessage-service/fitnessage/v2/{calendarDate} | 1 | 200 | Fitness age and components populated; fullHistoryScan=false |
| GET /wellness-service/wellness/daily/spo2acclimation/{calendarDate} | 2 | 200 | Environmental data populated; actual SpO₂ values null |

The table counts **38 received responses**. Add the failed token TLS attempt and credential-free root-host TLS diagnostic to reach **40 attempted Personal API-host requests**. Reference-document/GitHub/package-metadata reads are separate, contain no Garmin credential and are not Personal API resource calls.

Sanitized recursive inventories in `inventories/*.json` retain field paths, observed JSON types, null counts, numeric-zero counts and array lengths. Complete personal JSON response bodies were not saved. Array leaf-state summaries alone can describe the last element; use the recursive count inventory for multi-row missingness. Only minimal normalized workout/daily fixtures needed for local validation and original FIT/ZIP artifacts were retained privately.

Principal live field inventory:

| Actual path / group | Observed type | Units / interpretation | Population / provenance |
| --- | --- | --- | --- |
| activityId | number/integer-like | Stable provider identifier; namespace externally | Repeated search/detail identity agrees; value omitted |
| activityTypeDTO.typeKey, parentTypeId | string, number | running; hierarchy via type endpoint | Populated; not a complete subtype test |
| timeZoneUnitDTO.timeZone | string | IANA zone America/New_York | Populated; source-local date contract |
| summaryDTO.startTimeGMT / startTimeLocal | unqualified ISO strings | GMT field is UTC by contract, local field is wall clock | Populated; append UTC qualification only to GMT fields |
| summaryDTO.distance | number | meters | Populated; FIT session equal |
| duration / movingDuration / elapsedDuration | numbers | seconds; retain separate clocks | All populated; timer=elapsed here, moving shorter |
| averageSpeed / averageMovingSpeed | numbers | m/s | Populated; separately computed pace uses selected clock/distance |
| averageHR / maxHR | numbers | bpm | Populated and equal FIT session |
| calories / bmrCalories | numbers | kcal | Both populated; activity-calorie semantic parity with Apple active energy pending |
| averageRunCadence / maxRunCadence | numbers | steps/min | Populated; API summary average matches twice FIT cycles/min with fraction |
| elevationGain / elevationLoss | numbers | meters | Populated; retain device estimate separately from route recalculation |
| averagePower / maxPower | numbers | watts | Populated; independent of app TRIMP |
| strideLength / verticalOscillation / verticalRatio | numbers | cm / cm / percentage | Populated; FIT step length and oscillation are scaled millimeters |
| groundContactTime | absent at top-level summary here | ms when present | Observed in running split summaries and FIT stanceTime instead |
| trainingEffect / anaerobicTrainingEffect / activityTrainingLoad | numbers | Garmin proprietary scales | Populated; anaerobic value is actual zero |
| metadataDTO.lastUpdateDate | unqualified ISO string | UTC by schema; source-update timestamp | Populated; stable on recheck; live correction not induced |
| metadataDTO.isOriginal / manufacturer / manualActivity | boolean / string / boolean | Original Garmin recorded activity flags | true / GARMIN / false |
| splitSummaries | array of objects | Category aggregates, not lap array | Three: INTERVAL_ACTIVE, RWD_STAND, RWD_RUN |
| daily V1 totalSteps / V2 movement.steps.value | numbers | daily steps | Today populated and equal across V1/V2 |
| V1 activeKilocalories / V2 calories.burnedActive | numbers | daily active kcal | Populated; equal on paired recheck |
| V1 bmrKilocalories / V2 burnedResting; total | numbers | resting/total kcal | Active + resting equals total in both rechecked responses |
| moderateIntensityMinutes, vigorousIntensityMinutes / V2 intensityMinutes | numbers | separate daily minutes; goal weekly | Populated today; not Apple Exercise Time |
| restingHeartRate / V2 heartRate.restingValue | numbers | Garmin resting bpm | Today populated and equal; not a calibrated Apple replacement |
| heartRateValues / descriptors | array of [timestamp, bpm] / objects | Epoch-ms timestamp, positive bpm or null | 88 rows: 86 positive HR, two null; median gap 120s, maximum 3480s |
| sleepTimeSeconds / napTimeSeconds / awakeSleepSeconds / sleep times | null in observed DTOs | Documented seconds and ambiguous string/ms timestamp wording | No measured sleep; timestamp contract cannot be empirically resolved yet |
| nextSleepNeed | object | Prospective sleep-need metadata | Present; not measured sleep or a sleep score |
| bodyBattery charged/drained/valuesArray | number-or-null / array | Garmin 0–100 scale; descriptor-defined columns | Only today populated; partial array missingness preserved |
| stress summary / respiration fields | numbers | Garmin stress scale / breaths/min | Today populated; no raw respiration series endpoint exercised |
| generic.vo2MaxPreciseValue / vo2MaxValue / sport | number / number / string | VO₂ estimate; RUNNING/GENERIC | One populated entry; do not treat cycling null as zero |
| weight / bmi / latestWeight.sourceType | numbers / string | Weight unit disputed; BMI numeric; USER_SETTING | Populated fields, not verified scale provenance |
| SpO₂ scalar fields and spO2Level column | null | Percent if measured; environment altitude is separate | No actual SpO₂ measurement; five rows all lack SpO₂ values |
| fitnessAge / achievableFitnessAge / components | numbers / object | Garmin calculated context | Populated; no personal values retained in report |

Search-versus-detail distance differed by **0.0001953125 m**, timer/elapsed by **0.0000800781 s**, and moving duration by **0.0000136719 s**. Speed, HR and calories agreed. These are representation/rounding differences, not evidence of a source correction. Do not use naive exact equality across endpoint DTOs as a revision detector. **L/I**

# E. Representative activity test results

A1 is a recorded outdoor running activity, supported by valid full-route GPS, `running/generic` FIT sport, Garmin Forerunner 265 product metadata and local sensor entries. Effort classification such as “easy” was not independently confirmed from the owner's training intent.

| Measurement | A1 result | Evidence / limit |
| --- | --- | --- |
| Distance | 6,544.7 m / approximately 4.0667 mi | API detail = FIT session |
| Timer / elapsed | 2,552.507 s / 2,552.507 s | Both explicit; no substantial pause sample |
| Moving duration | 2,546.739 s | 5.768 s shorter than timer; Garmin movement classification |
| Average speed / computed timer pace | 2.564 m/s / approximately 627.66 s per mile | API speed rounded; independent timer/distance conversion |
| Average / max HR | 139 / 145 bpm | API = FIT; full record HR population |
| API calories / BMR component | 496 / 62 kcal | Do not silently infer Apple workout-active parity |
| Average cadence | 158.90625 steps/min | FIT 79 + 0.453125 cycles/min, doubled once |
| Elevation gain / loss | 37 / 41 m | Device/API estimates |
| Average / max running power | 295 / 471 W | API and FIT populated |
| Training Effect / anaerobic effect / activity load | approximately 3.1 / 0 / 73.2815 | Garmin proprietary; not Training Web load |
| Record coverage | 2,554 records; 2,554 GPS; 2,554 HR | Consecutive 1s intervals; no fabricated points |
| Laps / events / sessions | 5 / 3 / 1 | Device laps differ from API category aggregates |
| Associated structured workout | Empty API array; no FIT workout/workoutStep messages | Successful request, scenario not demonstrated |
| Sensor evidence | Forerunner 265 large; firmware 29.52; local WHR/GPS/barometer | No external ANT HR sensor observed; sensor provenance is not a chest-strap comparison |

| Required scenario | Result | Remaining evidence |
| --- | --- | --- |
| Easy outdoor run | PARTIAL: core outdoor run validated | Owner effort label not verified; A1 is not all run types |
| Long outdoor run | PENDING | Actual long-file coverage, bounded resource behavior and runtime |
| Interval / tempo | PENDING | Structured work/recovery/laps; category INTERVAL_ACTIVE alone does not prove intervals |
| Treadmill | PENDING live; synthetic no-GPS HR path passed | Recorded/calibrated distance and independent HR on real export |
| Paused outdoor run | PENDING | Real pause/restart events and all clock policies |
| Strength | PENDING | Type, HR and set messages |
| HIIT / Orangetheory | PENDING | HR dynamics and existing activity load-factor classification |
| Pilates / yoga | PENDING | Non-run/no-GPS semantics |
| Walking | PENDING | Type/subtype and movement measurements |
| Existing manual Garmin activity | PENDING | Absent original-file behavior; none created for testing |
| Smart vs Every Second | PARTIAL | Observed 1s export; six-second thinning is synthetic, not actual Smart Recording |
| Wrist vs chest HR | PENDING comparison | Local WHR present; chest sample absent |
| Edited/calibrated treadmill | PENDING | No live editing authorized or performed |
| Midnight / travel / timezone / multisession | PENDING | Only same-zone single-session sample observed |

# F. FIT message and field coverage

Download 1 returned HTTP 200, `application/x-zip-compressed`, **87,217 bytes**, one ZIP member. The member compressed payload was **87,055 bytes**; decompressed FIT was **200,816 bytes**. Expansion ratio approximately 2.31×. ZIP CRC verification succeeded. Member paths were never trusted as output paths; generated aliases were used.

FIT: 14-byte header, `.FIT` signature, 200,800-byte data section plus two-byte file CRC. Exact file-size formula matched. Official SDK `isFIT()` and `checkIntegrity()` passed; the header CRC was separately verified. Decode returned **zero errors**; 40 message definitions and zero developer-field descriptions were observed. There was no separate decoder warning collection; no unexplained integrity failure was accepted.

A1 FIT SHA-256: `85d0147165fbe66a37e06c05e345833036105795f735d63a9816c8ea271159f9`. Activity association is established by the requested ID's download response, matching FIT/API start, distance, clocks, HR, cadence and power, plus product/sport metadata. No account/activity ID is printed here.

Bounded extraction: HTTP response ≤16 MiB; ≤8 members; ≤64 MiB combined uncompressed; ≤32 MiB/member; compression ratio ≤200; only unencrypted regular `.fit` members using stored/DEFLATE. Absolute/traversal/Windows/drive paths, duplicate names, symlinks, unexpected extensions/methods and CRC failures are rejected. Record cap 200,000 is checked after decode. This POC is not a hardened streaming parser: production still needs a worker memory/time boundary and pre-publication validation; the post-decode record cap alone is not an allocation bound.

Decoded message inventory (unknown numeric message types retained with `includeUnknownData=true`):

| FIT message group | Count |
| --- | --- |
| 22 | 7 |
| 79 | 1 |
| 113 | 4 |
| 140 | 1 |
| 141 | 1 |
| 233 | 2592 |
| 288 | 2 |
| 325 | 293 |
| 326 | 44 |
| 327 | 4 |
| 394 | 1 |
| 499 | 1 |
| fileIdMesgs | 1 |
| fileCreatorMesgs | 1 |
| activityMesgs | 1 |
| sessionMesgs | 1 |
| timeInZoneMesgs | 10 |
| lapMesgs | 5 |
| splitMesgs | 4 |
| splitSummaryMesgs | 4 |
| timestampCorrelationMesgs | 1 |
| eventMesgs | 3 |
| deviceInfoMesgs | 14 |
| deviceSettingsMesgs | 1 |
| userProfileMesgs | 1 |
| sportMesgs | 1 |
| trainingSettingsMesgs | 1 |
| zonesTargetMesgs | 1 |
| recordMesgs | 2554 |
| gpsMetadataMesgs | 2592 |
| batteryMesgs | 6 |

No `workout`, `workoutStep`, strength-set, developer-data-ID or field-description messages were observed. Unknown fields also exist inside known messages; their presence is not evidence of a named proprietary Garmin metric. The original is retained privately for future permitted decoding. GPS metadata messages are separate from the 2,554 normalized record samples and were not duplicated into the route fixture.

Record field availability:

| Field | Populated records / 2,554 | Normalization / unit evidence |
| --- | --- | --- |
| timestamp | 2554 | SDK Date → UTC ISO; 2,553 consecutive one-second intervals |
| positionLat / positionLong | 2554 | SDK retains semicircles; ×180/2^31 once → degrees |
| distance | 2554 | SDK already scales to meters; keep cumulative device distance |
| enhancedSpeed / enhancedAltitude | 2554 | SDK already produces m/s and meters; no second scaling |
| heartRate | 2554 | Positive bpm; no HR messages were needed to fabricate coverage |
| cadence + fractionalCadence | 2554 | Cycles/min plus fraction; ×2 for this verified running export |
| power | 2554 | watts |
| stepLength | 2546 | SDK millimeters → meters /1000; API summary centimeters differs by unit |
| stanceTime | 2546 | SDK milliseconds; ground contact |
| verticalOscillation | 2546 | SDK millimeters; API summary centimeters ×10 for comparison |
| verticalRatio | 2546 | SDK percent; do not divide again |
| temperature | 0 | Absent; no zero fabricated |

Raw/scaled comparisons directly verified distance /100, enhanced altitude /5 −500, enhanced speed /1000, step length /10 and stance time /10, followed only by explicit target-unit conversion. FIT profile scale metadata is not an instruction to scale decoded values again. Session/API cadence and dynamics agreed within float rounding. **F/S**

**Timing anomaly:** session/activity/all five lap summary `timestamp` values equal the session start in both scaled and raw decoding. Timer events show start at offset 0 and stopAll at 2,553s; a separate marker at 360s has no claimed proprietary interpretation. The last record is at 2,553s, 0.493s beyond the API fractional elapsed duration. Lap `startTime` offsets progress normally, while summary `timestamp` does not. Fractional lap durations and integer timestamp boundaries also need explicit tolerance. The temporary workout uses API start + elapsed for endDate. The raw cause of summary timestamps remains unresolved; do not label all FIT clocks equivalent or reinterpret summary timestamp as a proven endpoint. **F/L/I**

# G. API versus manual export comparison

| Source | Status | Comparison |
| --- | --- | --- |
| Garmin Connect displayed summary | PENDING | No authenticated displayed summary or owner-provided display evidence was available |
| Personal API detail | VERIFIED | Summary, clocks, units and metadata inventoried |
| Personal API original FIT | VERIFIED | CRC/size/signature and official decode passed; essential summary measurements agree |
| Manually exported original FIT | PENDING | No manual original was supplied in the inspected private workspace |
| Repeat API ZIP | DIFFERENT bytes | The two archive checksums differ |
| Repeat API FIT member | IDENTICAL bytes | Same decompressed FIT SHA-256 |

API FIT and detail agree on session distance, timer/elapsed, average/max HR, cadence and power; speed/dynamics match within rounding. The full decoded field inventories establish actual content, not parity with an unavailable manual file. ZIP-wrapper differences are already live evidence that archive hashes alone are unsuitable for source revisions. Byte-for-byte and semantic equivalence with a manual original remain untested; proprietary-field retention and the summary timestamp anomaly are specific comparison targets.

# H. Existing workout field compatibility matrix

Temporary fixtures exist only under the private run's `normalized/`. Canonical TypeScript interfaces and production documents were not edited. Logical `syncedAt` was supplied only in a transient in-memory calculation projection; it is absent from the persisted normalized workout fixture. No Garmin workout was published.

| Existing contract | A1 compatibility | Normalization / remaining work |
| --- | --- | --- |
| workoutId / associations | Input-compatible; new provider identity required | Namespace new Garmin IDs; preserve existing workout IDs, plans, races, overrides and shoes |
| sourceName / sourceBundle / entrySource | Garmin provenance available | Do not invent an Apple source bundle or mark imported Garmin data as manual |
| activityType / displayType / isRunLike | Running sample compatible | Versioned hierarchy mapping; non-run subtypes pending |
| startDate / endDate | Compatible using explicit contract | UTC from GMT-qualified interpretation; end=start+elapsed; retain timezone and separate clocks |
| durationSeconds | Timer-compatible for A1 | Timer=elapsed here; paused/indoor policy still requires samples and D12 approval |
| distanceMeters / distanceMiles | Compatible | Device meters /1609.344; preserve raw route distance and owner overrides |
| avgPaceSecPerMile / avgSpeedMPS | Compatible | Selected timer/distance basis; avoid treating Garmin moving pace as timer pace |
| calories | Available, definition parity pending | Keep BMR/total/active distinctions; no unsupported subtraction |
| avgHeartRate / cadenceSPM / elevationGainM | Compatible | bpm / verified steps per minute / device meters |
| hasRoute / routePointCount / routeComplete | Geometry available; adapter responsibility | 2,554 points; publication completeness must be distinct from sensor coverage |
| RoutePoint index/lat/lng/timestamp/speed/hr/altitude | Complete A1 input contract | All available; do not send absent indoor GPS through zero-coordinate defaults |
| Device cumulative distance / pause events | Available outside legacy RoutePoint | Preserve as separate channels; current GPS-derived algorithms stay unchanged |
| hasHRStream / chunks t,hr | Compatible inputs | 2,554 samples; t=epoch seconds in temporary HR adapter |
| mileSplits avgBpm / sampleCount | Input contract only | Native HK pipeline computes these; Web pace splitter leaves avgBpm unset |
| hrDriftPct | Inputs present; method execution pending | Native HK first/second-half statistics not isolated/executed |
| trainingLoadV2 / method / basis | Pure computation compatible | App load 66 using synthetic anchors; preserve formula and coverage/basis version |
| bestEfforts / PRs / GAP / zones | Pure computation compatible | Sampling, GPS integration and thresholds still affect results |
| route/cache revision fields | Counts insufficient for all corrections | Add content/normalizer revision basis before publication |
| syncedAt / importedAt / sourceUpdatedAt | No safe persisted substitution | Do not advance MEA shared workout watermark; separate provider timestamps/cursor |
| Legacy efficiency / manual notes / exclusions | Preserve owner/history | No Garmin overwrite or recalculation authorized |

# I. Daily health compatibility matrix

The two-date range is an initial observation window, not two complete days of wearable coverage. Today is partial and yesterday mostly absent. Live V1/V2 steps, resting HR, active calories and moderate/vigorous minutes agreed on recheck; active + resting equaled total calories. No changed normalized daily field was observed during the short reconciliation interval. This does not establish daily correction reliability.

| Existing metric | Actual evidence / definition | Source recommendation |
| --- | --- | --- |
| steps | Today populated in V1/V2/range; yesterday unavailable | Provisionally replace with Garmin after explicit ownership/date cutover |
| move_calories | Daily active kcal explicit, separate from resting/total | Provisionally Garmin active calories; parallel definition check; never sum duplicate Apple/Garmin totals |
| exercise_mins | Moderate and vigorous minutes populated; weighted=M+2V, unweighted=M+V derivable | Introduce separately defined Garmin intensity metric; preserve Apple history and goals |
| stand_hours | No equivalent documented in reviewed Personal interface | Preserve historical only on Garmin-owned dates, or retain independent Apple if owner chooses; no fabricated equivalent |
| sleep_total_hours | Main sleep excludes naps in schema; observed sleep/nap fields null | Continue parallel validation; seconds/3600 only after real observation |
| sleep_awake_mins | awakeSleepSeconds documented, null in sample | Continue parallel validation; seconds/60 with explicit window definition |
| sleep_start / sleep_end | Documented GMT/local string fields describe milliseconds inconsistently; actual values null | Defer timestamp normalization until populated evidence; do not assume epoch-ms or parse local as UTC |
| resting_hr | Today daily Garmin RHR populated; V1/V2/HR endpoints | Parallel validation and source-tagged Garmin series; no methodological continuity claim |
| vo2_max | RUNNING/GENERIC precise/rounded values populated; cycling null | Separate source/sport-qualified series; model corroboration pending |
| weight_lbs | Raw values populated; schema kg vs gram-scale magnitude; USER_SETTING latest source | Retain independent Apple acquisition; block automatic conversion/replacement until reference/source check |
| bmi | Raw BMI populated; USER_SETTING weight provenance | Retain Apple initially; Garmin as source-qualified observation only after ownership decision |
| brush_count | No equivalent in reviewed contract | Retain selective independent MEA / Apple dental sync |
| brush_avg_duration_mins | No equivalent in reviewed contract | Retain selective independent MEA / Apple dental sync |
| hourlyHeartRate | 88 daily rows, 86 positive HR, median gap 120s; no sedentary flags | Introduce separate Garmin daily/all-day HR aggregation if approved; not an Apple sedentary-HR replacement |

**Missingness contract:** record measurement state separately from value: measured zero, unavailable observation, unsupported metric, pending observation, and failed request. Today's zero sleep-related daily-summary counters are returned counters, but null measured sleep in the sleep endpoint means no verified night; do not turn them into “0 hours slept.” HRV 204 is unavailable/pending, not zero. Yesterday's false includes-data flags and null measurements are not zero activity. Weight profile values are not automatically measured weigh-ins.

**Intensity definition:** preserve M and V separately; weighted credit M+2V differs from unweighted M+V, recorded activity duration (42.54 minutes here) and Apple Exercise Time. The V2 intensity goal is explicitly weekly. Any daily ring target/wording requires an owner-approved definition; no value was written into `exercise_mins`. **O/L/P**

# J. New Garmin metric availability

| Metric | Classification | Evidence / limit |
| --- | --- | --- |
| Overnight HRV | Documented but not observed; requires additional samples | Both dedicated endpoints 204 |
| HRV baseline / status | Documented but not observed | No populated overnight HRV DTO |
| Sleep score / stages | Documented but not observed | Measured sleep and score/stage fields not populated |
| Sleep consistency | Requires additional samples | No measured-night sequence; no computed trend claimed |
| Body Battery | Live verified and populated for current partial day | Daily report and daily summaries; yesterday missing |
| Stress | Live verified and populated | Daily summary and stress-range row |
| Respiration | Live verified and populated | Daily waking/min/max/latest fields; breaths/min by schema |
| Resting-HR trend | Live current value; requires additional samples for trend | No validated multi-day trend |
| Running power | Live verified and populated | All 2,554 records; API/FIT summary agree |
| Step/stride length | Live verified but conditionally populated | 2,546 records; API cm vs FIT mm verified |
| Ground contact time | Live verified but conditionally populated | FIT stanceTime and split summaries; top-level API summary field absent |
| Vertical oscillation / ratio | Live verified but conditionally populated | 2,546 records; appropriate profile scaling |
| Lap-level measurements | Live verified and populated | Five FIT laps; end timestamp anomaly remains |
| Training Effect / activity training load | Live verified and populated | Garmin proprietary values; not app TRIMP/CTL |
| Lactate threshold | Documented but not observed | No populated HR/speed threshold field in A1 |
| Performance Condition | Not established by reviewed official interface/decoded named fields | Unknown fields or marker events cannot establish it |
| Training Readiness / Training Status | Not documented in reviewed official Personal interface | No verified named endpoint/field; no promise from watch UI |
| Recovery Time | Not documented in reviewed official Personal interface | Not equivalent to recovery HR or sleep need |
| Acute Load / Load Ratio / Load Focus | Not documented in reviewed official Personal interface | Activity load is a distinct measurement |
| Garmin race predictions | Not documented in reviewed official Personal interface | Training Web forecasts remain independently calculated |
| Fitness age | Live verified and populated | Additional context only; no values copied into report |
| Pulse Ox | Live endpoint verified but conditionally unpopulated | All five SpO₂ array values null; environmental column populated |
| Temperature / strength sets / developer fields | Requires additional samples | Not present in A1 named records/messages |

“Not documented” here is scoped to the reviewed official contract, not proof that a capability can never exist. None of the proprietary metrics is required to replace or recalibrate Training Web's existing models.

# K. Existing analytical compatibility

The private loader removed TypeScript syntax from unchanged main-snapshot modules and resolved source aliases. Empty type-only imports were removed to avoid executing their service modules. Firebase and service-module imports were blocked. **39 source modules** participated; no production initialization, HTTP server, Firebase read or background runner was executed. The imported file list is in `compatibility-evidence.json`.

**29 final compatibility/unit assertions passed.** Early harness attempts exposed Node 26's strip-only loader and two incorrect test assumptions: the pace-zone result field is `secondsInZone`, and the Web pace splitter intentionally does not populate `avgBpm`. Those harness assumptions were corrected after inspecting the source. These are not newly discovered production defects, and no application code was changed.

Settings used for offline exercises were explicitly synthetic: max HR 185, resting HR 60, threshold pace 600 s/mi. No owner settings were read from Firestore. Computed numbers below are input-compatibility evidence, not a personalized recalibration or an Apple/Garmin parity result.

| Calculation / consumer | Verification | Limit / implication |
| --- | --- | --- |
| Run and workout classification | Executed run gate and non-run exclusion | Only A1 live type; subtype mapping pending |
| Effective workout projection | Executed existing applyOverride with synthetic distance override | No persisted overrides touched; exclusions require canonical resolver in implementation |
| Average pace | Executed existing speed/miles helpers | Timer/distance basis, approximately 627.66 s/mi |
| Mile pace splits | Executed unchanged computeMileSplits | Four full miles plus partial; device-distance anchoring retained |
| Per-mile HR | Input-contract assessment only | Web helper leaves avgBpm unset; native HK boundary/sample-mean pipeline not executed |
| HR drift | Input-contract assessment only | Native midpoint uses start + active duration/2 and HK first/second-half statistics; pause weighting still unresolved |
| Training Load V2 | Executed | Average-HR load 66 at synthetic anchors |
| Streamed Banister TRIMP | Executed | Streamed load 66, HR coverage 1.0; 10s interval cap unchanged |
| HR / pace zones | Executed | 2,553 HR-zone seconds; 2,547 pace-zone seconds; different eligibility/clock basis visible |
| GAP | Executed | Approximately 627.66 s/mi; scaled elevation accepted; fixed-point smoothing unchanged |
| Best efforts | Executed | 1mi ~599.57s and 5km ~1,927.94s; longer distances null |
| Personal records | Executed existing year/run gate | No production record was written; single sample cannot validate historical PR rankings |
| Plan matching | Executed synthetic same-local-day plan match | No real plan/race association was queried or changed |
| HR target | Executed synthetic cap evaluation | Numeric average accepted; no owner target claim |
| Shoe eligibility | Executed current-main outdoor/date/distance rule | No assignment service or persistence; preserve manual/null/retired-shoe precedence |
| CTL / ATL / TSB inputs | Executed existing daily-load and EWMA helpers | One-day fixture only; no fitness/convergence claim |
| Aggregate freshness | Executed summary revision change | Distance correction changes revision; stream-only equal-count changes remain outside summary-only basis |
| Race prediction evidence | Contract/source and dependency inspection | One ordinary run lacks required longitudinal/race evidence; no accuracy or model promotion claim |
| AI Coach context | Built existing context locally from normalized summary | No outbound AI request or approval for Garmin-derived third-party processing implied |

Irregular recording remains material. Six-second synthetic thinning reduced 2,554 route points to 426, retained streamed load 66 here, and changed best-effort results to approximately 606.24s/mile and 1,949.27s/5km. These differences are synthetic sampling effects, not a new formula. The existing best-effort plausibility rule flags point counts below **0.5 points/sec** for durations ≥120s; the thinned sample triggered it. Bounded retries do not make sparse data one-second data.

The load integrator caps intervals at 10s; HR-target time-above logic excludes gaps over 30s; zone/moving-time/GAP paths have different policies. Fixed-point elevation smoothing covers a different time/distance extent at different sample densities. Actual Smart Recording, pause and chest-strap samples are still required. Do not densify or invent observations to satisfy current thresholds.

A1 raw GPS-integrated distance was approximately **6,591.575 m**, **0.7162% above** the 6,544.7m recorded device total. Existing mile splits anchor to authoritative distance when coverage is sufficient; best-effort logic uses its existing GPS distance basis. Device and GPS-derived calculations therefore need not numerically agree. Preserve both bases and the formulas; do not silently rewrite distance methodology.

# L. Measured storage and parser performance

These are **single interoperability-run operational observations on this Mac**, not comparative SDK benchmarks or production capacity guarantees. See licensing restrictions in O. Decoder time excludes download/ZIP extraction; normalization time excludes later JSON/gzip serialization. Whole-process maximum RSS includes SDK loading, message inventory, normalization and local validation allocations.

| A1 actual observation | Value |
| --- | --- |
| Original download / member FIT | 87,217 / 200,816 bytes |
| Record / GPS / HR counts | 2,554 / 2,554 / 2,554 |
| Laps / events / sessions | 5 / 3 / 1 |
| Normalized rich-stream JSON | 843,022 bytes |
| Gzip rich-stream JSON (level 9) | 91,369 bytes |
| Legacy-shaped route JSON / HR JSON | 387,766 / 66,391 bytes |
| Normalized minimum workout JSON | 598 bytes |
| Integrity / decode / normalization elapsed | 3.833 / 23.348 / 4.720 ms |
| Process RSS before / after | 65,470,464 / 115,392,512 bytes |
| Whole-process max RSS | 112,688 KiB (~110.05 MiB) |
| Heap used before / after | 7,955,544 / 33,025,688 bytes |

| Chunk size | Chunks/activity | Largest JSON chunk | Combined chunk JSON |
| --- | --- | --- | --- |
| 100 | 26 | 33352 bytes | 843765 bytes |
| 250 | 11 | 83042 bytes | 843330 bytes |
| 500 | 6 | 165824 bytes | 843189 bytes |

Firestore's documented document cap is **1 MiB**. JSON byte observations are payload proxies, not actual Firestore serialized document/index billing sizes. Field names, document paths, timestamps, metadata and indexes change storage. Never pack a whole arbitrary-length activity into one document merely because A1 fits. Apply both a sample cap and a conservative encoded-byte cap; **250 samples / 256 KiB** is a provisional candidate, not an approved schema. All three tested chunk sizes were comfortably below that candidate byte cap for this sample. No Firestore serialization/write or deployed index inspection was performed. [Firestore limits](https://firebase.google.com/docs/firestore/quotas), [storage sizing](https://firebase.google.com/docs/firestore/storage-size). **O/F/I**

The following annual figures extrapolate A1 at 5 and 10 workouts/week (260/520 workouts/year). They are not measurements of the owner's annual mix. Reads assume one complete detail read per workout; writes assume one initial publication. Corrections, repeated viewing, listeners, retries, reconciliation, summaries and indexes add operations.

| Strategy / annual item | 5/week | 10/week |
| --- | --- | --- |
| A: one document per GPS point: reads OR writes | 664,040 | 1,328,080 |
| A: independent 500-sample HR chunks, additional reads OR writes | 1,560 | 3,120 |
| B: rich stream in 100-sample chunks: reads OR writes | 6,760 | 13,520 |
| B: 250-sample chunks: reads OR writes | 2,860 | 5,720 |
| B: 500-sample chunks: reads OR writes | 1,560 | 3,120 |
| C/D: original + stream object PUTs, one each | 520 | 1,040 |
| D: summary + manifest document writes, one each | 520 | 1,040 |
| Original ZIP retention, decimal MB | 22.68 | 45.35 |
| Decompressed FIT retention, decimal MB | 52.21 | 104.42 |
| Normalized gzip streams, decimal MB | 23.76 | 47.51 |
| FIT + gzip normalized retention, decimal MB | 75.97 | 151.94 |
| ZIP + gzip normalized retention, decimal MB | 46.43 | 92.86 |
| Uncompressed rich-stream JSON, decimal MB | 219.19 | 438.37 |

A: 2,554 point documents/activity plus optional HR chunks/summary creates the greatest operation amplification and document-name/index overhead. Route JSON bytes alone are not that billed storage footprint. Query listeners and repeated detail views can multiply reads.

B: 26/11/6 rich-stream chunk documents per A1 dramatically reduce operations, but demand ordered, complete reads and generation manifests. Chunk arrays/detailed fields need explicit index-exemption review. Max index-entry limits and deployed indexes cannot be established from the repository rules snapshot. Correction by immutable generation prevents old/new chunk mixing and stale trailing chunks.

C: one original and one normalized private object minimize document overhead and preserve reprocessing. Full-stream downloads transfer 91,369 compressed bytes for this sample; range/chunked access may be preferable for longer activities. Object-only storage would still need a queryable activity index and authorized access. No bucket/IAM was provisioned or inspected.

D: Firestore summaries/manifests with private original + normalized objects remains provisionally favored. Count one summary and one manifest document per activity in these estimates; they could be co-located only after a schema decision. Original ZIP retention is more compact here than decompressed FIT; retaining both is redundant unless policy requires both. Stable decompressed hashes must accompany any retained archive. A generation manifest should carry parser/profile/normalizer versions, sizes, hashes, counts, clock bases, coverage and source-update metadata.

Index overhead, monetary costs, cloud transfer time, production memory limits and actual correction frequency were not measured. No dollar forecast is justified. A single 42.54-minute sample does not establish long-file scalability. At one sample/sec, illustrative 2/5/8-hour activities have roughly 7,201/18,001/28,801 records; an 8-hour route exceeds the current Web default 25,000-document route limit. Those are extrapolations, not executed long-activity tests.

# M. Synchronization and reliability findings

Live evidence supports stable A1 identity, repeated overlapping discovery, an empty offset-2 page, populated source-update metadata, stable detail values, and repeated FIT-member checksums. It does **not** demonstrate a moving multi-page activity set, actual correction, late upload, historical backfill, deletion feed, parent/child relationship or daily-data correction. No modified-since cursor, webhook or provider deletion feed was established in the reviewed interface.

Use provider-scoped identity and discovery checkpoints; overlapping source-local windows; all-page completion before checkpoint advancement; deduplication by ID; detail-update reconciliation plus content checksums. Archive wrapper changes must not create false revisions. Source timestamps without `Z` must follow field-specific UTC/local contract. Parent/child inclusion must be explicitly decided (`excludeChildren=true` was used), not inferred from one single-session run. **L/O/I**

Offline resilience fixtures: **29 passed** covering 204; 401 with a single controlled renewal; 403 stop; 404 without deletion; 429 seconds/HTTP-date/invalid/bounded Retry-After; 5xx; network interruption; partial page/checkpoint withholding; duplicate and offset-shift overlap; missing identifiers; corrected/equal-count data; missing versus measured zero; inventory null/zero retention; and hostile ZIP paths, extension/method/member/ratio/symlink/duplicate/CRC cases. Two additional official-SDK corruption/truncation checks passed. These exercise POC policies, not production job infrastructure or real provider failure responses.

The SDK rejected an in-memory single-byte-corrupted FIT and a truncated FIT. No real Garmin key/activity was revoked, modified or deleted. Production concurrency leases, fencing, retries across restarts, publication transactions and source recovery remain design/implementation work.

No public quota or permitted polling cadence was established; ordinary responses supplied no rate-limit guidance. Current live data cannot measure upload latency, because there was no independently recorded workout-finish/watch-upload timeline. The observed today recheck stayed unchanged and therefore proves neither upload freshness nor correction latency.

For comparison only, with one discovery + one current daily request per poll, six extra wellness calls/day and one reusable-token acquisition/day, the provisional budgets are:

| Interval | Polls/day | Baseline calls/day | Runs/30 days | Scheduling conclusion |
| --- | --- | --- | --- | --- |
| 15 minutes | 96 | 199 | 2,880 | Higher load; provider permission and hosting availability unverified |
| 30 minutes | 48 | 103 | 1,440 | Discovery audit's tentative starting point only after quota approval |
| 60 minutes | 24 | 55 | 720 | Lower-load initial option if owner accepts slower freshness |

Detail/workout/download pagination and corrections add calls. The POC's three exchanges reflect separate memory-only processes, not a recommended three-exchanges-per-sync design. Maintain a secure in-memory/server token lifecycle in future architecture. No interval is approved by this evidence alone; no active scheduler was created.

# N. Apple Health transition implications

Retain history, workout identifiers, effective-dated goals, override semantics and association mappings. Prevent duplicated Garmin→Apple mirrored workouts from entering both paths as independent sessions. No live duplicate pair was available; fixtures and deterministic identity design do not replace parallel real-world comparison.

Preserve the **critical MEA shared `syncedAt` checkpoint constraint**: its incremental discovery uses the maximum `syncedAt` across the shared workout collection and then a 24-hour overlap. Publishing Garmin records with a newer native-style watermark can suppress older HealthKit discoveries. No Garmin publication into that collection is authorized. A provider-specific checkpoint/source-filter solution and installed-build verification must precede coexistence, and all native execution/recovery paths need the same source policy. Relevant local source: `TrainingDashboard/HealthKitSyncService.swift` incremental discovery and watermark lookup.

Recommended ownership remains effective-dated and explicit: Garmin provisionally for steps/active calories/workouts; separately defined Garmin intensity minutes; sleep/RHR/VO₂ in parallel source-qualified validation; independent Apple/MEA for dental and initially weight/BMI; standing retained historically unless owner deliberately keeps independent Apple standing. Hourly Garmin HR is a different series from Apple's sedentary-filtered aggregation.

Historical five-ring reporting must preserve its historical goals and denominators. A prospective four-ring configuration remains a proposal; sleep is not yet verified, and intensity naming/targets need approval. Unsupported standing should not become a zero-valued failed goal. Unknown/pending/failed measurements need separate treatment from unsupported metrics and measured zero across daily, weekly, 30-day, YTD and cross-cutover periods. Do not retroactively rescore history or splice differing exercise/sleep definitions into an unlabeled trend.

Preserve persisted shoe assignments, explicit null/manual choices, removed-rule history, retired-shoe associations, plan matches, races, notes and exclusions. Pure eligibility passed on current main; persistence/reconciliation was not exercised. No existing source was disabled or reconfigured.

# O. Security, privacy and licensing assessment

Credential permissions/ownership were verified; key and JWT values never entered output, command arguments, source literals or saved evidence. Only the official authenticated hostname received the key/token. Requests used verified TLS and rejected redirects. No credentials were written into Git, Firestore, a token cache or the report. Secret-file presence/nonemptiness checks did not print its value.

Raw original ZIP/FIT files and necessary normalized stream fixtures remain only in the owner-designated private local workspace. Original FIT may contain profile, coordinates, serial identifiers and other sensitive content even though the report does not. Only inventories/aggregate observations were used for the report. No raw FIT/coordinate/HR stream was uploaded to an external AI or storage API. Local context construction is not an outbound Coach call. Local filesystem permissions do not independently establish disk encryption or backup behavior.

The [official FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/) and [Garmin support guidance](https://support.garmin.com/en-US/?faq=HfTwLfw1Gn2A7WS1GdAMH8) describe personal-account applications and distinguish commercial/multi-user products. They require terms acceptance to create a key. The exact accepted Personal API agreement was not available as supplied text; the generic legal page returned 403 to the direct request and only a JavaScript shell through web retrieval. **Permission for cloud retention, third-party processing, AI context/training use and retention duration has not been established. These are architecture blockers, not affirmative permissions or a finding that those uses are forbidden.** Obtain the accepted agreement/version and a qualified interpretation or Garmin clarification before production choices.

The pinned [FIT license](https://github.com/garmin/fit-javascript-sdk/blob/76389067bafab17e2b75b98332a75c20d7699ff5/LICENSE.txt) was reviewed; SHA-256 `6cc7ff94b5afc8c3a2b14aeb3e90da97a9fb6c8d40644304da94df5cf56428cf`. It grants conditioned use, imposes distribution/modification restrictions, and §2(f) restricts benchmarking/competitive analysis. Recorded timings here are incidental single-run interoperability observations, not comparative performance claims. Confirm permitted telemetry/formal performance-testing and hosted/distribution scope before broader benchmarking or deployment. The Apache-2.0 Python-example license does not grant rights to Garmin data or override Personal API/FIT terms. **O/I/P**

**Retention status:** the owner authorized the private workspace and necessary local validation artifacts. No fixed retention/deletion period was supplied, so none is represented as approved. Necessary artifacts are retained there for review; ephemeral hostile-archive fixtures were automatically deleted. No originals were deleted, no cleanup scheduler was created, and the pre-existing `credential.py`, `fit/`, `responses/`, `tmp/` workspace content was not repurposed. Owner decision on retention/cleanup remains outstanding. Retain no new copies in the repositories; the repository receives only this sanitized report.

# P. Updated risk register

| Risk | Evidence / severity | Required resolution |
| --- | --- | --- |
| Cloud/AI/retention terms unavailable | BLOCKER: exact accepted agreement not established | Obtain agreement/version and processing/retention permission before infrastructure/Coach use |
| MEA shared native checkpoint | CRITICAL source-verified coexistence hazard | Provider-specific checkpoint/source policy before any Garmin publication |
| Weight unit/provenance contradiction | HIGH live mismatch to kg schema; USER_SETTING | Reference measurement, endpoint/source clarification, guarded conversion; keep Apple source |
| FIT summary timestamps | HIGH semantic anomaly with valid CRC | Manual original comparison and Garmin/SDK clarification; explicit end/lap clocks |
| Sleep/HRV/Pulse Ox missing | HIGH completeness/definition gate | More wear/overnight data; preserve missingness; verify populated formats |
| One activity and partial day | HIGH generalization risk | Representative live matrix; no full-device compatibility claim |
| Manual export/display comparison absent | MEDIUM-HIGH export/parity gate | Owner original export and displayed summary for same activity |
| Smart Recording/gaps/pause policy | HIGH algorithm-input sensitivity | Actual irregular/paused samples; retain existing formulas; explicit completeness basis |
| Archive hashes unstable | HIGH false correction risk, live verified | Use decompressed member and normalized-content hashes |
| Revision-aware caches incomplete | HIGH stream-only correction risk | Generation/version keys beyond counts and summary-only revisions |
| Rate limits/history/delete semantics | MEDIUM-HIGH unverified | Provider guidance; bounded retries; never delete on one 404 |
| Hosted parser capacity/Node24 | MEDIUM unverified production runtime | Permitted long sample operational validation; worker limits; exact runtime test |
| Security/IAM/rules/indexes | HIGH infrastructure unknown | Owner-authorized security review before provision/publication; Console rules authoritative |
| Multi-source duplicates/associations | HIGH migration integrity | Parallel mapping/reversible review; preserve old IDs and owner state |
| Unavailable MEA remote freshness | MEDIUM baseline limit | Verify current remote/native installed build before implementation |

# Q. Updated D01–D22 decision register

All recommendations below are **proposed**. “Ready for owner approval” is a readiness classification, not an approval. Each original recommendation is from discovery Section P. Remaining gates apply even if an owner selects the recommendation in Prompt 3.

| ID | Original proposed recommendation | New evidence | Change / classification | Alternatives / trade-off | Outstanding validation | Recommended Prompt 3 owner decision |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | Direct Garmin + selective Apple | Authentication/original run and daily fields work | No; provisionally supported | Apple bridge / dedicated service; extra source-policy work for completeness | Sleep/HRV/other activities and terms | Select direction conditionally; no publication |
| D02 | Extend summaries; preserve current IDs | Stable Garmin identity and pure contract compatibility | No; ready for owner approval | Replace schema/IDs creates association risk; extension adds adapters | Namespace and mapping design | Approve ID/history preservation principle |
| D03 | Hybrid details; chunks fallback | 2,554 point docs vs 11×250 chunks; ~91KB gzip | No; requires infrastructure/security review | Points simplest legacy reader / chunks fewer components / objects fewer operations | Long sample, security/index/terms review | Prefer hybrid provisionally; keep byte-bounded chunks alternative |
| D04 | Keep existing history storage initially | No backfill needed to validate new sample | No; ready for owner approval | Selective/full migration adds reads and reconciliation risk | Future dual-reader acceptance | Approve no historical rewrite initially |
| D05 | Private versioned originals; policy after terms | Original enables reprocessing; ZIP hash unstable | Refined; blocked | Discard after normalize lowers exposure / local-only / cloud FIT or ZIP retention | Exact terms, retention duration, deletion/backup policy | Defer cloud retention approval; retain local review artifacts under explicit policy |
| D06 | Effective-dated per-metric ownership | Daily movement works; sleep/HRV pending; weight mismatch | Refined; requires more live evidence | Parallel validation costs duplication handling / immediate replacement risks gaps | Field-specific gates in I and source filters | Approve framework; keep weight/sleep and HR definitions under validation |
| D07 | Retire standing on unsupported dates | No equivalent in reviewed official interface | No; ready for owner approval | Retain independent Apple standing costs continued wear/sync; approximation is not equivalent | Owner prospective applicability choice | Choose historical-only standing or explicit independent source |
| D08 | Separate Garmin intensity definition | M/V present; weekly goal; no Apple parity | No; ready for owner approval | Weighted / unweighted / recorded minutes; each changes goal meaning | Owner naming, weekly/daily target policy | Approve separate metric; do not overwrite exercise history |
| D09 | Historical five / prospective four rings | Standing unsupported; prospective sleep still unobserved | No; provisionally supported | Custom ring set or independent standing; applicability complexity | Sleep validation and D08 targets | Conditionally select four-ring direction; activation deferred |
| D10 | Preserve goals; distinguish unsupported/unknown | Live 204 and null placeholders demonstrate need | No; ready for owner approval | Treat unknown as zero simplifies but misstates coverage | Cross-period resolver tests in later implementation | Approve state/denominator principles |
| D11 | Provider observations + canonical projection | V1/V2 agree; source=garmin; partial observations | No; provisionally supported | Flat last-writer simpler but loses provenance/conflict state | Daily corrections and version policy | Select provenance projection conditionally |
| D12 | Timer compatible; retain all clocks | Timer=elapsed here; moving differs; FIT timestamp anomaly | Refined; requires more live evidence | Elapsed/moving change pace and load; retain all clocks adds fields | Real pause/indoor/multisession and anomaly comparison | Choose provisional timer basis; preserve explicit end derivation |
| D13 | Device summary distance + GPS + overrides | Device/FIT equal; integrated GPS +0.7162% | No; provisionally supported | GPS-only aligns some efforts but changes canonical mileage | Treadmill calibration and override parity | Select device canonical with unchanged algorithm bases |
| D14 | Prevent duplicates; reversible review | ID dedup fixtures pass; no mirrored live pair | No; requires more live evidence | Automatic merge/delete risks associations; review needs owner work | Real Garmin→Apple mirror pair and mappings | Approve reversible approach, defer automatic reconciliation |
| D15 | 30 minutes after limits validation | 40 bounded attempts worked; no quota headers/guidance | No; requires more live evidence | 15 fresher / 60 less load; none provider-approved by this POC | Quota/poll permission and latency observations | Defer active cadence; compare 30/60 once permitted |
| D16 | Vercel Node initially if plan/runtime fit | Local parse ~23ms, ~110MiB process; no long/Node24 test | No; requires infrastructure/security review | Dedicated/Firebase service adds operations but isolates heavy processing | Exact hosting limits, Node24, long-file, terms and worker bounds | Keep hosting choice conditional; provision nothing |
| D17 | Selective MEA controls across all paths | Dental/standing gaps and weight provenance favor retained sources | No; provisionally supported | Total retirement loses independent metrics; parallel costs overlap | Native remote/current installed build and checkpoint/filter controls | Approve selective strategy; native changes separate phase |
| D18 | Individual recovery metrics first | Stress/Body Battery/respiration work; nights absent | No; provisionally supported | Combined score simpler but unvalidated; individual shows provenance | Overnight HRV/sleep and sufficient trend history | Select staged individual metrics |
| D19 | Phased power/dynamics | Power complete; dynamics 2,546/2,554 records | No; ready for owner approval | Immediate UI adds scope / defer misses confirmed opportunity | Units/coverage contract and non-run cases | Approve phased optional enhancement direction |
| D20 | Approved derived Coach trends only | Context builds locally; no permission for third-party use established | Refined; blocked | No Garmin Coach input / derived only / raw; terms/privacy trade-offs | Exact terms, consent/owner scope, minimization review | Defer Garmin-derived outbound AI context approval |
| D21 | Separate prediction research; preserve formulas | Input-compatible sample, insufficient longitudinal evidence | No; ready for owner approval | Immediate recalibration unsupported; research delays model benefit | Longitudinal samples and qualified race outcomes | Approve separation/no production model changes |
| D22 | Version corrections; no single-404 delete; explicit time/session rules | Repeat FIT stable; ZIP unstable; summary timestamps anomalous | Refined; requires more live evidence | Full replace vs versioned generations; lifecycle complexity | Actual corrections/timezones/multisession; source updates | Approve safety principles; retain unresolved time/session gates |

Ready for owner consideration on principles: **D02, D04, D07, D08, D10, D19, D21**. None authorizes deployment. D05/D20 remain blocked on terms; D03/D16 require infrastructure/security review. Other decisions remain provisional or need additional live evidence.

# R. Recommended architecture changes

Refine the discovery proposal, without implementing it:

1. Implement a server-only official Personal API adapter using text JWT exchange, explicit expiry and at most one controlled renewal after authentication expiry. Keep credential/token material out of application data and logs.
2. Preserve provider observation states and API/field/normalizer provenance. Add strict guards for weight-unit contradictions and placeholders. Use daily V2 source-qualified rows, with V1/other endpoints only for explicit complementary/reconciliation needs.
3. Base activity revisions on stable identity, source-update metadata, **FIT-member hashes**, normalized-stream hash and parser/schema versions. An archive wrapper hash remains an artifact checksum, not a source-data revision.
4. Preserve all duration/distance channels. Normalize UTC/local times by field contract; treat observed FIT summary timestamps as unresolved metadata rather than verified end clocks. Preserve timer events and lap start/duration fields.
5. Use private versioned generations with summaries/manifests and rich normalized streams if terms/security permit. Carry record/GPS/HR counts and missingness separately from publication completeness. Use byte-bounded chunks only under an approved compatibility/storage contract.
6. Keep existing pace/load/GAP/PR/prediction formulas and owner overrides. Make unsupported/sparse inputs visible; do not invent data to pass density gates. Design per-mile HR/native drift compatibility explicitly before claiming method parity.
7. Resolve MEA source filters and shared checkpoint before coexistence. Keep old workout IDs, history and association state intact. Publish nothing during this POC.
8. Gate Garmin-derived Coach data and cloud originals on established terms/retention permission. A local context builder passing does not satisfy that gate.

# S. Outstanding validation and additional sample requirements

| Priority | Additional evidence/action | Resolves |
| --- | --- | --- |
| 1 | Same A1 manually exported original and Garmin Connect displayed summary | API/manual checksum and semantic parity, proprietary fields, timestamp anomaly, calorie presentation |
| 1 | Confirm one actual body-weight reference and its Garmin source/units | Documented kg vs gram-scale mismatch; USER_SETTING vs scale provenance |
| 1 | Populated overnight sleep and later HRV observations when available | Sleep fields/timestamps/stages/naps, HRV baseline/status and recovery readiness |
| 1 | Obtain accepted Personal API agreement/version and approve local cleanup/retention policy | Cloud/third-party/AI processing and artifact lifecycle blockers |
| 2 | Real paused outdoor and treadmill activities, including calibration if already available | Clock/distance/GPS-free compatibility; timer events and boundary policies |
| 2 | Long outdoor run and actual Smart Recording export | Record-density thresholds, long-file operational bounds, fixed-point smoothing |
| 2 | Interval/tempo and non-run samples from matrix E | Structured workout/lap/set/type/HR variation coverage |
| 2 | Real Garmin-mirrored Apple workout pair; current native remote and installed build | Deduplication, source policy and safe checkpoint coexistence |
| 3 | Already-existing edited/manual/multisession/midnight/travel samples | Corrections, missing originals, relationships and local dates |
| 3 | Official rate-limit/history guidance and bounded observed upload timeline | Scheduling recommendation and reconciliation scope |
| Before implementation | Owner-authorized deployed rules/IAM/index/storage and exact-runtime review | Secure staging/publication design; no such changes made here |

No new workouts must be performed solely to complete every row before using these findings. No live activity was created, edited, trimmed or deleted. Additional Garmin calls require a new bounded request budget; the initial budget is fully consumed.

Files/artifacts created in the private run directory: `validate_api.py`, `followup_api.py`, `decode_fit.mjs`, `compatibility.mjs`, `test_resilience.py`, `measure_storage.py`, `build_report.py`; `DEPENDENCIES.json`; `api-evidence.json`, `followup-evidence.json`, `fit-evidence.json`, `compatibility-evidence.json`, `resilience-evidence.json`, `storage-evidence.json`; `inventories/`; `originals/A1.zip`, `originals/A1-1.fit`; minimal daily/workout/route/HR/rich-stream JSON and gzip fixtures in `normalized/`; public reference/source snapshots in `references/`; and this report. No dependency was installed in Web or MEA. Temporary hostile ZIP fixtures were removed after tests. The private normalized streams contain sensitive data and must stay private.

Principal inspected current-main source files include workout and override types; routes/HR and daily-health contracts; run selection; pace/mile splits/moving time; training load/load series; zones; GAP; fastest mile/best efforts; aggregate revisions; plan matching; shoe rules; PRs; prediction/evidence dependencies; Coach context. Native local reads covered incremental sync/watermark, mile-HR boundary/sample averaging, and `RunningWorkoutDerivedMetricsStore.heartRateDrift`. Complete imported module inventory is recorded in the private compatibility evidence.

# T. Phase 3 readiness recommendation and final verification

**PARTIAL — core outdoor-run ingestion feasibility is established; full device/migration compatibility is not.** Acceptance status:

| Criterion | Status |
| --- | --- |
| Official authentication | PASS |
| Real activity discovery and summary | PASS |
| Original download / ZIP / FIT integrity | PASS |
| Official SDK decoding without unexplained integrity failure | PASS; semantic timestamp anomaly remains explicit |
| Essential run measurements and units | PASS for A1; workout calorie parity and weight unit separate gates |
| GPS / distance / timing / HR compatibility assessment | PASS for A1 input assessment; no all-scenario parity claim |
| Actual daily availability for available dates | PASS assessment; sleep/HRV/SpO₂ remain unavailable, current day partial |
| Missingness/definition differences documented | PASS |
| Storage/parser observations | PASS for A1; long/hosted tests pending |
| No production changes | PASS |
| Remaining uncertainty explicit | PASS |
| Representative matrix / manual export / sufficient wellness | PARTIAL / PENDING |

Proceed to Prompt 3 for conditional owner decisions using Q and the follow-up matrix. Production implementation must retain terms/security, checkpoint, weight-unit, timestamp and sample gates. No decision in this report is automatically approved.

Tests actually executed: 29 final source/unit assertions + 29 offline resilience unittest cases + two official-SDK corrupt/truncated FIT rejection checks = **60 passing isolated checks**. Header CRC is included in the 29 source/unit assertions; do not double count it. `node --check decode_fit.mjs` passed after the end-time normalization source correction. `git diff --check` passed for both repositories. The application build/full suite/native tests were not run, as this is isolated validation with no application changes.

- Live authentication: successful; key/token values not logged or persisted.
- API request count: 40 attempts / 38 responses; budget complete.
- Endpoints: 20 GET endpoint patterns plus official token exchange; 18 GET patterns returned 200 and two returned 204.
- Activities: one recorded outdoor run A1; representative scenarios otherwise explicitly pending.
- Manual export/display comparison: pending.
- Analytical status: compatible inputs and executed pure functions as detailed in K; native per-mile HR/drift and provider parity unproven.
- Production mutations: none. Repository application-source/dependency/configuration changes: none.
- Firestore reads/writes/rule/index changes: none. MEA source/settings changes: none.
- Deployment, scheduler, bucket provisioning, backfill, cutover, commit, push, PR: none.
- Private artifact retention: temporary local review artifacts retained; fixed cleanup duration/production retention permission outstanding.
- Report: only sanitized Markdown is added to the existing local audit directory; it is not staged or committed.

```text
Files modified:   none in either application repository
Files created:    audits/garmin/GARMIN_API_VALIDATION_2026-11-30.md — sanitized empirical audit; private harness, evidence, references and artifacts under /Users/johnfolstrom/.local/share/garmin-validation/phase2-2026-11-30
Tests:            60 isolated checks passed / 60 final isolated checks; application suite not run
Build:            NOT RUN — explicitly excluded for isolated validation; no application source/configuration changes
PR:               not created
GitHub checks:    not run — no PR/commit; historical baseline is not a current-session result
Delivery:         merged to main — no
Final main SHA:   89815ec6257e3ae17753ea2a6143db74663b3955 — verified remote reference, not a session delivery
PRD.md updated:   no — isolated discovery and validation
Unverifiable:     manual/display parity; full representative matrix; populated sleep/HRV; weight physical units; FIT summary-timestamp cause; cross-provider analytical parity; quotas/history/corrections; cloud/AI/retention terms; deployed security/hosting and current MEA remote/installed build
Deferred:         all production implementation/publication, source controls, scheduler/storage provisioning, migration/backfill/cutover and model changes; follow-up matrix S
```

Official sources reviewed: [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/), [FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/), [Swagger](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/), pinned [Python client](https://github.com/garmin/connect-personal-api-python/tree/958ef5883ba3b74f1b27a5c00dafc4e96351e723), pinned [FIT SDK](https://github.com/garmin/fit-javascript-sdk/tree/76389067bafab17e2b75b98332a75c20d7699ff5), FIT license and Firestore references linked above. The detailed live evidence is private; only sanitized observations/inventories support this report.
