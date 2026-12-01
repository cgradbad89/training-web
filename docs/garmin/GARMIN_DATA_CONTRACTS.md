# Garmin data contracts

**PHASE 3B-1 TECHNICAL DESIGN APPROVED BY OWNER — APPLICABLE VALIDATION AND ACTIVATION GATES RETAINED — IMPLEMENTATION REQUIRES SEPARATE AUTHORIZATION**

The release unit in the approved design is one canonical workout, one validated detail generation and its summary. A provider can also contribute a dated observation for a single metric. Neither operation changes an existing workout ID or historical goal. This document defines the physical names for the approved design. [Publication protocol](GARMIN_SYNC_AND_MIGRATION.md) · [Access and indexes](GARMIN_SECURITY_AND_OPERATIONS.md) · [Acceptance](GARMIN_VALIDATION_PLAN.md)

## Workout dictionary

Names in backticks are physical unless prefixed **view**. The following conventions apply to **each** field in a grouped row. **E** is an existing physical or reader contract, **P** a proposal. **W** is the owner-readable workout parent, **M** the private manifest, **I** the private identity mapping. A bare field in W has its current case. **!** means required and non-null for the proposed published class. **?** means optional, omitted in storage when unavailable, nullable in projections. No numeric sentinel. A publication must pass all required validations before it can enter a legacy query. All numbers must be finite. Counts are nonnegative integers. Times are Firestore Timestamps unless the unit is stated otherwise. Native and manual docs retain their existing optionality and defaults.

Writer/revision codes apply independently to each row. **ID** is a server claim stable across retries. **S** is the server's revisioned provider summary. **N** is an immutable normalization result. **U** is an owner-controlled association or override. **A** is app-derived and keyed by its input revisions. **H** is native-owned. Only changed dependencies invalidate a calculation. M stores the timing evidence as sourceWallTime (unqualified provider local string) and sourceOffsetMinutes (signed minutes when established). A corrected source day invalidates both old and new date windows. Consumer names below identify the required compatibility boundary. See the [consumer matrix](GARMIN_ARCHITECTURE.md#consumer-impact-and-cache-contracts) for source files.

| Kind / store · logical meaning | Physical field(s) | Type / unit | Input, normalization and validation | Owner / revision · consumers and missing behavior |
| --- | --- | --- | --- | --- |
| E W · canonical identity | document ID, `workoutId` | string ! | Existing native UUID or manual ID preserved. New opaque ID bound once by claim. Require field = document ID for new writes. | ID · every association and URL. Reject conflicts. |
| P W · provider and detail pointer | `sourceProvider`, `activeGeneration`, `publicationRevision`, `publicationStatus` | enum !, opaque string !, positive int !, enum ! | For new visible direct Garmin parents use garmin, a verified generation, monotonically increasing revision, published. The rollback state withdrawn retains the ID and suppresses public membership. Staging stays private. For linked native parents retain original provenance. | S · all readers, dispatch detail by pointer. Legacy absent uses current reader. |
| P I · provider identity and mappings | `namespace`, `sourceActivityId`, `workoutId`, `accountKey` | strings ! | Server-assigned `accountKey` is stable for the same Garmin account across credential and claim-key changes. Exact canonical provider integer string (lossless parse, no leading aliases). One scoped identity maps to one canonical ID, many confirmed identities may reference it. | ID · discovery/review only. Hold if missing, never put raw ID in W or a URL for the browser. |
| E W · source label and manual authority | `sourceName`, `sourceBundle`, `entrySource` | string !, string ?, literal manual ? | Set Garmin label explicitly. Apple bundle comes from HK only. Web manual creation owns manual marker. Provider manual flag is independent. | S/H/U · converter, edit/delete controls, never confer manual privileges on imports. |
| P M · device identity | `manufacturer`, `deviceModel`, `sensorProvenance` | strings ?, list of sanitized roles ? | File/device info and API manufacturer. Record model and source of attribution only when supported. Drop serials, user profile and ambiguous links. | N · coverage, detail. Unknown sensor stays unknown. |
| P W/M · ingest time, change time | `importedAt`, `sourceUpdatedAt` | UTC !, UTC ? | First accepted import time stable across retries. Qualify API metadataDTO.lastUpdateDate by its UTC contract, retain precision. No inferred update from fetch time. | S · status/freshness. W uses normalized metadata, M snapshots each version. |
| E W · native checkpoint | `syncedAt` | UTC ? (absent on Garmin) | Native owns this field. Manual reader uses updatedAt. Widen reader's freshness contract for Garmin to publication revision/time. | H · MEA watermark, shoe processing, aggregate inputs. Never route Garmin through toDate(undefined) or write an import timestamp here. |
| P W · source day and timezone | `sourceDate`, `sourceTimeZone` | YYYY-MM-DD !, IANA name ? | Validate against provider wall date and UTC start. Preserve source wall value/offset in M. Ambiguous day is held for date-sensitive views. | S · goals, plans, reporting. Never derive original local day from server timezone. |
| P M · provenance versions | `importVersion`, `normalizerVersion`, `sourceRevision`, `normalizedSha256` | version strings !, SHA-256 hex for revisions ! | Pin mapping/options. Hash validated selected source inputs and canonical normalized bytes as defined below. | S/N · reconciliation and caches. Missing revision cannot publish. |
| E W · classification and display | `activityType`, `displayType`, view `name`, `isRunLike` | strings !, bool ! | Versioned mapping. Verified outdoor running → running / Run / true. name mirrors displayType. Unknown → other / Workout / false in review, withhold analytics until accepted. | S · lists, selectRuns, load factors. No label-based run inference. |
| P M · provider classification | `providerType`, `providerSubtype`, `environment`, `providerManual` | string !, string ?, indoor/outdoor/unknown !, bool ? | Detail/type hierarchy and FIT sport/session, explicit environment evidence. No GPS alone cannot imply indoor. Provider manual, treadmill, non-run and multisport remain class-gated. | N · classification/review. Keep unknown enum values private for versioned remapping. |
| P M · session hierarchy | `parentClaimKey`, `sessionIndex`, `sessionCount` | opaque ?, int ?, count ! | File session sequence plus explicit provider link if known. Ordinal alone cannot establish cross-file identity. Unsupported multi-session held as a unit. | ID/N · reconciliation. No parent plus child double count. |
| E W · absolute boundaries | `startDate`, `endDate` | UTC ! | Qualified summary GMT start corroborated with FIT startTime. End = start + elapsed. Ordered instants required. Preserve source precision. | S · day, timeline and plan matching. No summary timestamp as end. |
| E W and P M · clocks | `durationSeconds` (W), `timerSeconds`, `elapsedSeconds`, `movingSeconds`, `pausedSeconds` (M) | seconds !, !, !, ?, ? | Use timer as compatibility duration. Preserve independent moving clock. Derive paused = elapsed − timer only for same valid scope and supported event semantics, otherwise omit. Flag negative/inconsistent clocks. | S/N · load, pace, detail. Never equate timer minus moving with paused time. |
| E W · recorded distance | `distanceMeters`, `distanceMiles` | m ?, mi ? | Detail/session recorded m ≥ 0, miles = m / 1609.344. Do not publish to distance-dependent readers while absence would coerce to zero. | S · lists/shoes/pace. Indoor recorded distance can exist without route. |
| P M · GPS distance and effective distance | `gpsDistanceM`, **view** effective distance | m ?, mi ? | Integrate valid ordered coordinate pairs using named algorithm/version, record gaps. Apply existing overrides to recorded mileage at read time. | N/U · route vs effective totals, retain both. Unknown geometry has no GPS distance. |
| E W · pace and speed | `avgPaceSecPerMile`, `avgSpeedMPS` | s/mi ?, m/s ? | Use timer / positive recorded miles and recorded meters / positive timer for compatible class. Recompute effective pace with override semantics. Zero divisor yields unavailable. | S/A · pace and load readers. Store source-reported speed independently. |
| P M · reported and moving rate | `reportedSpeedMps`, `movingSpeedMps`, `movingPaceSecPerMile` | m/s ?, m/s ?, s/mi ? | API averageSpeed / averageMovingSpeed. Derive moving pace = 1609.344 / positive reported moving speed, retain basis. | N · detail. Do not overwrite canonical pace with display rounding. |
| E W / P M · HR | `avgHeartRate` W, `maxHeartRate` M | bpm ?, bpm ? | Valid positive summary, max ≥ avg when same scope. Preserve provider mean separately from sample means. | S · load, zones, detail. Missing disables HR path or uses existing permitted fallback. |
| P M and E W · energy | `totalKcal`, `restingKcal`, `activeKcal` M, `calories` W | kcal ?, each | A1-compatible API calories / bmrCalories or FIT totalCalories / metabolicCalories. Same-scope total ≥ resting ≥ 0 permits derived active = total − resting. Record basis. | S/N · workout calories only project active after G19. Fix converter's missing→0 branch before exposure. Daily active is a separate observation. |
| E W · running cadence | `cadenceSPM` | steps/min ? | API run cadence or verified FIT 2 × (whole + fractional cycles/min). Apply once for supported running class only. | S · run detail. Omit for unsupported cadence units. |
| E W / P M · elevation | `elevationGainM` W, `elevationLossM` M | m ?, m ? | Nonnegative device gain/loss. Route altitude may be negative. Preserve separate route calculations. | S · ascent/detail. Never infer missing gain from flat zero. |
| P M · running power | `avgPowerW`, `maxPowerW` | W ?, W ? | Same-scope summary, nonnegative and ordered. Absolute watts independent of W/kg. | N · future detail. No load substitution. |
| P M · running dynamics | `stepLengthM`, `verticalOscillationCm`, `verticalRatioPct`, `groundContactMs` | m ?, cm ?, % ?, ms ? | API stride length cm /100 or scaled FIT step length mm /1000. FIT oscillation mm /10, API cm unchanged. Percent already scaled. FIT stanceTime ms, identify session vs split. Nonnegative. | N · D19 detail, individual coverage. No invented balance/step-speed loss. |
| P M · proprietary training metrics | `aerobicTE`, `anaerobicTE`, `garminActivityLoad` | provider scale ?, each | Preserve reported finite nonnegative value including true zero. No cross-provider calibration. | S · optional Garmin-only detail. Independent of Banister load, CTL and race models. |
| E W · detail availability | `hasRoute`, `routePointCount`, `routeComplete`, `hasHRStream` | bool !, count !, bool ?, bool ! | From validated generation. Count GPS pairs. Set completeness only for extant route, describes transfer relative to source. Missing sensors remain visible in coverage. | N · route/HR readers. Legacy absent routeComplete has its old meaning. |
| P M · coverage and density | `counts`, `coverage`, `density` | maps ! | Count records, GPS, HR, laps, events, sessions and each supported channel. Record valid/eligible counts, gaps, median/max positive delta in seconds, duplicate times, span and recording mode if verified. | N · eligibility, detail, diagnostics. Zero count can coexist with a verified generation. |
| E W · app outputs and owner state | `hrDriftPct`, `trainingLoadV2`, `trainingLoadMethod`, `bestEfforts`, existing overrides/associations | %, score, enum, map, separate docs · ? | Derive under existing algorithms after revision check. Preserve efficiencyRaw/efficiencyScore on legacy. Never populate them from Garmin TE. | A/U · load, PRs, detail. Source corrections have no authority over owner fields, explicit nulls or exclusions. |

### Linked workout field ownership

R03 applies when Garmin detail is linked to an existing Apple workout. Keep original identity and provider provenance separate from the selected detail provider. Preserve actual field values and absences, including historical untagged provenance. The following ownership rules apply at link, correction, authorization of a field selection and undo.

| Linked field or group | Authority and write behavior |
| --- | --- |
| Document ID, `workoutId`, original `sourceProvider`, `sourceName`, `sourceBundle`, `entrySource`, `syncedAt` and native detail documents | Retain the original identity, provenance and native-owned fields as stored. The Garmin link has no authority over them. |
| `startDate`, `endDate`, `sourceDate`, `sourceTimeZone`, `durationSeconds`, `distanceMeters`, `distanceMiles`, `avgPaceSecPerMile`, `avgSpeedMPS`, `avgHeartRate`, `calories`, `cadenceSPM`, `elevationGainM`, `activityType`, `displayType`, `isRunLike` | Keep the Apple summary as the default. Each exact field or internally consistent group selected for display from Garmin needs explicit owner approval and its applicable evidence. Record provider, field/group and inputs with the reviewed decision in private state. Keep the native projection recoverable, including absent values. Revalidate dependent fields and keep their basis consistent when changing selection. |
| `activeGeneration`, `publicationRevision`, `publicationStatus` and selected-detail availability | Server owns the reviewed pointer, publication state and availability derived from that exact detail generation. Preserve native route and HR data and restore their prior availability when reverting the link. |
| Overrides, notes, exclusions and shoe, plan or race associations | The owner retains authority, including explicit nulls. Neither provider may replace these values during linking or correction. |
| Derived or cached fields | The applicable consumer owns the calculation. Recompute or withhold using current selected inputs and their revisions. |

Publish and undo approved changes through the [review and reconciliation transaction](GARMIN_SYNC_AND_MIGRATION.md#identity-and-reconciliation). Linking alone changes only reviewed detail selection and its publication metadata. No Garmin replacement of an Apple summary field is approved by this design record.

**Precision and eligibility.** For equivalent declared A1-like durations screen at 0.001 s, compare integral FIT timestamp boundaries to a derived endpoint within 1 s, retain signed deltas. Display checks use rounding of the particular field/unit. Search/detail distance differed by 0.0001953125 m, so use the authoritative detail value and retain diagnostics. These are comparison rules, never duplicate-match tolerances. Exclude exact lap assignment, unresolved pause handling, unknown source zone and unsupported classes from dependent computations. GPS path distance and device distance measure different quantities. [FIT timing evidence](../../audits/garmin/GARMIN_FIT_AND_TERMS_VALIDATION_2026-11-30.md) · [Display evidence](../../audits/garmin/GARMIN_DISPLAY_RECONCILIATION_2026-11-30.md)

## Normalized detail v1

One logical envelope per generation has required `schemaVersion`, `records`, `laps`, `sessions`, `events`, `pauseIntervals`, `coverage`. Arrays may be empty. Stable source ordinal breaks equal-time ties. Retain source order and flag reversals before selecting chronological views. Keep observations at their recorded instants. Omission means no valid observed value for that channel at that instant. Decode FIT invalid sentinels before scaling. A legitimate 0 W, 0 m/s or coordinate component of zero survives validation. No carry-forward, interpolation or zero filling in stored records.

| Row | Fields and constraints |
| --- | --- |
| Record | Required ordinal (zero-based integer), tMs (UTC integer epoch ms). Optional latDeg/lonDeg appear together, within ±90/±180, semicircles × 180/2³¹ exactly once. Optional distanceM (device cumulative m), speedMps, altitudeM, hrBpm, cadenceSpm, powerW, stepLengthM, groundContactMs, verticalOscillationCm, verticalRatioPct. Prefer valid enhanced altitude/speed then standard scaled field. Mark distance reset/gap, never sort by distance. |
| Session | sessionIndex, startMs, timerSeconds, elapsedSeconds, recordedDistanceM if available, sport/subtype, source summary timestamp if present, summary measurement fields from M. Preserve optional session-referenced Garmin zone thresholds, mode, seconds by bin including below-first zone. |
| Lap | lapIndex, sessionIndex where verified, startMs, original summaryTimestampMs when present, declared timerSeconds/elapsedSeconds, distanceM and measured summaries where present. Calculated end is tagged as derived. Device laps, provider split-category aggregates, structured steps and application miles have different keys. |
| Event and pause | ordinal, tMs, type, eventType and session reference when known. Pair timer stop/start only inside an unambiguous session. pauseIntervals entries have fromMs/toMs and event ordinals. Unmatched or ambiguous pairs set coverage.pauseState to unresolved. Preserve markers without guessing intent. |
| Sensor metadata | coverage keyed by channel contains validCount, eligibleRecordCount, availability and optional sensor role/source. Preserve independent HR even when GPS is absent. No device serials. No fitting values to a uniform 1 Hz grid. |

Under the future live design, reader dispatch uses the parent snapshot. Without activeGeneration, call services/routes.ts, hrStream.ts and legacy mile split reads. With it, call the authenticated detail API for that exact published generation. Convert valid GPS pairs to RoutePoint (ordinal → index, ISO UTC timestamp, optional speed/hr), valid HR to HRStreamSample (ISO timestamp, bpm), and validated mile HR to mile-keyed rows. Widen the route adapter's required altitude for geometry-only display, or withhold altitude-dependent computations when absent. Keep current paging, cancellation, completeness and sample budgets. A capped or failed load returns an explicit unavailable/partial result, never a complete analytical series. A route can render from decimated points, but geometry calculations take validated full-resolution input only.

### P06b fixture reader

The implemented interface is `WorkoutDetailReader.read(identity, { maxRecords, signal })`. The identity contains the canonical `workoutId`, opaque `activeGeneration` and positive `publicationRevision` from P06a. The result carries the requested identity. The caller supplies an authorized parent snapshot and in-memory loader. The ordinary application has no caller for this reader. The direct-Garmin summary guard still applies. [Reader types](../../src/types/workoutDetail.ts) · [Fixture adapter](../../src/utils/workoutDetailFixtures.ts)

Object fixtures supply a v1 envelope. Chunk fixtures supply its sections and an ordered record directory. The reader checks the expected part and record counts, part index, cumulative offset and exact identity of every part. It preserves source order and checks strictly increasing ordinals, representable integer UTC milliseconds, coordinate pairs, channel units/ranges and coverage counts. Equal timestamps retain their distinct observations. A distance decrease and a resumption after missing distance are flagged by ordinal. The fixture carries reported session/lap summaries, optional zone bins, event references and supplied pause pairs. Exact sample membership in laps and pauses remains unavailable.

| Read outcome | Consumer contract |
| --- | --- |
| Complete | Every expected record was retrieved. GPS and HR have independent availability. Geometry uses ordinal as index and ISO UTC time. Speed and HR are nullable. Missing altitude is omitted. Two or more full-resolution points with measured altitude at every point can be passed to existing altitude-dependent eligibility checks. Independent HR contains only positive observations at recorded instants. |
| Partial | An incomplete transfer or a cap yields display geometry only. The default is 25,000 source records and the request ceiling is 100,000. Oversized structural sections or part directories yield an empty partial result. |
| Unavailable, failed, cancelled, stale | Missing detail or a withdrawn parent yields unavailable. A loader failure yields failed. Abort retires a pending read. The reader checks the parent before loading and again on settlement, including a late failure. A changed pointer or revision retires the result. Each successful read owns its snapshot. |
| Unsupported, invalid | A different schema or activity scope, including multisession, yields unsupported. Contradictory references, source order, coverage, measurements or chunk identity yield invalid. |

Separately supplied mile-keyed HR must belong to the fixture generation and pass the native two-sample minimum. A device lap never supplies a mile-HR row. Optional power and dynamics stay in the envelope. Existing consumer formulas and their distance, coverage, density and freshness gates still govern eligibility. [Compatibility projections](../../src/utils/normalizedWorkoutDetail.ts)

The legacy adapter takes the native route, HR and split readers as dependencies and reads each channel on demand. Native route timestamps still use `toDate().toISOString()`, speed/HR keep nullable defaults and the existing numeric altitude default stays native-specific. Native routes page by ascending index in batches of 250 with an overflow probe. Cancellation, limits and underlying errors propagate. An absent completion marker retains historical behavior. An explicit false marker or a short read against a known parent count yields partial geometry. HR reads concatenate ascending chunks. Native/Web split docs retain their IDs, mile keys, sample counts and basis fields for the existing merge and freshness checks. Manual parents skip detail. The route cache, in-flight requests, session epoch and persistent caches stay with their existing callers. [Legacy adapter](../../src/utils/legacyWorkoutDetail.ts)

## Physical stores

Candidate templates below use **W** = `users/{uid}/healthWorkouts/{workoutId}`, **B** = `garminPrivate/{uid}`. B is a document path prefix, not a client API. Intermediate ancestor documents need not exist. Server resolves uid. All new B descendants are inaccessible to browser/native SDKs. Sizes below are **design envelopes per document**, not measured Firestore writes. Enforce actual encoded size and field-count budgets before write. Lifecycle for all health-derived data, old generations, backups and orphans requires G17. Durable original bytes additionally require D05. Index details and reader roles are specified in [security and operations](GARMIN_SECURITY_AND_OPERATIONS.md#firestore-access-and-index-proposal).

| Store / exact candidate path | ID, schema and typical budget | Access, query, writer, lifecycle and compatibility |
| --- | --- | --- |
| W (existing) | Stable workout ID. Existing summary plus dictionary W additions. Summary target ≤16 KiB before existing caches. | Existing date-range/list/detail reads. Server publishes provider-owned fields only, preserve native/manual writers and authorized cache fields. No staged parent in shared query. |
| W/route/{pointId}, W/hrStream/{chunkId}, W/mileSplits/{splitId} (existing) | Native point ID, padded HR index, opaque split ID respectively. Point index/lat/lng/timestamp/altitude/speed/hr, ordered chunkIndex + samples[{t:Timestamp,hr}], mile/avgBpm/sampleCount plus Web pace/basis. Small point/split docs, variable HR chunks. | Current native upload/Web enrichment; route order index, HR order chunkIndex, split merge by mile. Preserve all historical readers, storage and lifecycle. No Garmin per-point mirror. |
| users/{uid}/healthMetrics/{date} (existing) | ISO date ID and date field, MEA flat optional fields. Separate singleton hourlyHeartRate has hour averages/counts and periodDays. Existing size varies. | Native remains writer. Historical date queries remain. Resolve future dates using overlay below. Never write a Garmin observation directly over this native ledger. |
| B/activityMappings/{claimKey} | Keyed digest of scoped identity. Canonical row stores I fields plus linkState, mappingRevision and createdAt. Rotation alias rows reference the stable canonical key in the same collection. ≤2 KiB per row. | Transactional key get/create, review controls relink with expected version. Preserve canonical mapping and alias continuity across rotation, pauses and reversals under approved lifecycle. |
| B/workouts/{workoutId}/generations/{gen} | Opaque unique gen, immutable manifest defined below. ≤32 KiB including bounded part directory. | Server key reads and create-only stage. Active pointer in W controls reads. Prior generations retained for approved rollback window, prune only unreachable generations. No client manifest. |
| B/workouts/{workoutId}/generations/{gen}/chunks/{part} | Fallback only. Zero-padded ordinal, firstOrdinal, count, sha256, encodedBytes, payload (bytes of compressed normalized part). | Server create-only bounded chunk; exact key reads from manifest; ignore unreachable partial generations. Index-free payload. Same logical decoder as objects. |
| B/observations/{obsKey} | Keyed digest of provider/account/day/metric/definition. provider, sourceDate, metric, definition, state, optional value/unit, observedAt, sourceUpdatedAt?, revision, provenance, priorRevision?. ≤8 KiB. | Server compare-and-set complete metric observation, by key for resolution. Never append an unbounded sample array. Persist the accompanying immutable version for the approved rollback horizon. |
| B/observations/{obsKey}/versions/{rev} | Immutable copy of normalized observation keyed by revision, same ≤8 KiB budget. | Server creates version and updates head by compare-and-set. Exact-key read for authorized correction/restore, no client reads or payload indexes. G17 governs retention of referenced rollback versions. |
| users/{uid}/resolvedHealthDays/{date} | ISO date; date, policyVersion, projectionRevision, metrics map of resolved cells {state, value?, unit, sourceProvider, definition, observationRevision?}. ≤16 KiB. | Server replace whole resolved projection transactionally for a date; owner date-range read. If multiple writes race compare observation and policy revisions, retry. Legacy view translates units/keys. |
| B/policies/{version} | Append-only version ID, effectiveFrom, zone, metricOwners, categoryModes, goalVersion, supersedes?, approvedAt. ≤8 KiB. | Server loads by approved version/effective date. Reversal records another version. Project safe subset to native/status. References approved healthGoals history, no implied new goal. |
| users/{uid}/integrationStatus/garmin | Fixed ID. connection, keyExpiryState, keyExpiresAt?, lastAttemptAt?, lastSuccessAt?, categories, ownershipSummary, pauseState, reviewCount, errorClass?, correlationId?. ≤4 KiB. | Server overwrites sanitized snapshot, verified owner get by ID. Independent category success/freshness. No credentials, object refs, raw IDs or response text. |
| B/syncState/{category} | Category singleton. cursor, window, overlapStart, pageToken?, fence, leaseUntil, workerKey?, policyVersion, lastCompleteAt?, paused. ≤4 KiB. | Transactional CAS by key. Private worker checkpoint and fence persist across invocations. Expired lease may be reclaimed. Never copy native syncedAt. |
| B/jobs/{jobKey} | Stable digest of operation + identity + requested revision/window; category, state, expectedRevision, fence, attempts, nextAttemptAt, outcome?, candidateGen?, correlationId. ≤8 KiB. | Server gets by key or queries ready work. Deduplicate retries. Retain terminal receipts for approved reconciliation/replay period. |
| B/jobs/{jobKey}/pages/{pageKey} | Hash of bounded window + cursor/offset. Fields pageOrdinal, requestBasis, returnedCount, uniqueClaimCount, nextCursor?, terminal, completeAt. ≤2 KiB; no raw page body. | Server creates receipt after all page identities have durable processing receipts. Read by key on resume; unacknowledged page is re-enumerated idempotently. Same approved lifecycle as parent job. Exempt cursor/hash fields from indexing. |
| B/reviews/{reviewKey} | Stable ordered pair of opaque claim/workout keys and case type; candidate IDs, reasonCodes, evidenceRevision, decision, priorLink?, revision, decidedAt?. ≤4 KiB. | Server serves owner-redacted review view; CAS resolve/dismiss/undo. Exclude raw identifiers from client. Preserve dismissal history independently of later measurement changes. |

Native category/checkpoint implementation should keep device-specific state separate from server-only Garmin state. See [native synchronization](GARMIN_SYNC_AND_MIGRATION.md#native-checkpoint-and-controls).

## Generation and revision contract

A staged manifest is immutable. The actual active pointer and job receipt establish the commit outcome. A restore references its earlier immutable manifest with a new parent publicationRevision; the manifest retains its original intended revision.

The private manifest snapshots W's workoutId, claimKey, namespace, sourceProvider, importVersion, importedAt, sourceUpdatedAt if supplied, sourceRevision, sourceDate and sourceTimeZone if known. Required fields include fitSha256 (extracted member), normalizedSha256, parserVersion, fitProfileVersion (file header, separate from SDK version), normalizerVersion, streamSchemaVersion, clockPolicyVersion, classificationVersion, counts, coverage, density, timingBasis, distanceBasis, compressedBytes, uncompressedBytes, storageKind, parts, publicationRevision (intended next revision), validationState and complete. Optional archiveSha256 verifies a particular transport only. M also holds optional summary fields defined above. No requirement to store the file with its checksum.

For each part record ordinal, record range or section, byte sizes, SHA-256 of encoded bytes, plus private object key **and exact GCS generation** or chunk ID under the enclosing gen. Set an upper bound on part count/directory bytes and reject overflow or use a separately versioned paged directory before supporting larger files. Readers verify ordering, bounds, count, length and checksum. A complete manifest names only verified bytes. Publication eligibility also needs passing identity, clock, class and access gates. Public visibility comes solely from W's atomic pointer.

Compute sourceRevision = SHA-256 over a versioned canonical tuple of namespace, stable canonical claim (resolved through any key alias), selected authoritative detail fields and extracted FIT hash. Track source update time separately for recheck triggers, ignore retrieval time and ZIP timestamp churn. Hash deterministic UTF-8 JSON (RFC 8785 canonicalization, no non-finite numbers) over the normalized logical envelope **before** gzip. Use integer UTC milliseconds, source ordinals, no formatting/measurement rounding except declared unit/precision rules. Include algorithm/policy versions in the generation input key alongside both hashes. Changing compression/layout alone can create a storage generation without claiming a provider correction. Hash exact bytes, compare materially equivalent endpoint values only under field-specific validation. A rollback republishes the selected prior content with a fresh monotonic parent revision.

## Daily observation dictionary

All metric entries share the observation schema above. Resolve by metric, source day, definition and approved effective date. Before that date preserve the original Apple value, goal and denominator. After it accept only the designated source for that metric. No implicit fallback. A correction replaces the same observation by revision and re-resolves that day under its recorded policy. Conflicting same-source observations remain in review or use an approved deterministic source precedence (prefer complete V2, cross-check V1, never add them). A late failed request records an attempt; it cannot erase a verified measurement. If last-known data is shown as stale, label its as-of time and exclude it from fresh scoring. Apply these rules to every row.

| Metric key and canonical unit | Current input → proposed primary on approved dates | Provider observation / definition, eligibility and goal |
| --- | --- | --- |
| steps (count) | Apple steps → Garmin | V2 movement.steps.value or totalSteps, valid daily total. Future steps ring. |
| activeKcal (kcal) | Apple move_calories → Garmin | calories.burnedActive / activeKilocalories, distinct from resting/total and activity energy. Definition comparison G19. Future energy ring. |
| moderateMinutes, vigorousMinutes (min) | New → Garmin | V1 moderateIntensityMinutes/vigorousIntensityMinutes or corresponding V2 intensityMinutes components, keep separately. |
| weightedMinutes (weighted min) | New → Training Web from Garmin | Require both measured components; moderateMinutes + 2 × vigorousMinutes. Zero in both is measured zero. Goal policy G21. |
| exerciseMinutes (min), standHours (stood hours) | Apple exercise_mins, stand_hours → historical Apple | Preserve old ring definitions. Retire standing prospectively and close historical exercise applicability at agreed cutover. Neither receives Garmin intensity. |
| sleepHours (h), awakeMinutes (min) | Apple sleep_total_hours/sleep_awake_mins → gated Garmin | Main sleep and awakeSleepSeconds, separate napTimeSeconds; no cross-source addition. Candidate hours/minutes conversion requires populated nights and date/window validation G04. Only accepted sleep duration can feed ring. |
| sleepStart, sleepEnd (UTC instant) | Apple sleep_start/sleep_end → gated Garmin | Keep original typed GMT/local field in approved observations until encoding verified. Legacy projection ISO UTC. Night ownership, DST and midnight require G04/G18. |
| sleepStages (durations per stage), sleepScore (provider score) | New provider-qualified → gated Garmin | Await populated stage keys, units and score scope. No production normalization or score from nextSleepNeed/placeholder. No ring for score. |
| restingHr (bpm), vo2Max (mL/kg/min) | Apple resting_hr/vo2_max → gated Garmin | Daily restingValue and sport-qualified generic.vo2MaxPreciseValue (rounded fallback labelled). Distinct source series. Never reset configured load/HR anchors. |
| weightLb (lb), bmi (kg/m²) | Independent Apple weight_lbs/bmi → retain Apple | Garmin weight/all and range with USER_SETTING metadata: schema/magnitude and scale provenance unresolved. Do not convert, replace, or infer a weigh-in. G06. |
| brushCount (count), brushMeanMinutes (min) | Apple brush_count/brush_avg_duration_mins → retain Apple | Native dental count/mean. Garmin unsupported; no fabricated observation or new goal. |
| hourlyHr (bpm plus count/hour) | Apple sedentary-filtered singleton → retain Apple | Garmin dailyHeartRate epoch-ms/bpm rows include gaps and lack sedentary flags. Optional separate all-day series with source/window/zone. Never fill absent hours. |
| overnightHrv (ms candidate), hrvBaseline (provider bounds), hrvStatus (enum) | New → gated Garmin | Dedicated HRV returned 204. Hold field typing/conversions, baseline units and status mapping until actual populated observations G05. No readiness scoring. |
| bodyBattery (provider 0–100), stress (provider scale), respiration (breaths/min) | New → optional Garmin | Partially observed daily series/summary. Decode Body Battery by descriptors, preserve time and partial day; ordered daily stats for stress/respiration only as supported. No new ring. |
| fitnessAge (provider years), spo2 (percent if measured) | New → optional only | Fitness-age result observed, processing needs separate scope. SpO₂ measurements absent; altitude/environment data cannot stand in. |

State enum **measured, measuredZero, unsupported, missing, pending, failed, stale**. Measured numeric zero must carry measuredZero and value 0. Other measured values can be typed categories/instants. Unsupported is a definition/capability decision; missing is a completed eligible lookup without evidence; pending is an expected incomplete day/night; failed is an unsuccessful attempt; stale references a prior verified value with its original observation time. Unknown states cannot produce a numeric goal result. A 204 or null is classified from endpoint, date and completeness. Owner must approve prospective scoring. [Ring policy](GARMIN_SYNC_AND_MIGRATION.md#goals-and-reporting)

### Resolver transaction and day ownership

Use the provider's explicit calendarDate when present. Scope activities to their verified source-local start day, preserve the actual instant and source zone, and resolve reports using the approved reporting calendar. A provider night has its own definition of assigned day. Ambiguous midnight, DST fold, travel or duplicate local hour remains pending for the affected calculation until G04/G18. Never reinterpret an unqualified local timestamp as UTC. Native legacy dates retain MEA's historical date keys.

After a successful fetch, validate the definition/unit and revision, write the immutable observation version plus current head conditionally, then enqueue date resolution. A resolver reads head revisions, policy and the previous projection in one transaction and replaces the whole output map, incrementing projectionRevision. If projection covers an Apple-owned field, its measured/unavailable state must come from the authorized native observation or a bounded snapshot of the eligible MEA daily row. Legacy mixed-source aggregates with unknown provenance cannot masquerade as independent Apple. Serialize per category/day or compare source update and observation sequence so a delayed response cannot revert a newer result. An explicit successful provider correction can withdraw a value; a failed request changes freshness only. A missing projection on a managed date returns pending, never implicit legacy fallback.

## Synthetic document excerpts

These are projections of selected fields, not complete serialized manifests. IDs and dates are invented. The first pair joins on canonical ID and generation. These hypothetical values exercise the reader contract, including a generation with no GPS or HR; they do not expand the approved class list. The second pair illustrates a measured zero. Timestamps shown in ISO notation stand for Firestore Timestamps where specified.

```json
{"workoutId":"w_example","sourceProvider":"garmin","sourceName":"Garmin","activityType":"running","displayType":"Run","isRunLike":true,"activeGeneration":"gen_example","publicationStatus":"published","publicationRevision":1,"sourceDate":"2040-01-02","sourceTimeZone":"Etc/UTC","startDate":"2040-01-02T10:00:00Z","endDate":"2040-01-02T10:10:00Z","durationSeconds":600,"distanceMeters":1609.344,"distanceMiles":1,"avgPaceSecPerMile":600,"avgSpeedMPS":2.68224,"hasRoute":false,"routePointCount":0,"hasHRStream":false}
```

```json
{"workoutId":"w_example","claimKey":"claim_example","publicationRevision":1,"storageKind":"gcs","streamSchemaVersion":1,"timerSeconds":600,"elapsedSeconds":600,"counts":{"records":2,"gps":0,"hr":0,"laps":1,"events":0,"sessions":1},"timingBasis":"timer","distanceBasis":"device","validationState":"verified","complete":true}
```

```json
{"provider":"garmin","sourceDate":"2040-01-02","metric":"vigorousMinutes","definition":"garmin.daily.v1","state":"measuredZero","value":0,"unit":"min","observedAt":"2040-01-02T23:55:00Z","revision":"obs_example","provenance":"dailyV2"}
```

```json
{"date":"2040-01-02","policyVersion":"policy_example","projectionRevision":1,"metrics":{"vigorousMinutes":{"state":"measuredZero","value":0,"unit":"min","sourceProvider":"garmin","definition":"garmin.daily.v1","observationRevision":"obs_example"},"weightedMinutes":{"state":"pending","unit":"weighted min","sourceProvider":"garmin","definition":"moderatePlusDoubleVigorous"}}}
```

### Reproducible detail and private manifest example

Synthetic version 1 uses two distance observations exactly ten minutes apart. The JSON presentation below is formatted for review. Hash the canonical uncompressed envelope, independent of indentation. Compressed bytes in this example use gzip level 9 and mtime 0; header variation across compressors may change the part checksum while preserving normalizedSha256. The FIT digest is illustrative (SHA-256 of the literal ASCII string `illustrative input identity only`). No FIT file was accessed or generated for this example. The private manifest and object reference are never browser DTOs.

```json
{
  "schemaVersion": 1,
  "records": [{"ordinal":0,"tMs":2209111200000,"distanceM":0},{"ordinal":1,"tMs":2209111800000,"distanceM":1609.344}],
  "laps": [{"lapIndex":0,"sessionIndex":0,"startMs":2209111200000,"timerSeconds":600,"elapsedSeconds":600,"distanceM":1609.344}],
  "sessions": [{"sessionIndex":0,"startMs":2209111200000,"timerSeconds":600,"elapsedSeconds":600,"recordedDistanceM":1609.344,"sport":"running"}],
  "events": [],
  "pauseIntervals": [],
  "coverage": {"gps":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"hr":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"power":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"stepLength":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"groundContact":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"verticalOscillation":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"verticalRatio":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"distance":{"validCount":2,"eligibleRecordCount":2,"availability":"measured"},"pauseState":"unresolved"}
}
```

```json
{
  "workoutId": "w_example",
  "claimKey": "claim_example",
  "namespace": "garmin.personal.v1",
  "sourceProvider": "garmin",
  "importVersion": "1",
  "importedAt": "2040-01-03T01:00:00Z",
  "sourceDate": "2040-01-02",
  "sourceTimeZone": "Etc/UTC",
  "sourceRevision": "48e68b91b940e0be40a86c29d090321d1b9eface18fe90d8daf773ffb0f704e4",
  "fitSha256": "78186a9f94eb62699ca0638f734997126ce900f3b125c83ccaa5c6194286829d",
  "normalizedSha256": "86b4dc44ca740ab6e853e05852e804c5f020c66cff8b3c4da06e9ba5d24a0ffa",
  "parserVersion": "21.222.0",
  "fitProfileVersion": "21.184",
  "normalizerVersion": "1",
  "streamSchemaVersion": 1,
  "clockPolicyVersion": "1",
  "classificationVersion": "1",
  "providerType": "running",
  "environment": "unknown",
  "sessionCount": 1,
  "timerSeconds": 600,
  "elapsedSeconds": 600,
  "counts": {"records":2,"gps":0,"hr":0,"laps":1,"events":0,"sessions":1},
  "coverage": {"gps":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"hr":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"power":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"stepLength":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"groundContact":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"verticalOscillation":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"verticalRatio":{"validCount":0,"eligibleRecordCount":2,"availability":"missing"},"distance":{"validCount":2,"eligibleRecordCount":2,"availability":"measured"},"pauseState":"unresolved"},
  "density": {"medianPositiveDeltaSeconds":600,"maxPositiveDeltaSeconds":600,"duplicateTimes":0,"spanSeconds":600},
  "timingBasis": "timer",
  "distanceBasis": "device",
  "compressedBytes": 339,
  "uncompressedBytes": 1100,
  "storageKind": "gcs",
  "parts": [{"ordinal":0,"section":"envelope","firstOrdinal":0,"count":2,"compressedBytes":339,"uncompressedBytes":1100,"sha256":"718ce8059467a4233c379bac943f3d5a1b776d1565b01bebfdf247204232e9b9","objectKey":"synthetic/gen_example/0000.gz","objectGeneration":"1"}],
  "publicationRevision": 1,
  "validationState": "verified",
  "complete": true
}
```
