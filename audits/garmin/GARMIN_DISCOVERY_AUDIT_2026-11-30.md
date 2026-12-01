
# A. Executive assessment

Direct Garmin integration is feasible. The system is conditionally ready for a live API proof of concept, but production implementation should wait for export validation and several architecture decisions.

The recommended direction is direct Garmin Personal API ingestion through a server adapter, combined with selective MEA synchronization for independently sourced Apple Health data. Preserve existing workout identities, historical records, overrides, shoes, plans, race associations, and analytical formulas.

For detailed activity data, prefer a hybrid design:

- Firestore for normalized summaries, synchronization status, manifests, and compact analytical results.
- Private object storage for original activity files and normalized detailed streams.
- Compatibility adapters supporting existing Firestore route points and HR chunks.
This recommendation is conditional on live export tests, retention terms, infrastructure configuration, and measured parser behavior.

The most significant findings are:

- Garmin imports must not casually populate the existing workout syncedAt field. MEA uses the maximum value across all workout documents as its incremental discovery checkpoint. A Garmin import could advance that checkpoint and suppress discovery of older HealthKit workouts.
- Production contains newer persisted shoe-assignment behavior than the working checkout. Migration work must preserve production’s automatic assignments, removal history, manual precedence, and historical assignments to retired shoes.
- Existing cache freshness contracts are insufficient for provider corrections. Point counts and completion flags help with growing uploads but do not reliably identify equal-count edits, shrinking streams, or corrected daily values.
- Garmin intensity minutes, sleep, resting HR, VO₂ max, and active calories require explicit definition handling. They should not silently inherit Apple measurement semantics.
- The checked-in Firestore rules contain a broad authenticated-read rule. The repository explicitly warns that these rules may differ from deployed Console rules. Production exposure is unverified; server-only integration state requires a deployed-rules review.
- Garmin’s documented Personal API supports original activity downloads as ZIP archives. Actual Forerunner 265 FIT contents, historical availability, export parity, quotas, and several proprietary metrics remain unverified.
Evidence labels used throughout:


| Label | Meaning |
| --- | --- |
| C | Verified from inspected source code |
| O | Verified from official external documentation |
| R | Verified through read-only infrastructure inspection |
| I | Architectural inference or recommendation |
| L | Requires live Garmin validation |
| P | Requires product-owner approval |

No repository files, production data, infrastructure, credentials, rules, or indexes were changed.


# B. Verified system baseline


## Repository and deployment versions


| Area | Verified baseline |
| --- | --- |
| Training Web checkout | /Users/johnfolstrom/Desktop/Apps/training-web |
| Originally expected Web path | /Users/johnfolstrom/Desktop/training-web does not exist |
| Web origin | https://github.com/cgradbad89/training-web.git |
| Web branch | hub/glance-training-targets |
| Web checkout HEAD | c63bae2033bccfe01c637f40363794ae7156cb36 |
| Web package version | 0.1.0 |
| Production deployment | Vercel production deployment, READY, aliased to training-web-rho.vercel.app |
| Production Git revision | 82463d6b141df3408110a17d86261c0123d7a226, main, November 28, 2026 |
| Production commit subject | “Show retired shoe assignments in run history (#103)” |
| MEA checkout | /Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard |
| MEA origin | https://github.com/cgradbad89/MEA.git |
| MEA branch / HEAD | main / d25c4bb96c38fc5276402ce82813acfc1d732471 |
| MEA app version | Marketing version 2.2, build 1 |
| MEA remote freshness | Not independently verified; connected repository lookup was unavailable |
| Installed iPhone build | Not verified |

The production commit was available in the local Git object database and inspected without switching branches or fetching. Its differences from the checkout include the newer shoe behavior described below. C/R

Pre-existing untracked content was preserved:

- Web: audits/, docs/hub-discovery.md
- MEA: Diagnostics/

## Frameworks and dependencies


| Component | Verified version or configuration |
| --- | --- |
| Next.js | 16.3.2 |
| React | 19.2.4 |
| TypeScript | 5.9.3 |
| Firebase Web SDK | 12.11.0 |
| Firebase Admin SDK | 13.7.0 |
| AI SDK | 7.0.70 |
| Vitest | 4.1.2 |
| Vercel project runtime | Node.js 24.x |
| Vercel region | iad1 |
| Native target | iOS 17; Swift project language setting 5.0 |
| Native HealthKitSync package | Swift tools 5.9; iOS 16/macOS 12 minimum |
| Firebase iOS dependency | 12.10.0 |
| Google Sign-In dependency | 9.1.0 |
| Existing FIT/ZIP parser | No applicable installed parser identified |

Versions came from source, lockfiles, installed Web packages, or Vercel metadata—not assumptions about current package releases. C/R


## Current architecture

    ```mermaid
    flowchart TD
    AW[Apple Watch] --> IP[iPhone / HealthKit]
    OTHER[Other HealthKit sources] --> IP
    IP --> FG[MEA foreground sync]
    IP --> BG[MEA observers and background tasks]
    AUTH[Firebase Authentication] --> FG
    AUTH --> BG
    FG --> FS[User-scoped Firestore]
    BG --> FS

    LEG[Legacy Strava collection] --> FS
    MAN[Web manual activities and overrides] --> FS

    AUTH --> WEB[Training Web authorized app]
    FS --> PROVIDERS[Shared providers and session caches]
    PROVIDERS --> PAGES[Dashboard / Runs / Health / Plans / Races / Shoes]
    PROVIDERS --> DERIVED[Load / splits / PRs / routes / predictions]
    DERIVED --> FS
    PROVIDERS --> CONTEXT[Derived Coach context]
    CONTEXT --> API[Authenticated Coach server route]
    API --> AI[AI provider]

    CRON[Existing scheduled capture route] --> CAP[Prediction evidence capture]
    CAP --> GCS[Private object storage]
    ```
Ownership is user-scoped in application paths. Most workout and daily-health acquisition occurs on the iPhone. Much analytical enrichment occurs in the Web client and can persist derived fields. The Coach server authenticates requests, while its workout/health context is substantially assembled by the client. C

The existing scheduled prediction-capture infrastructure demonstrates a private object-storage pattern, but does not establish authorization or suitability to store Garmin files in that bucket. Its IAM, retention, and actual runtime operation were not independently audited. C/I


## Authentication, providers, and caches

- The Web app uses Firebase Authentication and an owner authorization boundary based on normalized, verified email.
- Server routes verify Firebase tokens and owner authorization separately.
- Firebase Admin credentials are server-side; Admin operations bypass Firestore rules.
- Browser Firestore uses persistent multi-tab caching.
- Shared workout/health providers reduce duplicate subscriptions.
- Health data is loaded when relevant functionality becomes active.
- Route reads are demand-driven; current documentation explicitly avoids eager full-route loading on Runs and automatic route previews.
- Route-start caching, full-route caching, split caching, aggregated insights, and physiology evidence caches have different freshness rules.
- The authenticated app mounts automatic analytical writers. Opening it for an audit could therefore trigger writes; no authenticated browser session was used. C

## MEA synchronization lifecycle

The authoritative implementation is [HealthKitSyncService.swift](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift).


| Area | Current behavior and implications |
| --- | --- |
| Authorization | Requests HealthKit read access; does not require HealthKit write authorization for this pipeline |
| Historical discovery | Starts from 2019 and inserts missing HealthKit UUIDs |
| Incremental discovery | Uses maximum Firestore workout syncedAt, then queries workouts starting after a 24-hour overlap |
| Anchored synchronization | No HealthKit anchored-query cursor found for this Firestore discovery path |
| Recovery | Recent-missing synchronization and a separate recent workout-detail recovery queue |
| Summary writes | Merge writes in batches of 20; optional source values omitted when unavailable |
| Routes | Reads the first returned HKWorkoutRoute; writes one document per point |
| Route pacing | Groups of 100 point writes with approximately one-second pauses between groups |
| Route recovery | Replays from the beginning; reads existing ranges; no persisted per-route upload checkpoint |
| HR alignment | Nearest HR within ten seconds for route-associated HR |
| HR streams | Up to 500 samples per chunk; chunks ordered by index |
| Stream pacing | Groups of up to 100 chunk documents with pauses |
| Completeness | Route time/distance checks, stale-tail guards, flags, and point counts |
| Background execution | Observer delivery, background refresh/processing tasks, foreground continuation, cancellation and protected-data/authentication checks |
| Background limits | Work may stop before detailed data completes; submitted writes can still finish |
| Retry handling | Transient retries and later recovery opportunities; local concurrency guards are not distributed locks |
| Daily metrics | Recent-window gap filling plus today/yesterday updates; separate full-history behavior |
| Hourly HR | Thirty-day aggregation with a six-hour throttle |
| Category controls | No complete independently configurable per-category synchronization policy found |
| Source filtering | Workout discovery does not exclude Garmin-mirrored HealthKit workouts by source bundle |
| Diagnostics | Diagnostic and recovery facilities exist; their presence does not prove installed-device completion |


### Critical checkpoint issue

[Incremental discovery (line 213)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:213) and [checkpoint lookup (line 1047)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1047) use a shared collection watermark.

Required constraint: until MEA is changed to a provider-specific checkpoint, new Garmin documents should use separate ingestion timestamps rather than writing the native syncedAt watermark. Web adapters can supply a logical freshness value without persisting a misleading HealthKit synchronization timestamp. C/I


## Current issues versus historical fixes


| Finding | Classification |
| --- | --- |
| Background execution can leave summaries available before routes/HR finish | Current architectural limitation; frequency unmeasured |
| Route completion flags and point-count freshness checks | Existing mitigation; do not report as absent |
| Recovery independent of newly inserted summaries | Existing mitigation |
| Shorter replacement streams and stale tails | Guarded by native code; not a full versioned replacement protocol |
| Equal-count route edits | Current freshness gap |
| HR stream revisions/sample-count manifest | Not present as a comprehensive contract |
| Split module cache | Keyed by UID/workout rather than detailed-data revision |
| Best-effort density checks | Potential conflict with legitimate Garmin Smart Recording |
| Streamed load gap cap | Can alter sparse-recording integration |
| Shared syncedAt checkpoint | Current migration hazard |
| Missing health fields retaining stale values during merge | Current behavior requiring source-aware resolution |
| Workout list limit of 1,000 | Existing scalability boundary |
| Firestore quota pressure | Structural risk; actual consumption not measured |
| Duplicate provider copies | Existing detectors do not provide comprehensive cross-provider reconciliation |
| Hourly HR source semantics | Apple-specific; Garmin replacement is not equivalent |
| Native date-key formatting | Static timezone mismatch risk; runtime impact unverified |

The daily date-key helper formats a local start-of-day value using an ISO formatter without an explicit matching timezone. This can produce a different calendar date in some timezones. Treat this as a source-level concern requiring travel/DST fixtures, not an observed production incident. C/I


## Documentation discrepancies

- Historical MEA handoff documentation describes an earlier Strava-oriented system and absence of the current HealthKit Firestore writer. Current source clearly implements that writer.
- The Web checkout and older documentation describe earlier shoe behavior. Production persists automatic assignments and rule-removal history.
- Older descriptions of Coach context omit resting HR; current context includes both max and resting HR.
- Manual performance infrastructure remains in the repository but is retired/unmounted. Garmin ingestion must not reactivate it.
- Checked-in Firestore rules are historical; repository instructions identify Console rules as authoritative.
- Native rule documentation describes desired modular boundaries; actual synchronization responsibilities remain concentrated in the service.
- Existing historical test counts are not current-session test results.

# C. Current data dictionary

This is a source-derived schema inventory, not a scan of production documents. Optional and legacy fields can coexist.

Unless stated otherwise, collection paths are below users/{uid}/.


## Firestore inventory


| Path | Identity / content / type | Writers → readers | Growth and query considerations |
| --- | --- | --- | --- |
| healthWorkouts/{id} | HealthKit UUID; manual_… for manual entries. Normalized summary plus Web-derived fields | MEA/manual workflow/Web enrichment → shared workout provider, pages, models, Coach | Grows per activity; start-date ordering/ranges; top-1,000 consumer boundary |
| healthWorkouts/{id}/route/{index} | Zero-padded six-digit ID; numeric index, coordinates, altitude, timestamp, optional speed/HR | MEA → routes, maps, splits, load, GAP, best efforts | One document per point; ordered by index |
| healthWorkouts/{id}/hrStream/{chunk} | Four-digit ID; chunk index and sample array containing timestamp t, integer hr | MEA → streamed load, physiology evidence | Up to 500 samples/document; ordered by chunk index |
| healthWorkouts/{id}/mileSplits/{mile} | Native IDs zero-based/padded; mile field one-based; native HR and Web-derived split content | MEA/Web cache → run detail, HR targets, effort extraction | Merge by mile semantics, not assumed document ID |
| healthMetrics/{YYYY-MM-DD} | Date string and optional numeric health measures; ISO synchronization time | MEA → Health, Dashboard, insights, Coach | Approximately one document/day; ordered/ranged by date |
| healthMetrics/hourlyHeartRate | Hour-indexed averages/counts, Timestamp update time, numeric period | MEA → hourly HR presentation/analysis | Singleton; lacks date, so excluded from date-ordered daily queries |
| healthGoals/{id} | Effective date, creation time, five metric weekday-goal maps | Web → ring goal resolution | Append-style historical goal versions |
| settings/prefs | Owner preferences, configured HR/pace anchors and suggestions, presentation thresholds | Web → pages, load/zones/models | Singleton |
| settings/healthGoals | Goal/tolerance or range objects; warning/danger percentages; server update timestamp | Web → health KPI classification | Singleton; distinct from effective-dated ring goals |
| workoutOverrides/{workoutId} | Workout/user IDs, exclusion and reason, nullable distance/duration/type overrides, update time | Web → effective workout calculations | One per overridden workout |
| dismissedDuplicates/{pair} | Sorted workout IDs and dismissal timestamp | Web → duplicate suggestions | Pair ID concatenates sorted IDs; dismissal is not exclusion |
| shoes/{id} | Inventory, retirement, starting mileage, inline assignment rules | Web → Shoes and run history | Small inventory; rule arrays can grow |
| shoeAssignments/manual | Workout-ID map to shoe ID or explicit null | Web → assignment resolution | Singleton map; manual null is meaningful |
| shoeAssignments/automatic | Production: assignment map plus per-workout removal times | Web → assignment resolution/history | Singleton-map size must be monitored |
| shoeAssignments/rule-backup-{UUID} | Production: rule snapshot, capture time, affected assignments | Web transaction → removal/history workflows | Grows with rule-removal operations |
| Legacy shoe documents / shoeAutoAssignmentRules | Compatibility content | Legacy services → compatibility readers | Do not migrate solely from old comments |
| plans/{id} | Embedded weeks/entries; plan/race linkage, status, completion/matching state | Web → Plans, matching, adherence, insights | Whole-document growth; plan type defaults matter |
| halfMarathonRaces/{id} | Race metadata, target/result, linked activity/plan, evidence and confirmation history | Web → Races, models, plan linkage | Preserve historical IDs and evidence chronology |
| goals/{id} | Label, metric, target, date bounds, active state, created/updated timestamps | Web → goals | Soft-delete/active semantics |
| createdRoutes/{id} | Name, waypoints, snapped coordinates, distance, timestamps | Web → Routes | Coordinate arrays can approach document limits |
| insights/aggregatedStats | Version-6 derived aggregate payload and freshness metadata | Web → Dashboard/insights/models | Singleton; freshness depends on several inputs |
| performanceFeatures/{id} | Retained manual performance features | Retired/manual infrastructure | Preserve; do not activate through import |
| performanceState/current | Retained model state | Retired/manual infrastructure | Singleton |
| performanceSnapshots/{id} | Historical model snapshots | Retired/manual infrastructure | Preserve |
| Global stravaActivities/{id} | Legacy Strava summaries | Upstream writer unverified → remaining adapters | Activity of external synchronization unknown |

Repository helpers referencing runningPlans, runningShoes, or races do not establish those as current canonical Web collections.


## Workout field dictionary

The principal normalized type is [HealthWorkout (line 20)](/Users/johnfolstrom/Desktop/Apps/training-web/src/types/healthWorkout.ts:20), converted by [docToHealthWorkout (line 130)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthWorkouts.ts:130).


| Fields | Persisted meaning and type | Principal consumers |
| --- | --- | --- |
| workoutId | String identity; often derived from document ID | Every association and cache |
| source, sourceName, sourceBundle | Native provenance; raw writer can contain fields absent from the Web interface | Source display, diagnostics, future deduplication |
| entrySource, customTitle, notes | Manual provenance/title/notes; entrySource: "manual" controls edit/delete eligibility | Manual activity workflow, lists/details |
| createdAt, updatedAt, syncedAt | Mixed source timestamps converted to Dates; native checkpoint uses persisted syncedAt | Freshness, shoes, caches, synchronization |
| name, activityType, displayType, isRunLike | Normalized display/classification; name equals display type in ordinary native records | Runs/Workouts routing, load factors, matching |
| startDate, endDate | Firestore timestamps converted to Dates | Calendar, week matching, weather, races, all time-series |
| durationSeconds | Native HKWorkout.duration; active duration | Pace, load, matching, model evidence |
| distanceMiles, distanceMeters | Numeric distance; meters can be absent/null | Mileage, pace, shoes, races, goals, PRs |
| avgPaceSecPerMile, avgSpeedMPS | Duration/distance-derived values | Lists/details, zones, matching, predictions |
| calories | Numeric workout energy | Workout display/context |
| avgHeartRate | Nullable average HR | Load fallback, HR gates, context |
| Maximum workout HR | No corresponding canonical field in current HealthWorkout interface/native summary contract | Do not invent an existing dependency |
| cadenceSPM | Nullable cadence | Run detail/analysis |
| elevationGainM | Nullable ascent | Detail, route/hill context |
| hrDriftPct | Nullable native-derived drift | Detail and analytical evidence |
| efficiencyRaw, efficiencyScore | Legacy native-derived values | Retained compatibility fields; current UI helpers removed |
| hasRoute, routeComplete, routePointCount | Route availability, upload-completeness hint, native point count | Route reading and freshness gates |
| hasRouteHR, hasHRStream | Raw/native detail availability markers | Recovery and streamed-load selection |
| hasMileHRSplits, mileSplitsNotApplicable | Native split completion/applicability | Recovery and split availability |
| hrBackfillFirstAttemptAt | Native recovery bookkeeping timestamp | Backfill horizon control |
| routeCacheBasisPointCount | Point-count basis for route-derived parent caches | Detail cache gate |
| trainingLoadV2, trainingLoadMethod, trainingLoadBasisComplete | Nullable derived load; method enum; completion basis | Load, CTL/ATL/TSB, insights, plans, models |
| bestEfforts | Standard-distance times/null plus computation version, count/completion/distance basis and verification attempts | PRs, best-effort/model evidence |
| prBadges | Derived string labels | Lists/details |
| weather | Temperature/feels-like °F, humidity, wind mph, dew point °F, condition text/code, fetch time | Detail and contextual analytics |
| routeClusterId | Derived deterministic cluster identity | Route performance |
| overlayChartCache | Distance miles, nullable pace/HR/GAP arrays, elevation feet, source count, computation time | Detail charts |
| gapSecPerMile, gapNetRiseM, gapAggregateGradeFlat | Derived GAP, nullable net ascent, flat-grade classification | Detail KPI/cache-hit display |
| zoneBreakdown | HR/pace buckets, max/resting HR basis, HR-model version, threshold pace, computation time | Detail zones |
| simplifiedPath | Array of latitude/longitude pairs | Display-only map geometry |
| mileSplits on Web model | Transient hydrated splits; never a parent Firestore field | HR targets and effort extraction |

Important semantics:

- Missing routeComplete is treated as legacy-complete; false is a partial-upload hint, not a prohibition on showing available points.
- gapNetRiseM: null means a computed result without derivable net change; absence means not cached.
- Manual assignment null means intentionally unassigned.
- Nullable override fields mean use the original source value.
- Native merge writes omit some unavailable measurements, potentially retaining previous stored values.
- Type-required Web fields do not prove every historical Firestore document contains them.

### Detail documents


| Content | Current fields/semantics |
| --- | --- |
| Route point | index, lat, lng, altitude, timestamp, optional/null speed, optional/null hr |
| HR sample | Timestamp t, positive rounded integer hr; chunk ordering by chunkIndex |
| Native mile HR | mile, avgBpm, sample count, distanceMiles, isPartialMile, synchronization timestamp |
| Web split model | mile, segmentMiles, paceSecPerMile, isPartial, optional avgBpm |
| Best-effort metadata | Completion, point count, computation version, optional route distance and verification attempts |

Native replacement writes to a split document can erase Web-added fields. A future shared contract should prevent independent producers replacing each other’s fields.


## Daily health dictionary and lineage

All daily fields flow through HealthKitSyncService → healthMetrics/{date} → [healthMetrics service (line 18)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthMetrics.ts:18) → Health/Dashboard/insights/Coach.


| Field | Current measurement definition | Units / missing semantics |
| --- | --- | --- |
| date | Daily identity derived from local calendar boundaries | YYYY-MM-DD |
| steps | HealthKit cumulative statistics | Count; absent differs from measured zero |
| move_calories | HealthKit active-energy cumulative sum | kcal |
| exercise_mins | HealthKit Apple Exercise Time cumulative sum | Minutes |
| stand_hours | Count of stood-category samples | Count; not a Garmin active-hour metric |
| sleep_total_hours | Union of asleep intervals in noon-to-noon window; includes relevant asleep categories | Hours; not necessarily Garmin main-night sleep |
| sleep_awake_mins | Union of awake intervals | Minutes; no positive interval can be omitted rather than stored as zero |
| sleep_start | Selected evening/overnight in-bed/asleep start | ISO UTC string |
| sleep_end | Selected overnight asleep ending boundary | ISO UTC string |
| resting_hr | Latest daily resting-HR sample by end date | bpm |
| vo2_max | Latest daily cardio-fitness sample; historical pass also supported | mL/kg/min |
| weight_lbs | Latest daily body-mass sample | Pounds |
| bmi | Latest daily BMI sample | Dimensionless |
| brush_count | Oral-health session count | Sessions; no events can be absent |
| brush_avg_duration_mins | Mean elapsed brushing-session duration | Minutes |
| syncedAt | Daily synchronization metadata | ISO string |

hourlyHeartRate is materially different from a general daily HR stream:

- Thirty-day rolling aggregate by local hour.
- Excludes workouts with a ±30-second margin.
- Uses sedentary motion-context samples when sufficiently populated; otherwise uses an HR threshold fallback.
- Stores hourlyAvgBpm, sampleCount, updatedAt, and periodDays.
- Garmin daily HR does not establish equivalent motion-context data.
HealthKit aggregation lacks a complete per-field provider ownership contract. Garmin-mirrored and independently measured sources therefore need explicit filtering and resolution.


## Associations and domain invariants

Production shoes use:

- Manual assignments first, including explicit null.
- Persisted automatic {shoeId, ruleId} assignments.
- removedAt suppression history.
- Rule backups for explicit removal workflows.
- Rule timezone and assignment-start semantics.
- Historical visibility of retired shoes.
See the immutable production [assignment resolver](https://github.com/cgradbad89/training-web/blob/82463d6b141df3408110a17d86261c0123d7a226/src/utils/shoeAutoAssign.ts#L107).

Plans retain embedded entry identities, Monday-start weeks, individual matching/completion, and separate mileage adherence. A week’s mileage does not prove every planned workout was completed.

Race records retain explicit historical workout associations, confirmation history, and performance evidence. New provider IDs must not replace those existing IDs.


# D. Garmin API inventory

External documentation was verified on November 30, 2026.

The applicable product is the Garmin Connect Personal API, intended for personal account access. It is separate from business-program integrations and unofficial Garmin authentication. [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/), [FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/). O


## Authentication

- The owner creates a Personal API key through Garmin Connect after accepting the applicable terms.
- Documented key expiration choices are 30, 90, 180, or 365 days.
- The key is shown once.
- Exchange the key using Authorization: ApiKey … at: 
POST /personalapitoken-service/personal-api/personal-api-key/token
- Resource requests use Bearer authentication.
- Access tokens last up to 24 hours, bounded by key expiration.
- Obtain another token using the key; this is not a conventional refresh-token flow.
- Revoking the key invalidates associated access.
- Store credentials server-side, outside browser-accessible Firestore documents, logs, and Coach context.
- Exact token response handling should be validated using the official client and live response rather than inferred from the resource schema.
This is suitable in principle for this single-user personal application. Multi-user commercialization or redistribution would require a separate eligibility/terms assessment. [Official authentication guidance](https://developer.garmin.com/gc-developer-program/personal/personal-faq/). O/L


## Endpoint matrix

The published OpenAPI definition contains 28 GET paths. All rows below are Personal API endpoints using Bearer authentication. Shapes describe documented DTOs, not guaranteed populated fields on a particular watch/account. Most schema fields are optional.

Sources: [Swagger documentation](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/), [published schema bundle](https://developer.garmin.com/component---src-pages-gc-developer-program-personal-swagger-docs-js-7ced9e541531dfdd103f.js), [official Python client](https://github.com/garmin/connect-personal-api-python).


| GET path | Request / history | Documented response | Training Web use |
| --- | --- | --- | --- |
| /activity-service/activity/activityTypes/simple | No activity/date input | SimpleActivityTypeDTO[] | Versioned type mapping |
| /activity-service/activity/{activityId} | Integer activity ID | ActivitySummaryDTO, including summary, metadata, timezone and splits | Canonical activity summary and change checks |
| /activity-service/activity/{activityId}/workouts | Integer activity ID | ActivityWorkoutDTO[]; can be empty | Associated structured workouts/steps |
| /activitylist-service/activities/search/activities | Offset start; limit default 99; local start/end dates; sort; type/subtype; child exclusion; optional search/favorite/event, distance/duration/elevation/power filters | SummarizedActivityDTO[] | Discovery and reconciliation |
| /biometric-service/heartRateZones/v2 | Optional generateDefaults, default true | HeartRateZonesDTO[] | Optional comparison; preserve app anchors |
| /download-service/files/activity/{activityId} | Integer activity ID | ZIP, application/x-zip-compressed | Original-file acquisition |
| /fitnessage-service/fitnessage/v2/{calendarDate} | Date; fullHistoryScan default true; false limits scan to 28 days | FitnessAgeDTO[] | Optional contextual metric |
| /goal-service/goal/user/effective/weightgoal/{startDate}/{endDate} | Date range | UserGoalsRangeDTO | Optional Garmin-goal comparison |
| /hrv-service/hrv/{calendarDate} | Date | HrvChartDTO; 204 possible | Overnight HRV, baseline/status, readings |
| /hrv-service/hrv/daily/{fromDate}/{toDate} | Date range | HrvDailySummaryDTO; 204 possible | HRV trends |
| /metrics-service/metrics/maxmet/daily/{startDate}/{endDate} | Dates; optional sports | MaxMetDTO[] | Sport-specific VO₂ max |
| /nutrition-service/food/logs/{date} | Date; optional meal and include flags | DailyNutritionSummaryDTO | Outside migration scope; do not collect by default |
| /periodichealth-service/menstrualcycle/summary/{calendarDate} | Date | MenstrualCycleSummaryDTO | Outside requested scope |
| /periodichealth-service/menstrualcycle/dayview/{calendarDate} | Date and optional response/analysis controls | Detailed cycle DTO | Outside requested scope |
| /sleep-service/sleep/dailySleep | date | DailySleepDTO | Sleep, stages, score, naps |
| /sleep-service/sleep/dailySleepSummariesByDate | Start/end; maximum 31 days | DailySleepDTO[] | Sleep history/reconciliation |
| /userprofile-service/userprofile/settings | No date input | UserSettingsDTO | Units/profile/timezone context; minimize retained fields |
| /usersummary-service/stats/hydration/daily/{startDate}/{endDate} | Maximum 31 days | UserDailyHydrationDTO[] | Optional, outside core migration |
| /usersummary-service/stats/steps/daily/{startDate}/{endDate} | Maximum 28 days | StepsDailyStatDTO[] | Step trends |
| /usersummary-service/stats/stress/daily/{startDate}/{endDate} | Maximum 28 days | MultiValueWellnessChartItemDTO[] | Stress trends |
| /usersummary-service/usersummary/daily | calendarDate | UserDailySummaryDto | Daily wearable summary |
| /usersummary-service/v2/dailysummaries | Start/end; maximum one year | {data: UserDailySummaryV2DTO[]} | Daily movement, calories, HR, intensity and other summaries |
| /weight-service/weight/all/{startDate}/{endDate} | Local-date range; maximum 364 days | DateWeightDTO[] | Optional weight/BMI source |
| /weight-service/weight/range/{startDate}/{endDate} | Dates; includeAll default false | WeightRangeDTO | Daily weight summaries and neighboring observations |
| /wellness-service/wellness/bodyBattery/reports/daily | Dates; optional interval controls; maximum 31 days | BodyBatteryDailyReportDTO[] | Body Battery summaries |
| /wellness-service/wellness/daily/spo2acclimation/{calendarDate} | Date | DailySpO2AndAcclimationDTO | Optional Pulse Ox |
| /wellness-service/wellness/dailyHeartRate | date | DailyHeartRateDTO, descriptors and value arrays | Daily HR and resting HR |
| /wellnessactivity-service/activity/summary/range/{fromDate}/{untilDate} | Inclusive dates | WellnessActivitySummaryDTO[], device metadata | Supplemental wellness activity; avoid duplicate recorded workouts |


### Shared limitations and update handling

- Discovery pagination is offset-based. An overlapping search plus identity deduplication is necessary when new uploads shift offsets.
- Search date filters refer to activity-local dates.
- Activity detail metadata includes lastUpdateDate; use it with checksums for correction detection.
- No documented modified-since cursor, deletion feed, webhook, or push mechanism was found in the reviewed schema.
- No documented Personal API write endpoints for uploading plans, structured workouts, or routes were found.
- Public request quotas and permitted polling frequency were not established.
- Maximum request range is not a promise of account-wide historical retention.
- A 204, missing field, or failed request must not become a measured zero.
- Daily V2 records can identify different providers, including Garmin and Fitbit; filter provenance explicitly.
These are limitations of the reviewed published contract, not proof that every undocumented capability is impossible. O/L


## Original activity files

The documented download is a ZIP archive, not a promise that every response is a single FIT file.

A future importer must:

- Validate HTTP status, content type, archive integrity and bounded sizes.
- Inspect members safely.
- Identify supported FIT files.
- Validate FIT integrity.
- Preserve association to the requested activity ID.
Still requiring live validation:

- Historical recorded-activity availability.
- Manually created activities without original files.
- Edited/trimmed activity behavior.
- Deleted/inaccessible activities.
- Multiple files or sessions.
- API export versus manual-export equivalence.
- Proprietary/developer field retention.
- Applicable private-retention and third-party-processing terms.
The official download endpoint supports the acquisition path; it does not establish those additional guarantees. [Published API definition](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/). O/L


## Proprietary and advanced metrics


| Metric | Documented evidence | Assessment |
| --- | --- | --- |
| Training Effect / anaerobic effect | Activity summary fields | Documented shape; actual population conditional |
| Activity training load | Activity summary field | Activity-level value; not equivalent to app TRIMP or Garmin Acute Load |
| Lactate threshold | Activity HR/speed fields | Conditional; validate units, especially inconsistent speed descriptions |
| Running power | Activity summary/FIT fields | Conditional device/sensor/export availability |
| Running dynamics | FIT and selected activity fields | Conditional; watch capability does not guarantee export |
| HRV/baseline | Dedicated Personal API endpoints | Documented; live coverage needed |
| Body Battery | Dedicated daily reports | Documented summaries; do not assume full raw trace |
| Training Readiness | No dedicated endpoint established | Unverified; not a core dependency |
| Training Status | No dedicated endpoint established | Unverified |
| Recovery Time | No dedicated endpoint established | Unverified; recovery HR is a different metric |
| Acute Load / Load Ratio / Load Focus | No dedicated endpoint established | Unverified |
| Performance Condition | Possible FIT research item | Export availability unverified |
| Garmin race predictions | No documented endpoint established | Unverified |
| Running Tolerance | No required documented source established | Do not use as a migration dependency |


# E. Field compatibility matrix

Abbreviations:

- AS: activity detail endpoint and summaryDTO.
- FIT: original download, decoded using the official SDK.
- DS: daily summary endpoints.
- E/O/Lg: essential / optional / legacy.
- Availability describes the published source; actual account population remains L unless explicitly unsupported.

## Workout identity, measurements, and state


| Existing field | Existing source | Consumers | Required | Garmin source | Transformation | Definition parity | Availability | Impact if absent | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| workoutId | HK UUID/manual ID | All associations | E | Activity ID | Namespaced ID plus provider mapping | Different identity system | Confirmed ID | Broken links if rekeyed | Preserve existing; namespace new |
| source, sourceName | MEA/HK | Provenance/display | E | AS metadata/device | Explicit provider labels | Similar purpose | Conditional | Ambiguous ownership | Adapt |
| sourceBundle | HK source bundle | Provenance/filtering | O | No equivalent bundle | Separate provider/device fields | Different | Unsupported equivalent | Cannot use HK filter directly | Retain for Apple only |
| entrySource | Web manual entry | Edit/delete eligibility | E | No replacement | Keep manual discriminator | App-owned | Derived | Imported data could become editable incorrectly | Retain |
| customTitle, notes | Owner | Manual display | O | Activity name/description distinct | Preserve owner text separately | Different ownership | Conditional | Lost owner input | Retain |
| createdAt, updatedAt | Web | Freshness/manual workflows | E | Import/source update times | Distinguish occurrence, import, source edit | Different | Derived | Stale associations/caches | Adapt |
| syncedAt | MEA | Native cursor, shoes, caches | E | No safe direct substitution | Separate importedAt; adapter freshness | Different | Derived | Native discovery suppression | Coordinate cursor fix |
| name, displayType | MEA normalization | Lists/details | E | AS name/type | Map type; preserve original name | Similar | Confirmed shape | Classification errors | Adapt |
| activityType, isRunLike | HK mapping | Routing/load/matching | E | Type hierarchy/FIT sport/subsport | Versioned mapping | Similar | Conditional | Wrong load/type/matching | Adapt |
| startDate, endDate | HK timestamps | All temporal features | E | AS epoch/GMT; FIT timestamps | UTC instants plus source timezone | Equivalent intent | Conditional | Calendar/matching failures | Adapt with validation |
| durationSeconds | HK active duration | Pace/load/plans | E | AS duration/moving/elapsed; FIT timer | Choose timer compatibility; retain all clocks | Similar, not automatic | Conditional | Analytical drift | Owner-approved contract |
| distanceMeters | HK distance | Distance calculations | E for runs | AS distance; FIT record/session | Meters; retain recorded and GPS distance | Similar | Conditional | Mileage/split/PR gaps | Adapt |
| distanceMiles | MEA conversion | Mileage/shoes/plans | E for runs | Same | Divide meters by 1609.344 | Equivalent conversion | Derived | Mileage missing | Retain normalized |
| avgPaceSecPerMile | Duration/distance | Lists/models/zones | E for runs | AS/FIT plus selected duration | Compute using approved clock/distance | Similar | Derived | Pace inconsistency | Adapt explicitly |
| avgSpeedMPS | MEA calculation | Detail/analysis | O | AS average speed/FIT | m/s; distinguish source/calculated | Similar | Conditional | Display loss | Retain provenance |
| calories | HK workout energy | Detail/context | O | AS calories | kcal; separate BMR/total | Similar | Conditional | Optional display gap | Adapt |
| avgHeartRate | HK statistics | Load/HR gates | E for HR load | AS average HR/FIT | bpm; compare time/sample weighting | Similar | Conditional | Fallback load unavailable | Adapt |
| Workout max HR | Not canonical today | Future analysis | O | AS max HR/FIT | bpm; separate from configured max HR | New field | Conditional | No existing feature loss | Defer/add separately |
| cadenceSPM | HK/native | Running analysis | O | AS run cadence/FIT cadence | Validate steps/min versus cycles/min | Similar after conversion | Conditional | Analysis gap | Adapt |
| elevationGainM | HK/native | Detail/hills | O | AS elevation gain/FIT | Meters; device versus recalculated | Similar | Conditional | Hill context gap | Retain source/basis |
| hrDriftPct | Native calculation | Detail/evidence | O | FIT HR/time | Reuse approved algorithm only | Derived, input-sensitive | Derived | Evidence loss | Adapt/test pauses |
| efficiencyRaw, efficiencyScore | Native legacy | Compatibility | Lg | No required direct mapping | None required | Legacy | Derived possible | No current UI loss | Preserve history; defer new writes |
| hasRoute | MEA | Map/detail | E | Valid FIT coordinates | True only with usable geometry | Equivalent purpose | Derived | No map | Adapt |
| routeComplete | MEA upload state | Freshness/display | E | Import manifest | Publication complete ≠ sensor complete | Different mechanism | Derived | Partial data misrepresented | Replace basis, adapt reader |
| routePointCount | MEA | Cache freshness | E currently | Normalized GPS count | Preserve count plus revision | Similar | Derived | Stale caches | Extend |
| hasRouteHR | MEA | Recovery/detail | O | FIT geo+HR coverage | Coverage calculation | Similar | Derived | HR route unavailable | Adapt |
| hasHRStream | MEA | Streamed load | E for HR stream path | FIT HR records | Count/coverage validation | Similar | Conditional | Avg-HR fallback | Adapt |
| hasMileHRSplits | MEA | Split/recovery | O | Derived normalized stream | Explicit split publication | Similar | Derived | Delayed split HR | Adapt |
| mileSplitsNotApplicable | MEA | Recovery stop condition | O | Applicability policy | Do not equate indoor with impossible | Different possibilities | Derived | Repeated retries | Version policy |
| hrBackfillFirstAttemptAt | MEA bookkeeping | Recovery | O | Import retry state | Keep provider-specific | Different | Derived | Retry confusion | Replace for Garmin |


## Streams and derived workout fields


| Existing field | Existing source | Consumers | Required | Garmin source | Transformation | Definition parity | Availability | Impact | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Route index | MEA sequence | Ordering | E | FIT record order/time | Stable normalized sequence | Equivalent purpose | Derived | Misordered geometry | Adapt |
| lat, lng | CLLocation | Maps/distance | E outdoors | FIT positionLat/Long | Semicircles to degrees; validate CRS | Similar | Conditional | No GPS analytics | Adapt; never fabricate |
| altitude | CLLocation | GAP/elevation | O | Enhanced altitude/altitude | SDK scaling; meters | Similar | Conditional | GAP unavailable | Prefer enhanced |
| Route timestamp | CLLocation | Pace/load/splits | E | FIT timestamp | UTC; retain irregular intervals | Similar | Conditional | Invalid time integration | Adapt |
| Route speed | CLLocation | Pace charts | O | Enhanced speed/speed | m/s; validate missing values | Similar | Conditional | Derived fallback | Adapt |
| Route hr | Nearest HK sample | Load/zones | O | FIT record HR | bpm; preserve missing | Similar | Conditional | Sparse route HR | Adapt |
| HR chunkIndex, t, hr | MEA chunks | Load/physiology | E | FIT HR/time | Storage adapter; positive samples | Similar | Conditional | Fallback/no HR analysis | Adapt |
| Split mile, distance/partial flags | MEA/Web | Detail/adherence | E for split UI | FIT cumulative distance/time | Approved mile boundaries, retain laps separately | Similar | Derived | Split loss | Adapt |
| Split avgBpm, sample count | MEA | HR targets/efforts | O | FIT HR | Define time/sample weighting explicitly | Similar | Derived | HR qualification unavailable | Adapt |
| Split pace/segment fields | Web | Detail/efforts | E | Normalized distance/timer | Preserve current semantics first | Similar | Derived | Pace comparisons change | Adapt/version |
| routeCacheBasisPointCount | Web | Cache gate | E currently | Normalized manifest | Add revision basis | Incomplete alone | Derived | Equal-count edits stale | Extend |
| trainingLoadV2 | Web | Load/insights/models | E | HR/time plus app anchors | Existing app formula | App-defined | Derived | Load history gap | Retain formula |
| trainingLoadMethod | Web | Load diagnostics | E | Normalized stream availability | Existing method labels or approved extension | App-defined | Derived | Misleading comparability | Retain/extend |
| trainingLoadBasisComplete | Web | Enrichment gate | E | Published stream revision/coverage | Revision-aware basis | Similar purpose | Derived | Stale streamed load | Extend |
| bestEfforts and basis | Web | PRs/models | E | Normalized geometry/distance/time | Existing formula; validate Smart Recording | App-defined | Derived | Incorrect PR evidence | Retain/version inputs |
| prBadges | Web | Lists/details | O | Derived app PRs | Recompute through existing runner | App-defined | Derived | Badge loss | Retain |
| weather.* | Open-Meteo/Web | Detail/context | O | Start location/time | Existing weather service | Same independent source | Derived | Weather unavailable indoors | Retain |
| routeClusterId | Web | Route performance | O | Normalized geometry | Existing clustering | App-defined | Derived | Fragmented comparisons | Retain/version |
| overlayChartCache.* | Web | Charts | O | Normalized streams | Existing display pipeline | App-defined | Derived | Additional reads/chart gap | Retain with revisions |
| gapSecPerMile, gapNetRiseM, gapAggregateGradeFlat | Web | GAP KPI | O | Geo/altitude/time | Existing GAP calculation | Input-sensitive | Derived | GAP gap/drift | Retain/test |
| zoneBreakdown.* | Web | HR/pace zones | O | HR/pace plus app anchors | Existing zone models | App-defined | Derived | Zone gap | Retain app anchors |
| simplifiedPath | Web | Map cache | O | Full validated geometry | Display-only simplification | Equivalent purpose | Derived | More route reads | Retain |
| Transient mileSplits | Web hydration | HR-gated evidence | E for relevant models | Adapter output | Preserve interface | App-defined | Derived | Missing evidence | Retain |
| Overrides/exclusion fields | Owner/Web | Effective analytics | E | No Garmin replacement | Apply after normalization | App-owned | Confirmed app data | Owner choices lost | Preserve |
| Shoe assignments/rules | Owner/Web | Shoes/history | E | No Garmin replacement | Stable canonical IDs; logical import freshness | App-owned | Confirmed app data | Mileage/history corruption | Preserve production behavior |
| Race/plan associations | Owner/Web | Races/plans | E | No Garmin replacement | Stable canonical IDs | App-owned | Confirmed app data | Broken history | Preserve |


## Daily health fields


| Existing field | Existing source | Consumers | Required | Garmin source | Transformation | Definition parity | Availability | Impact | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| date | MEA local day | All health history | E | Provider calendar date | Preserve calendar date and timezone | Similar | Confirmed shape | Wrong day totals | Explicit date contract |
| steps | HK cumulative sum | Rings/trends/Coach | E | DS movement / steps endpoint | Count; select one provider | Similar | Conditional | Ring gap | Adapt |
| move_calories | HK active energy | Rings/trends | E | DS burned-active calories | kcal, never total/resting calories | Similar | Conditional | Ring gap | Adapt, label source |
| exercise_mins | Apple Exercise Time | Rings/goals/Coach | E today | DS moderate/vigorous intensity | New metric definition, not silent overwrite | Materially different | Conditional | False goal parity | Replace with approved metric |
| stand_hours | HK stood samples | Ring/history | E historically | No documented equivalent | None | Unsupported | Unsupported | Fifth-ring failure | Preserve old; retire on unsupported dates |
| sleep_total_hours | HK union/noon window | Ring/trends/Coach | E | Sleep sleepTimeSeconds | Seconds/3600; naps separate | Materially different | Conditional | Misleading trend continuity | Adapt with definition boundary |
| sleep_awake_mins | HK awake union | KPI/trends | O | Sleep awake seconds | Divide by 60 | Similar, window differs | Conditional | KPI gap | Adapt |
| sleep_start | HK selection | Sleep timing | O | Sleep start GMT/local | Resolve schema timestamp ambiguity | Similar | Conditional | Timing errors | Live-validate |
| sleep_end | HK selection | Sleep timing | O | Sleep end GMT/local | Same | Similar | Conditional | Timing errors | Live-validate |
| resting_hr | Latest HK RHR | Health/Coach/models | E | Daily HR / DS resting value | bpm; record fallback method | Similar, not identical | Conditional | Baseline break | Adapt with provenance |
| vo2_max | Apple cardio fitness | Insights/predictions | E for relevant models | MaxMet generic/running VO₂ | Prefer precise value; sport/source tagging | Similar estimate, not calibrated-equivalent | Conditional | Model discontinuity | Retain separate provenance |
| weight_lbs | HK latest sample | Health/goals/Coach | O | Weight endpoints, kg | ×2.20462262185 | Equivalent unit conversion | Conditional account data | Lost independently sourced measure | Prefer retained Apple source initially |
| bmi | HK latest sample | Health/goals | O | Weight DTO BMI | Numeric; no unnecessary recalculation | Similar | Conditional | KPI gap | Retain source ownership |
| brush_count | HK oral sessions | Health/goals | E for dental feature | None documented | None | Unsupported | Unsupported | Dental loss | Keep selective MEA |
| brush_avg_duration_mins | HK elapsed-session mean | Health/goals | E for dental feature | None documented | None | Unsupported | Unsupported | Dental loss | Keep selective MEA |
| Daily syncedAt | MEA | Freshness | E | Import/check metadata | Distinguish source update/import/check | Different | Derived | Stale-data ambiguity | Extend |
| hourlyAvgBpm | Sedentary-filtered HK aggregate | Hourly HR | O | Daily HR samples | New separately named aggregation | Materially different | Conditional | False longitudinal parity | Preserve Apple series; defer replacement |
| sampleCount | HK aggregate | Confidence/context | O | Actual sampled values | Count actual valid samples | Similar purpose | Derived | Confidence loss | Retain per definition |
| periodDays, updatedAt | MEA | Hourly context | O | App aggregation metadata | Explicit window/update | App-defined | Derived | Staleness ambiguity | Retain |
| Effective ring goals | Owner/Web | Historical rings | E | No replacement required | Version metric applicability/definition | App-owned | Confirmed app data | Historical rescoring | Preserve/extend |
| Health threshold settings | Owner/Web | KPI status | E | No replacement required | New definitions need explicit goals | App-owned | Confirmed app data | Invalid goal judgments | Preserve/extend |


# F. Application impact matrix


| Page / pipeline | Current dependencies and relevant symbols | Garmin changes / regression risks |
| --- | --- | --- |
| Dashboard | Shared providers, aggregate stats, effective health goals | Provider-neutral summaries; freshness/coverage; avoid duplicating subscriptions |
| Runs | HealthWorkout, effective overrides, PR/shoe state | Type mapping, stable IDs, no eager detailed-stream loading |
| Run Detail | fetchRoutePoints, detail-cache gate, splits, overlay/GAP/zones/weather | Adapter for legacy and new detail storage; revision-aware cache gates |
| Workouts | Non-run classification, duration, calories, HR/load | Preserve strength/HIIT/yoga factors; indoor activity must work without GPS |
| Workout detail modal | HR chunks, summaries, split applicability | Bounded stream reads and meaningful missing states |
| Plans and Goals | planWeekIndexFor, matching, Monday-start weeks, owner targets | Preserve matching semantics and distinct weekly mileage adherence |
| Plan Insights | Matched workouts, load, planned versus actual | Excluded/duplicate activities must not count twice |
| Personal Insights | Aggregate version 6, load history, VO₂ and evidence stores | Revision-based freshness; source transition annotation |
| Health | Daily metrics, hourly HR, two goal systems | Per-metric source ownership, applicability and new intensity definition |
| Races | Explicit associations and confirmation history | Never rekey historical workouts; preserve evidence timestamps |
| Shoes | Production persisted manual/automatic assignments and rules | Logical processing freshness; retain explicit removals and retired history |
| Routes | Full geometry, clusters, created routes | Storage adapter; no fabricated indoor route; preserve on-demand loading |
| Settings | HR/pace anchors, goals, owner auth | Add integration status/policies only after approval; no automatic anchor replacement |
| AI Coach | buildCoachContext, recent health, effective workouts | Concise provenance/freshness/recovery summaries; server authorization preserved |
| Manual performance | Retained but retired infrastructure | Do not reactivate via automated ingestion |
| Strava | Legacy collection/services | Preserve compatibility; active upstream writer remains unknown |


## Calculation-specific impacts


| Calculation | Current contract / source | Required validation |
| --- | --- | --- |
| Training Load V2 fallback | avgV2, HR reserve, duration, workout factors | Garmin average-HR weighting and timer duration |
| Streamed Banister TRIMP | [streamed path (line 819)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/trainingLoad.ts:819) | Irregular intervals, gaps, pauses, missing HR; current gap clamp can undercount sparse intervals |
| HR zones | Configured max/resting HR and model version | Preserve anchors; zone integration must not credit long recording gaps as continuous effort |
| Pace zones | Threshold pace plus route-derived pace | Recorded versus calculated speed and pause handling |
| CTL/ATL/TSB and acute/chronic ratios | Effective dated activity load | Deduplication, late arrivals, correction-triggered recomputation |
| Weekly load / Week Score | Existing weekly aggregation | Monday/local-date invariants; no formula change |
| Official current race model | Existing current HM model/evidence gates | Preserve algorithm and source qualification |
| HR-enhanced predictions | Stable outdoor evidence and bounded HR reads | Garmin streams, cadence, source revisions, HR coverage |
| Hybrid v1.1 / race-day forecast v2 | Existing experimental contracts | Preserve gates and versions; new metrics require separate research |
| Running efficiency | Legacy stored fields/current evidence paths | Do not restore removed UI merely because Garmin provides more fields |
| HR drift | Duration midpoint and HR samples | Active versus elapsed midpoint; pause behavior |
| GAP | Geometry, altitude, speed; point-based smoothing | Smart Recording changes physical span of fixed-point smoothing |
| Mile splits | Geometry and authoritative distance; native split HR | Device distance versus GPS distance; native/Web boundary differences |
| Best efforts | Geometry, cumulative elapsed time and completeness | Current 0.5-point/second suspicion threshold can reject valid Smart Recording |
| PRs | Best efforts and effective activity set | Cross-provider duplicates and corrected files |
| Route clustering/performance | Coordinates, direction/time/distance | GPS variation and revision invalidation |
| HR target qualification | Rounded averages, grace rule, split/time-above logic | Preserve current +2 bpm grace and gap rules; avoid silent formula changes |
| Aggregate cache | Workout/override revisions, settings, dates, VO₂ freshness | Same-day corrected VO₂ and detail revisions need stronger basis |
| Physiology caches | Bounded recent evidence | Current keys do not comprehensively identify changed child streams |

Relevant safeguards already exist:

- Route queries page at 250 and reject overflow beyond their configured maximum rather than silently truncating.
- Physiology evidence uses bounded run/chunk/session budgets.
- Route caches are user/session scoped.
- HR evidence discards results when its chunk cap cannot establish completeness.
These protections must survive storage changes.


# G. FIT parsing assessment


## Recommended parser

Use Garmin’s official JavaScript FIT SDK, pinned to a reviewed version. The inspected official repository reported version 21.222.0; it includes TypeScript declarations and an ESM interface compatible in principle with the project’s Node 24 runtime. It uses the FIT Protocol License, which needs review before incorporation. No dependency was installed. [Official SDK](https://github.com/garmin/fit-javascript-sdk). O/I

No existing repository dependency eliminates the need for FIT parsing or safe ZIP extraction. An additional parser is not justified before testing the official SDK.


| Area | Assessment |
| --- | --- |
| Integrity | SDK supports header/size/CRC integrity checks |
| Messages | File ID, activity, session, record, lap, event, workout, workout step, device info, strength sets and developer metadata |
| Developer fields | Description/data callbacks supported; actual export inclusion unverified |
| Errors | Decode errors must be inspected; partial output must not automatically publish |
| Unknown fields | SDK options affect retention; preserve original file for future decoding |
| Memory | Buffer plus decoded message objects; bounded-memory streaming was not established |
| Large files | Benchmark long activities and multiple sessions before hosting decision |
| ZIP | Separate safe extraction required |
| Licensing | Review actual FIT license and Personal API retention terms |
| Versioning | Persist SDK/profile/normalizer versions and checksums |
| Security | Archive size/member limits, path rejection, compression-ratio limits, timeout and record-count bounds |


## FIT units and precision

Precision below refers to protocol representation, not sensor accuracy. SDK scaling should generally be applied once.


| Measurement | FIT representation / handling |
| --- | --- |
| Time | FIT epoch: December 31, 1989 UTC; use SDK date conversion |
| Local time | localTimestamp is not a UTC timestamp |
| Coordinates | Semicircles × 180 / 2^31 degrees |
| Distance | Common record scale gives 0.01 m precision |
| Altitude | Enhanced/ordinary fields; common scale 5, offset 500: 0.2 m precision |
| Speed | Enhanced/ordinary speed; common scale 1000: 0.001 m/s |
| Timer/elapsed values | Session values commonly millisecond-scaled seconds |
| HR | bpm |
| Cadence | Cycles/min plus optional fractional cadence; running steps/min may require ×2, verified by sport/device |
| Running power | Watts |
| Step length | Scaled millimeters; convert to meters after decoding |
| Ground contact time | Milliseconds |
| Vertical oscillation | FIT millimeters; API summary can use centimeters |
| Vertical ratio | Percentage after profile scaling |
| Temperature | °C |
| Pauses | Timer start/stop events; preserve separately from records |
| Laps | Device-defined segments; not necessarily one mile |
| Strength sets | Conditional set/repetition/weight messages |

The Forerunner 265 documents running dynamics and running power, but accessory requirements and export population vary. Ground-contact-time balance is not equivalent to ordinary ground contact time. [Running dynamics](https://www8.garmin.com/manuals/webhelp/GUID-F41EAFB3-6CC9-42DE-9C6C-9E358DBB0671/EN-GB/GUID-62A09512-518A-424A-8491-FE2B80CD2091.html), [running power](https://www8.garmin.com/manuals/webhelp/GUID-F41EAFB3-6CC9-42DE-9C6C-9E358DBB0671/EN-US/GUID-D74FC870-3A94-4376-81D5-C9484545EAD9.html).


## Recording-policy implications

Garmin Smart Recording is irregular; Every Second recording offers a different sampling basis. Neither makes missing sensor values valid zeros. [Recording settings](https://www8.garmin.com/manuals/webhelp/GUID-F41EAFB3-6CC9-42DE-9C6C-9E358DBB0671/EN-US/GUID-1500E73F-F386-49AF-A542-25D4B1655A08.html).

The proof of concept should compare both modes. Existing code contains point-density checks, fixed-point smoothing, and differing gap policies. Those can produce different results even when the Garmin summary is correct.

Preserve:

- Elapsed, timer, moving and paused time.
- Device-recorded cumulative distance separately from GPS-integrated distance.
- Missing values and sensor coverage.
- Parent/child and multisession identity.
- Chest-strap versus wrist provenance when available, without retaining unnecessary serial identifiers.
Do not introduce interpolation or new analytical formulas during migration without a separate approved change.


# H. Firestore storage assessment


## Current operation model

For a one-second recording of duration T:

- GPS route documents: approximately T.
- HR documents: ceil(T / 500).
- Summary: at least one document.
- Splits: approximately one per mile.
- Additional completion markers, enrichment, retries, listeners and cache writes are extra.
The current native route writer’s pacing reduces bursts but does not reduce billable document operations. Replays can reread and rewrite existing prefixes.


## Candidate storage designs


| Design | Benefits | Costs / limitations |
| --- | --- | --- |
| A. One Firestore document per GPS point | Existing compatibility; simple point ordering | Large operation counts, index/storage overhead, retry amplification |
| B. Chunked Firestore streams | Much fewer documents; simpler than object infrastructure | Chunk sizing/versioning; whole-document reads; 1 MiB ceiling |
| C. Object storage only | Efficient immutable detailed data and reprocessing | Requires secure access and adapters; poor fit for every small summary query |
| D. Hybrid summaries/manifests + private objects | Compact app reads, originals retained, source independence | More components and lifecycle coordination |

Recommendation: D, subject to measurements and retention approval. B with approximately 500 samples per bounded chunk is a reasonable simpler fallback. Do not migrate historical Apple routes just to achieve uniformity.


## Document-operation estimates

Assumptions: one sample/second, one stream, no retries. These are stream-document counts, not total application operations.


| Duration | Per-point | 100/sample chunks | 250/sample chunks | 500/sample chunks |
| --- | --- | --- | --- | --- |
| 30 min | 1,800 | 18 | 8 | 4 |
| 60 min | 3,600 | 36 | 15 | 8 |
| 120 min | 7,200 | 72 | 29 | 15 |
| 180 min | 10,800 | 108 | 44 | 22 |

Annual documents for five workouts/week, 260/year:


| Duration | Per-point | Chunk 100 | Chunk 250 | Chunk 500 |
| --- | --- | --- | --- | --- |
| 30 min | 468,000 | 4,680 | 2,080 | 1,040 |
| 60 min | 936,000 | 9,360 | 3,900 | 2,080 |
| 120 min | 1,872,000 | 18,720 | 7,540 | 3,900 |
| 180 min | 2,808,000 | 28,080 | 11,440 | 5,720 |

At ten workouts/week, double every annual figure. Each complete cache-miss read incurs approximately the same document count again. Existing HR chunks add a separate stream cost; route documents already duplicate some HR.

A one-hour treadmill workout without GPS needs approximately eight current HR chunk documents rather than 3,600 route documents.

Two private objects per activity—original and normalized—would mean approximately 520 uploads/year at five workouts/week, before corrections and retries.


## Illustrative storage estimates

These are planning assumptions, not measured serialized sizes:

- Per-point Firestore document: 500 bytes excluding indexes.
- Chunked stream: 120 bytes/sample plus 500 bytes/chunk.
- Compressed normalized stream: 40 bytes/sample.
- Original FIT: additional, unknown; illustrative 20–60 bytes/sample.
For a one-hour activity:


| Representation | Approximate content size |
| --- | --- |
| Per-point | 1.8 MB before indexes |
| Chunked | 436 KB |
| Compressed normalized object | 144 KB |
| Illustrative original FIT | Additional 72–216 KB |

At 260 such activities/year:

- Per-point content: approximately 468 MB.
- Chunked content: approximately 113 MB.
- Compressed normalized content: approximately 37 MB.
- Illustrative original FIT content: additional 19–56 MB.
Indexes, Firestore representation overhead, metadata, duplicate HR, versions, storage retrieval and network transfer are excluded.


## Pricing and quota context

Firestore’s free allowance includes 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day and 1 GiB stored, subject to project/database conditions and shared usage. It is not an annual pooled allowance. [Firestore pricing](https://firebase.google.com/docs/firestore/pricing).

Illustrative Iowa pricing beyond allowances was approximately:

- Reads: $0.03/100,000.
- Writes: $0.09/100,000.
- Stored data: roughly $0.15/GiB-month.
Actual database location and billing configuration were not verified. [Regional pricing](https://cloud.google.com/firestore/pricing).

For 260 one-hour activities, one initial route write plus one complete read:

- Per-point: approximately $1.12/year in document operations before free allowances.
- 500-sample chunks: approximately $0.0025/year for that stream’s document operations.
These small illustrative dollar amounts do not justify a migration alone. Quota headroom, backfill bursts, retry reliability, read latency and maintaining originals are stronger reasons.

Cloud Storage Standard Iowa storage is roughly $0.02/GiB-month, with separate operation and transfer charges. Actual topology and access costs must be measured. [Cloud Storage pricing](https://cloud.google.com/storage/pricing).

Firestore also imposes a 1 MiB document ceiling and index-entry limits. Chunk selection must use serialized byte limits, not sample count alone. [Firestore quotas](https://firebase.google.com/docs/firestore/quotas).


# I. Proposed data architecture


## Target architecture

    ```mermaid
    flowchart TD
    GC[Garmin Personal API] --> GA[Server Garmin adapter]
    HK[HealthKit independent sources] --> MA[Selective MEA adapter]
    GA --> RAW[Private immutable original files]
    GA --> N[Versioned normalization]
    MA --> LEG[Existing Apple records]
    N --> ID[Identity mapping and duplicate review]
    ID --> OBJ[Private normalized detailed objects]
    ID --> PUB[Validated atomic publication]
    PUB --> FS[Existing workout summaries and manifests]
    PUB --> DAILY[Provider-aware daily projection]
    STATE[Server-only jobs / leases / checkpoints] <--> GA

    AUTH[Firebase owner authentication] --> MAN[Authenticated manual sync]
    SCHED[Authenticated scheduler] --> GA
    MAN --> GA

    LEG --> AD[Source-neutral read adapters]
    FS --> AD
    OBJ --> AD
    DAILY --> AD
    AD --> UI[Existing pages and associations]
    AD --> CALC[Existing versioned analytics]
    CALC --> CACHE[Revision-aware caches]
    CACHE --> UI
    CALC --> COACH[Concise derived Coach context]
    ```

## Recommended contract

These are proposals requiring approval, not implemented fields.


| Concern | Proposed contract |
| --- | --- |
| Canonical identity | Existing IDs unchanged; namespaced Garmin IDs, with provider/account-scoped mapping |
| Provenance | Provider, source activity ID/type, sanitized device/sensor information |
| Time | Occurrence UTC instants, source timezone/local date, source update time, import time and last check separately |
| Measurements | SI normalized values plus explicit duration/distance definitions |
| Versions | Source schema, parser SDK/profile, normalizer and analytical algorithm versions |
| Integrity | Original and normalized checksums |
| Publication | Import status, immutable generation, published manifest reference |
| Coverage | Total records, GPS/HR count, timer coverage, gaps and quality flags |
| Freshness | Summary/detail revision; not just point count |
| Corrections | Publish new generation; retain prior generation according to policy |
| Missing values | Unsupported, pending, failed, absent and measured zero distinguished |
| User choices | Overrides/associations applied above source normalization |


### Minimal collection proposals


| Proposed location | Purpose |
| --- | --- |
| Existing healthWorkouts/{id} | Compatibility summary plus compact provenance/manifest metadata |
| Private object path scoped by user/activity/revision | Original archive/FIT and normalized detail |
| Existing mileSplits where needed | Compatibility split projection |
| integrations/garmin | Sanitized client-readable connection/status information |
| integrationSyncState/garmin | Server-only cursors, lease/fencing state |
| integrationImports/{id} | Deterministic import jobs and bounded diagnostics |
| providerActivityMappings/{id} | Provider identity mapping |
| healthMetricSources/{provider_date} | Compact provider observations before canonical resolution |

A separate duplicate-review collection is optional; first assess whether existing dismissal and override mechanisms can be extended cleanly. Avoid a collection per metric or raw device field.


## Reliable publication

Recommended sequence:

- Discover IDs with overlap and complete pagination.
- Fetch summary and original archive.
- Validate archive/FIT and decode.
- Normalize and evaluate coverage.
- Persist immutable detailed objects.
- Verify object checksums/references.
- Transactionally publish the summary and manifest using expected revision and lease fencing.
- Trigger only approved analytical invalidation.
Keep the previous published generation available until replacement succeeds. “Import complete” means publication succeeded; it does not imply perfect sensor coverage.


## Duplicate prevention and reconciliation

Prevention:

- Deterministic provider identity.
- Idempotent import jobs.
- Garmin-to-HealthKit source filtering in MEA.
- Explicit source ownership by occurrence date.
Reconciliation:

- Compare start time, activity class, timer/elapsed duration, distance and known provenance.
- Use multiple signals; overlapping workouts can be legitimate.
- Present uncertain matches for review.
- Preserve both source records and existing canonical associations.
- Exclude a confirmed duplicate from effective analytics using reversible state.
Existing OTF/HIIT duplicate detection is narrow; its 60-minute and duration-ratio rules are not an appropriate general Garmin/HK matcher. Manual-activity duplicate checks are broader but likewise do not constitute a full provider identity system.

Do not automatically delete or rekey historical activities.


## Cache invalidation

Use a common basis resembling:

    sourceDataRevision + normalizedStreamRevision + algorithmVersion + overrideRevision + anchor/settingsRevision
Include display timezone or goal-definition revision where it affects results.

Apply it to:

- Route/split/overlay caches.
- Load and best efforts.
- GAP and zone breakdown.
- Aggregate insights.
- VO₂ source corrections.
- Physiology evidence.
- Shoe processing freshness where relevant.
Do not awaken retired manual performance infrastructure merely because a source revision changes.


# J. Apple Health transition plan


## Transition alternatives


| Option | Assessment |
| --- | --- |
| Complete HealthKit retirement | Simplest acquisition ownership, but loses dental and potentially independent weight/BMI data |
| Selective HealthKit | Recommended initial operating model; Garmin wearable data plus approved independent Apple sources |
| Permanently parallel providers | Best future flexibility, but requires explicit ownership, identity and conflict handling |

Recommend selective HealthKit with a provider-neutral architecture capable of future parallel operation.


## Source ownership


| Category | Before cutover | Proposed after cutover | Missing/conflict policy |
| --- | --- | --- | --- |
| Recorded wearable workouts | Existing Apple history | Garmin | Pending/retry; no automatic mirrored Apple duplicate |
| GPS and workout HR | Existing Apple history | Garmin original detail | Preserve missing coverage; no fabricated points |
| Steps/active calories | Apple | Garmin | One provider/date; do not sum/max |
| Exercise/intensity | Apple definition | New approved Garmin definition | Separate metric/version |
| Standing | Apple | Unsupported unless independent approved source exists | Exclude applicability, preserve history |
| Sleep | Apple definition | Garmin main sleep plus separately identified naps | Source/definition transition visible |
| Resting HR/VO₂ | Apple estimates | Garmin estimates | Preserve source; no automatic calibration |
| Weight/BMI | Existing source | Retained independent Apple source initially | Explicit override if Garmin becomes preferred |
| Dental | Apple Health | MEA retained | No Garmin substitute |
| Hourly sedentary HR | Apple-specific | Historical series retained | New Garmin series only under a distinct definition |
| Manual activities/overrides | Owner | Owner | Preserve precedence |

Late arrival uses activity/measurement occurrence date, not upload date. Historical Apple resynchronization must not overwrite Garmin-owned post-cutover values.

If the owner wears Apple Watch again, use an explicit dated ownership exception or provider selection. Missing Garmin data is not authorization to import every available Apple mirror.


## Required MEA changes

These controls do not currently exist as a complete policy:

- Provider-specific discovery checkpoint.
- Disable redundant workout discovery, route, HR and split jobs consistently.
- Apply policy to foreground, observers, manual sync, background tasks, recovery and historical passes.
- Retain weight/BMI/dental and other specifically approved independent sources.
- Filter Garmin-mirrored HealthKit samples by source provenance.
- Preserve Budget, Recipes, Pantry/Tasks, Hub, authentication and local plan/race/shoe functionality.
- Permit controlled Apple synchronization re-enablement.

## Cutover and rollback

- Obtain an owner-approved scoped backup/export plan; none was executed.
- Validate Garmin offline without production writes.
- Implement provider-neutral readers and MEA checkpoint/source controls.
- Stage Garmin observations without replacing canonical daily data.
- Perform a recommended two-to-four-week parallel comparison, adjusted to obtain representative activities.
- Resolve material mismatches and approve metric definitions.
- Record effective cutover dates and policies.
- Disable overlapping MEA paths on a verified installed build.
- Enable Garmin publication and monitor reconciliation.
Rollback:

- Stop Garmin acquisition/publication.
- Restore approved source-resolution pointers/policies.
- Re-enable only the intended Apple categories.
- Retain published Garmin history and import evidence.
- Reconcile overlap explicitly.
- Do not delete records, reset associations, or restore stale whole-database snapshots indiscriminately.

# K. Health metrics and product impacts


## Rings

Recommend, subject to approval:

- Preserve historical five-ring Apple reporting.
- Use four applicable Garmin-era rings: steps, active calories, explicitly defined intensity/activity minutes, and sleep.
- Present recovery metrics separately from activity goals.
- Do not relabel an approximation as standing hours.
Garmin’s vigorous intensity minutes receive double credit in its weighted total. moderate + vigorous, moderate + 2 × vigorous, recorded workout duration, and Apple Exercise Time are different measures. [Garmin intensity-minute definition](https://www8.garmin.com/manuals/webhelp/GUID-F41EAFB3-6CC9-42DE-9C6C-9E358DBB0671/EN-GB/GUID-63522E07-AD5E-4D2D-B680-3129A2300238.html).

Prefer a separately named intensity metric and an explicit weekly goal. Any daily ring use requires approved weekday targets and wording. Do not silently write weighted intensity minutes into historical exercise_mins.


## Historical goals and missing data

Current [ring goal resolution (line 178)](/Users/johnfolstrom/Desktop/Apps/training-web/src/lib/ringMath.ts:178) already supports effective-dated weekday goals. Extend applicability rather than rewriting history.


| State | Recommended presentation/scoring |
| --- | --- |
| Measured zero | Valid zero; ordinary goal scoring |
| Unsupported metric | Excluded from applicable denominator |
| Pending upload | Provisional/incomplete coverage |
| Request failed | Stale/error state; not zero |
| Missing observation | Unknown; explicit policy |
| Historical legacy missing day | Preserve current behavior unless a separate change is approved |

For Today, This Week, 30 days, YTD, monthly/yearly summaries and calendar rings:

- Resolve metric set and goals for each date.
- Preserve Monday-start weeks.
- Sum or average only comparable metric definitions.
- Show source/definition boundaries in crossing-period trends.
- Do not merge Apple exercise and Garmin weighted intensity into an unlabeled continuous series.
- Do not retroactively remove historical standing goals.
- Keep sleep duration, sleep score and recovery indicators distinct.
These are requirements findings only. No UI design or implementation was created.


# L. Synchronization infrastructure


## Hosting choices


| Option | Strengths | Limitations |
| --- | --- | --- |
| Vercel server routes + scheduler | Fits current Node app and authentication | Execution, schedule, payload and concurrency constraints |
| Authenticated manual sync | Essential retry/status control | Insufficient as sole unattended acquisition |
| Firebase scheduled service | Dedicated IAM/runtime and scheduling | Additional deployment, billing and operational surface |
| External scheduler calling an authenticated endpoint | Flexible trigger | Additional provider/secret dependency |
| Dedicated ingestion service | Better fit for heavier durable workloads | Highest initial operational complexity |


### Vercel scheduling distinction

Current official documentation distinguishes:

- Legacy Cron Jobs: Hobby daily scheduling restrictions.
- New Schedules beta: Hobby minimum 15-minute interval, up to 15-minute jitter, and a shared 5,000-run billing-period allowance; Pro supports finer intervals.
Therefore, “15-minute sync necessarily requires Pro” is not a safe current assumption. Availability and account configuration must be checked. [Cron pricing](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing), [Schedules limits](https://vercel.com/docs/schedules/limits).

The existing project has four daily capture schedules. Their actual execution and billing were not inspected.

Function limits depend on plan and Fluid Compute configuration. Official limits include approximately 300 seconds/2 GB on Hobby Fluid and longer/larger Pro configurations. Actual project Fluid settings are unknown. Large files should not be proxied through a default non-streaming response with a small payload ceiling. [Function limits](https://vercel.com/docs/functions/limitations).


## Poll estimates

Illustrative baseline:

- One activity discovery and one current daily-summary request per poll.
- Six additional daily wellness/reconciliation requests.
- One token acquisition/day.
- Approximately two additional requests per new activity for detail and original download.
- Extra reconciliation/pagination calls depend on history.

| Interval | Polls/day | Baseline API calls/day, excluding token/activity files | Runs/30 days | Scheduling implication |
| --- | --- | --- | --- | --- |
| 5 min | 288 | 582 | 8,640 | Exceeds documented Hobby Schedules cadence/run allowance |
| 15 min | 96 | 198 | 2,880 | Potential beta Hobby fit; jitter and shared allowance matter |
| 30 min | 48 | 102 | 1,440 | Recommended provisional starting point |
| 60 min | 24 | 54 | 720 | Lower load; slower freshness |
| Daily | 1 | 8 | 30 | Suitable for history, poor immediate workout freshness |

Five workouts/week add about 1.43 detail/download requests per day on average; ten/week add about 2.86. Daily HR retrieval, overlapping wellness ranges, corrections and reconciliation add more.

These estimates do not establish Garmin’s permitted request rate. Start with 30 minutes only after quota/terms validation.

Garmin watch-to-Connect upload latency is separate from scheduler delay and Training Web processing time. Measure all three.


## Reliability requirements

- Overlapping discovery windows and completed pagination.
- Provider-specific checkpoints; never advance after partial page failure.
- Deterministic jobs and import identity.
- Distributed lease with fencing against stale workers.
- Bounded retry with jitter and Retry-After handling.
- One controlled token renewal on authentication failure.
- Explicit key-expiry status and owner renewal workflow.
- No automatic credential rotation.
- Recent detail reconciliation using lastUpdateDate and checksum.
- Rolling historical reconciliation.
- No automatic deletion on a single 404.
- Manual retries through the same job system.
- Status showing last discovery, last successful import, backlog, errors, source latency and coverage.
- Bounded, sanitized diagnostics and retention.

## Security

- Keep API keys/tokens server-only.
- Authenticate manual sync with Firebase token and owner authorization.
- Authenticate scheduled triggers independently.
- Scope Admin writes to the approved owner and collections.
- Never trust a client-supplied UID as authorization.
- Keep private FIT objects non-public; serve through owner-authorized access or short-lived scoped access.
- Exclude coordinates, raw health streams, tokens and unnecessary device identifiers from logs.
- Send only approved derived context to AI services.
- Separate source retention/deletion from model-cache retention.
- Review Garmin terms before third-party storage or processing.
Existing Coach shape validation and authentication do not make client-supplied health context authoritative. If future Coach behavior depends on trusted source provenance, build that context server-side or validate its provenance appropriately.


# M. Firestore rules and indexes

No rules or indexes were changed.


## Existing concern

The checked-in [rules (line 1319)](/Users/johnfolstrom/Desktop/Apps/training-web/firestore.rules:1319) include a broad authenticated-read wildcard. Because matching Firestore allow rules combine permissively, adding a narrower allow read: if false rule does not override an existing broad allow.

The repository says Console rules are authoritative. Consequently:

- This is a verified repository concern.
- It is not a verified production exposure.
- New server-only state cannot be considered protected until the deployed rule set is inspected.

## Illustrative rule structure

These snippets are conceptual and must be integrated into the complete owner-reviewed ruleset:

    match /users/{uid}/integrations/{integrationId} {
    allow read: if request.auth != null
    && request.auth.uid == uid;
    allow write: if false;
    }

    match /users/{uid}/integrationSyncState/{stateId} {
    allow read, write: if false;
    }

    match /users/{uid}/integrationImports/{importId} {
    allow read, write: if false;
    }

    match /users/{uid}/providerActivityMappings/{mappingId} {
    allow read, write: if false;
    }
Important qualifications:

- Any overlapping permissive wildcard must be narrowed or removed.
- The actual owner authorization policy may need to be stronger than UID equality.
- Sanitized client-visible import history should be a separate projection if internal jobs remain server-only.
- Admin SDK access bypasses these rules; server authorization and IAM remain necessary.
- Credentials should remain outside Firestore rather than depending solely on deny rules.

## Query and index requirements


| Query | Requirement |
| --- | --- |
| Workout startDate ordering/range | Preserve existing single-field index |
| Route index ordering | Preserve |
| HR chunkIndex ordering | Preserve |
| Splits mile ordering | Preserve |
| Health date range/order | Preserve |
| Effective goal date order | Preserve |
| Non-run equality plus date range/order | Composite candidate: isRunLike ASC, startDate DESC |
| Route-cluster equality plus date order | Composite candidate: routeClusterId ASC, startDate DESC |
| Proposed jobs by status and retry time | Composite only if selected query requires it |
| Provider mapping direct document lookup | No composite needed |

Recommendations:

- Exempt large unqueried sample arrays, raw metadata, chart arrays and assignment maps from unnecessary indexing where appropriate.
- Do not exempt query-critical dates, indices or ordering fields.
- Keep original binary files out of Firestore.
- Measure large singleton maps, particularly automatic shoe assignments.
- Confirm actual deployed indexes/exemptions before prescribing redundant indexes.
Owner manual configuration sequence:

- Inspect deployed Console rules/indexes and affected cross-app access.
- Approve exact client/server path policy.
- Validate rules in an emulator with owner, non-owner, unauthenticated and Admin cases.
- Create only indexes required by final queries.
- Apply approved exemptions.
- Deploy manually under the owner’s existing process.
- Validate authorized reads and denied cross-user/internal reads.

# N. Enhancement opportunities

All optional enhancements follow migration parity.


| Enhancement | Value / required data | Availability | Complexity / dependencies | Storage / risk | Priority / live validation |
| --- | --- | --- | --- | --- | --- |
| HRV trends and baseline | Recovery context; overnight HRV/baseline | Documented endpoints | Medium; date/coverage contract | Small daily summaries; avoid clinical claims | High after migration; yes |
| Sleep quality/stages/consistency | Better recovery context | Documented sleep DTO | Medium; main sleep/nap definitions | Small daily summaries | High; yes |
| Resting-HR deviations | Personal trend context | Documented HR | Low–medium; source baseline | Small; provider discontinuity | High; yes |
| Body Battery/stress | Additional daily context | Documented summaries | Medium; interpretation/freshness | Small; proprietary model opacity | Medium; yes |
| Interval/lap execution | Planned versus executed segments | Workout/lap/FIT | Medium; session mapping | Compact laps plus object detail | High; yes |
| Explicit pause analysis | Better clock consistency | FIT timer events | Medium; approved policies | Small events; changes existing outputs | High validation priority |
| Treadmill analysis | Indoor splits without GPS | FIT distance/time conditional | Medium; calibration/edit handling | Object detail; distance corrections | Medium; yes |
| Running power | Effort/hill trends | Conditional summary/FIT | Medium; device/sensor validation | Additional stream column | Medium; yes |
| Running dynamics | Pace/effort comparisons | Conditional FIT/device | Medium–high; comparable conditions | Stream columns/compact aggregates | Medium; yes |
| Long-run fatigue patterns | Dynamics/HR/power drift | Conditional | High; validated segmentation | Derived features; confounding | Later research; yes |
| External/mechanical load | Distinct from cardiovascular load | Derived candidate | High; separate approved method | New versioned analytics | Later; yes |
| Recovery-aware suggestions | HRV/sleep/RHR/context | Inputs documented | High; individual metrics first | Derived context; overinterpretation | Later |
| Combined readiness score | Potential convenience | No approved app formula | High research/validation | New model governance | Defer |
| Coach recovery context | Concise trends and data reliability | Conditional inputs | Medium; owner consent/context budget | Derived summaries only | Medium after validation |
| Race capability research | Distance/pace/VO₂/power | Conditional | High; retrospective validation | Versioned evidence | Separate research |
| Race-day readiness research | Sleep/HRV/RHR/recent load | Conditional | High; distinguish from capability | Experimental state | Separate research |
| Respiration/Pulse Ox | Optional context | Documented daily summaries | Medium; missingness/device settings | Small daily fields; interpretation | Low initially |

Do not call a derived mechanical proxy Garmin Running Tolerance. Do not introduce a combined readiness formula or change production predictions as part of transport migration.


# O. Risk register


| Risk | Severity | Likelihood | Impact | Mitigation | Verification |
| --- | --- | --- | --- | --- | --- |
| Shared native syncedAt watermark | Critical | High if naïvely reused | Missed HK discovery | Provider-specific cursor; separate import times | Native fixture and staged sync |
| Cross-provider duplicates | High | High during overlap | Double mileage/load/shoe use | Identity/filtering/reversible reconciliation | Parallel fixtures |
| Equal-count corrections stale | High | High without new basis | Old charts/load/evidence | Revision/checksum contracts | Correction fixtures |
| Unsupported fields become zero | High | High without UI change | False failed goals | Applicability/coverage states | Mixed-period ring tests |
| Intensity/exercise conflation | High | High if direct mapping | Misleading goals/history | New approved metric definition | Owner decision + fixtures |
| Smart Recording/pause drift | High | Medium–high | Different load/PR/GAP | Paired recording tests; versioned semantics | Live files |
| FIT fields missing | High | Unknown | Lost analytical parity | Required-field gates/fallbacks | Representative exports |
| Public quotas/history unknown | High | Unknown | Throttling/incomplete history | Conservative polling; bounded backfill | Official clarification/live observation |
| Deployed rules too broad | Critical | Unknown | Health/internal-state exposure | Inspect actual rules; narrow overlap | Emulator + owner review |
| Installed MEA behavior unknown | High | Unknown | Old writer continues overlap | Verify installed build/policy | Device validation |
| Daily last-writer wins | High | High with overlapping writers | Wrong provider values | Staging and source resolver | Concurrency fixtures |
| Source date/time ambiguity | High | Medium | Wrong days/plans/races | UTC/local contracts, DST/travel tests | Fixtures/live samples |
| Original retention terms unclear | High | Unknown | Unsuitable storage plan | Terms/license review | Owner approval |
| ZIP/parser resource exhaustion | High | Medium | Failed or costly imports | Byte/member/time/memory bounds | Adversarial/long fixtures |
| Stale worker publishes | High | Medium | Regressed data | Lease fencing and expected revisions | Failure-injection tests |
| Scheduler assumption wrong | Medium | Medium | Missed cadence/unplanned plan cost | Verify beta/plan/settings | Account inspection |
| Automatic shoe singleton growth | Medium | Increasing | Document-limit failure | Size monitoring/future partition plan | Serialized-size checks |
| Workout 1,000-record boundary | Medium | Increasing | Incomplete history consumers | Explicit pagination audit | Large fixture |
| Overly broad historical migration | High | Avoidable | Broken associations/rollback | Preserve IDs/storage | Migration scope review |
| Coach excess raw health exposure | High | Avoidable | Unnecessary disclosure | Derived opt-in context | Payload review |


# P. Product decision register

Twenty-two principal decisions remain unresolved. Recommendations below are proposals; all require owner approval.


| ID | Decision / alternatives | Recommendation and rationale | Trade-off | Evidence / live gate |
| --- | --- | --- | --- | --- |
| D01 | Primary acquisition: Apple bridge/direct/dedicated/hybrid | Direct Garmin plus selective Apple | More source policy, better completeness | C/O/I; L |
| D02 | Canonical storage/IDs: replace or extend | Extend existing summaries; retain all current IDs | Compatibility complexity | C/I; no live gate for preservation |
| D03 | Detail storage: points/chunks/objects/hybrid | Hybrid; chunks fallback | More components versus fewer operations | C/O/I; benchmark L |
| D04 | Historical migration: none/selective/full | Keep history in existing storage initially | Dual readers | C/I |
| D05 | Original retention: discard/local/private object; duration | Private versioned originals, policy approved after terms review | Privacy/storage lifecycle | O/I; L/terms |
| D06 | Per-metric source ownership/fallback | Effective-dated explicit ownership | More configuration | C/I; L |
| D07 | Standing: retire/approximate/retain independent Apple | Retire on unsupported Garmin dates | Ring-count change | O/I |
| D08 | Exercise: Apple/weighted intensity/unweighted/workout minutes | Separate explicit intensity definition | Trend discontinuity made visible | C/O/I; L |
| D09 | Ring configuration: five/four/alternative | Four Garmin-era rings; historical five | Different date applicability | C/I |
| D10 | Historical goals and missingness | Preserve history; unsupported excluded; unknown distinct | More states | C/I |
| D11 | Daily provenance: flat last-writer/provider snapshots | Provider observations plus canonical projection | More metadata | C/I; L |
| D12 | Duration: elapsed/timer/moving | Timer compatibility plus all clocks retained | More fields and pause tests | C/O/I; L |
| D13 | Distance: GPS/device/override | Device summary canonical; retain GPS and owner override | Multiple explicit bases | C/O/I; L |
| D14 | Duplicate reconciliation: automatic merge/delete/review | Deterministic prevention and reversible review | Some owner work | C/I; L |
| D15 | Polling: 5/15/30/60/daily | Start at 30 minutes after limits validation | Freshness versus requests | O/I; L |
| D16 | Hosting: Vercel/Firebase/dedicated | Vercel Node initially if benchmarks/plan fit | Runtime boundaries | C/R/O/I; L |
| D17 | MEA retirement: total/selective/parallel | Selective controls across every execution path | Native work required | C/I; installed build gate |
| D18 | Recovery: individual metrics/combined score | Individual metrics first | Less immediate simplification | O/I; L |
| D19 | Advanced running metrics: immediate/phased/defer | Phased power/dynamics | Later delivery | O/I; L |
| D20 | Coach expansion: none/derived/raw | Approved derived trends and reliability | Context design work | C/I; L |
| D21 | Prediction changes: immediate/separate research | Separate experiments; preserve production methods | Delayed model benefits | C/I; L |
| D22 | Corrections/deletion/timezone/multisession policy | Versioned corrections, no single-404 deletion, explicit timezone/session rules | More lifecycle handling | C/O/I; L |


# Q. Live API proof-of-concept requirements

Prompt 2 should remain read-only against Garmin and isolated from production Firebase.


## Prerequisites

- Forerunner 265 configured and representative data recorded.
- Owner creates/configures credentials through an approved secure mechanism, never chat.
- Confirm Personal API eligibility/terms.
- Agree on private temporary artifact location and retention.
- Use official Personal API and official SDK only.
- No production app shell, ingestion route, Firestore writes, object-bucket creation, or MEA setting changes.

## Test matrix


| Scenario | Responses/files | Checks and comparisons | Failure conditions / uncertainty |
| --- | --- | --- | --- |
| Easy outdoor run | Search, detail, workout association, original ZIP/FIT | UTC/local time, timer/elapsed, meters, HR bpm, cadence, altitude; compare Connect and current normalized contract | Missing essential summary/time/distance; invalid FIT; unresolved cadence units |
| Long outdoor run, 120–180 min | Same | File size, record counts, CRC, decode memory/time, end coverage, Smart/Every Second behavior | Hosting bounds exceeded; silent truncation |
| Interval workout | Detail, associated workout, FIT laps/events/steps | Planned/executed segments, recoveries, pause clocks, multiple sessions | Laps mistaken for miles; duplicated child sessions |
| Treadmill | Summary and FIT | GPS absent, cumulative distance, calibration/edited summary versus original, HR and optional split derivation | Fabricated geometry; unexplained distance mismatch |
| Paused outdoor run | FIT timer events and summary clocks | Manual/auto pause; current load, pace, splits and best-effort behavior | Paused time silently counted differently |
| Strength | Summary/FIT sets if present | Type, duration, HR, calories, repetitions/weight units | Run classification or mandatory-GPS assumption |
| HIIT | Summary/FIT | Spiky HR coverage and current workout load factor | Sparse HR hidden as complete |
| Pilates/yoga | Summary/FIT | Type normalization, duration, no-GPS behavior | Unsupported class silently mapped to run |
| Overnight sleep | Sleep, HRV, daily summary | Main sleep versus naps, stage seconds, score keys, start/end units, calendar assignment | Timestamp ambiguity unresolved; absent treated as zero |
| Representative day | Daily V1/V2, HR, steps, stress, Body Battery; optional respiration/Pulse Ox | Active versus total kcal; moderate/vigorous; RHR fallback; sample cadence; late updates | Provider mixing; zero substitution; unsupported claims |

Additional fixtures:

- Smart Recording versus Every Second.
- Wrist versus chest-strap HR where available.
- Midnight, DST, travel and year boundaries.
- 204/no-data and partially populated DTOs.
- Pagination changes during discovery.
- Authentication expiry and 429 handling using controlled mocks where appropriate.
- Controlled correction/deletion scenarios only if separately approved; otherwise use fixtures.

## API/manual FIT equivalence test

For the same activity:

- Obtain the Personal API archive and manual Garmin Connect original export.
- Record archive/member metadata.
- Compare decompressed FIT checksums, not just ZIP checksums.
- If different, compare decoded message counts, timestamps, profile/developer fields, sensor values and metadata.
- Identify whether differences affect existing calculations.
- Do not declare parity merely because summary distance and duration match.

## Acceptance gates

Before production architecture approval:

- Essential fields available for representative activities.
- Units and time definitions resolved.
- Indoor, paused and multisession behavior understood.
- API/manual export differences documented.
- Memory/runtime/size limits measured.
- Missingness and sensor coverage visible.
- History and correction behavior sufficiently established.
- Quota/polling uncertainty resolved or explicitly accepted with conservative limits.
- Terms/license/retention choices approved.
- Storage/security/scheduler decisions approved.
- No production-write dependency introduced into the proof of concept.
MEA policy changes are not required to perform this isolated POC, but are required before production coexistence/cutover.


# R. Revised implementation roadmap

Each phase should be a separate reviewable delivery.


| Phase | Objective / affected modules | Dependencies and decisions | Data changes | Tests / acceptance | Deployment / rollback / complexity |
| --- | --- | --- | --- | --- | --- |
| 0. Audit | Current report; both repositories | Complete with stated unknowns | None | Source/infrastructure evidence | No deployment; done |
| 1. Live POC | Isolated API/FIT validation tools/artifacts | Device, secure credentials, Q | No production changes | Representative fixtures and export parity | No app deployment; discard under policy; medium |
| 2. Contract/security approval | Web types/adapters, source ownership, rules plan | D01–D16/D22; POC | Approved schema only | Contract review and threat/access tests | No acquisition enabled; medium |
| 3. Read adapters | healthWorkouts, routes, HR, split/cache interfaces | Contract | Fixture/new-format support | Legacy parity; no formula drift | Feature-gated readers; revert gate; medium–high |
| 4. MEA controls/checkpoint | HealthKitSyncService, observers/recovery/settings | D06/D17 | Provider cursor/policy state if approved | Every lifecycle path; mirror filtering; retained dental/weight | Native release before coexistence; re-enable policy; high |
| 5. Parser and immutable storage | New server parser/normalizer/object adapter | POC, D03/D05 | Private objects/manifests in approved staging | CRC, ZIP bounds, long files, versioning | Disabled publication; remove staged generation; high |
| 6. Identity/dedup/publication | Import jobs, mapping, summary adapter | D02/D14/D22 | New Garmin summaries/state | Idempotency, failure injection, fencing, associations | Owner gate; stop publication, retain prior version; high |
| 7. Manual/scheduled sync | Auth route, scheduler, status | D15/D16; security review | Checkpoints/bounded diagnostics | 401/429/retry/pagination/expiry | Conservative cadence; disable scheduler; medium–high |
| 8. Daily source resolver | Health services/providers and native policy | D06/D08/D11 | Provider snapshots/canonical projection | Conflicts, late arrivals, missing/zero | Stage before activation; source-policy rollback; high |
| 9. Health goals/presentation | ringMath, Health/Dashboard/settings | D07–D10 | Versioned definitions/goals | Today/week/30D/YTD/cross-cutover/DST | Feature gate; retain historical resolver; high |
| 10. Parallel validation | Both apps and monitoring | Prior phases | Approved staged/canonical comparisons | Representative weeks; no duplicate totals; source coverage | No full retirement yet; medium |
| 11. Cutover | Effective source policies and installed native build | Accepted discrepancies, owner approval | Policy switch, no rekeying | End-to-end browser/API/data and association checks | Reversible policy switch; high operational risk |
| 12. Retire overlap | Native discovery/route/HR/daily categories | Stable cutover | Stop redundant writes | Verify all paths stopped; independent sources continue | Re-enable selected category if needed; medium |
| 13. Recovery/running/Coach | New metrics/context/UI | D18–D20 | Compact optional summaries | Coverage, consent, source fidelity | Independent feature gates; medium–high |
| 14. Model research | Experimental evidence/model modules | D21; longitudinal data | Separate versioned research state | Retrospective/out-of-sample validation | No production replacement without approval; high |


### Future regression coverage

Inspecting existing Vitest and native tests established relevant unit coverage, but not a complete live-ingestion suite.

Future work needs:

- Official API response fixtures and original FIT fixtures.
- Type/unit/timezone normalization tests.
- Legacy-reader parity.
- Idempotency and concurrent publication tests.
- Provider duplicate and source-ownership cases.
- Equal-count, shorter and same-day corrections.
- Cache invalidation across every material revision.
- Manual null shoe assignments, removed rules and retired-shoe history.
- Historical race/plan association preservation.
- Effective goals and unsupported denominators.
- Firestore rules/emulator tests.
- Native execution-path policy tests.
- End-to-end isolated integration validation.

# S. Evidence and source register


## Repository evidence

Actual root paths:

- [Training Web](/Users/johnfolstrom/Desktop/Apps/training-web)
- [MEA](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard)
Principal Web references:


| Evidence | Location |
| --- | --- |
| Product rules | [PRD.md](/Users/johnfolstrom/Desktop/Apps/training-web/PRD.md) |
| Workflow and authoritative-rule warning | [CLAUDE.md](/Users/johnfolstrom/Desktop/Apps/training-web/CLAUDE.md) |
| Workout type | [healthWorkout.ts (line 20)](/Users/johnfolstrom/Desktop/Apps/training-web/src/types/healthWorkout.ts:20) |
| Converter | [healthWorkouts.ts (line 130)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthWorkouts.ts:130) |
| Best-effort persistence | [healthWorkouts.ts (line 472)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthWorkouts.ts:472) |
| Load persistence | [healthWorkouts.ts (line 581)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthWorkouts.ts:581) |
| Detail caches | [healthWorkouts.ts (line 942)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthWorkouts.ts:942) |
| Daily health | [healthMetrics.ts (line 18)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/healthMetrics.ts:18) |
| Route reads | [routes.ts (line 54)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/routes.ts:54) |
| HR reads | [hrStream.ts (line 51)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/hrStream.ts:51) |
| Load resolution | [trainingLoad.ts (line 448)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/trainingLoad.ts:448) |
| Aggregate fingerprint | [aggregatedStats.ts (line 104)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/aggregatedStats.ts:104) |
| Route cache | [routeCache.ts (line 68)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/routeCache.ts:68) |
| Detail gate | [runDetailCacheGate.ts (line 79)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/runDetailCacheGate.ts:79) |
| Route freshness | [routeCacheFreshness.ts (line 47)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/routeCacheFreshness.ts:47) |
| Split cache | [mileSplitsCache.ts (line 26)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/mileSplitsCache.ts:26) |
| Effective ring goals | [ringMath.ts (line 178)](/Users/johnfolstrom/Desktop/Apps/training-web/src/lib/ringMath.ts:178) |
| HR target rules | [hrTarget.ts (line 128)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/hrTarget.ts:128) |
| Plan matching | [planMatching.ts (line 207)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/planMatching.ts:207) |
| Duplicate detector | [duplicateDetection.ts (line 26)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/duplicateDetection.ts:26) |
| Coach context | [coachContext.ts (line 57)](/Users/johnfolstrom/Desktop/Apps/training-web/src/utils/coachContext.ts:57) |
| Coach endpoint | [route.ts (line 43)](/Users/johnfolstrom/Desktop/Apps/training-web/src/app/api/coach/route.ts:43) |
| Physiology evidence limits | [physiologyEvidenceStores.ts (line 23)](/Users/johnfolstrom/Desktop/Apps/training-web/src/services/physiologyEvidenceStores.ts:23) |
| Rules snapshot concern | [firestore.rules (line 1319)](/Users/johnfolstrom/Desktop/Apps/training-web/firestore.rules:1319) |
| On-demand route architecture | [on-demand-route-maps.md](/Users/johnfolstrom/Desktop/Apps/training-web/docs/on-demand-route-maps.md) |
| Existing capture/storage architecture | [automated-prediction-validation.md](/Users/johnfolstrom/Desktop/Apps/training-web/docs/automated-prediction-validation.md) |

Production shoe evidence, immutable revision:

- [Automatic assignment resolution](https://github.com/cgradbad89/training-web/blob/82463d6b141df3408110a17d86261c0123d7a226/src/utils/shoeAutoAssign.ts#L107)
- [Shoe persistence service](https://github.com/cgradbad89/training-web/blob/82463d6b141df3408110a17d86261c0123d7a226/src/services/shoes.ts#L185)
- [Shared shoe provider](https://github.com/cgradbad89/training-web/blob/82463d6b141df3408110a17d86261c0123d7a226/src/contexts/ShoeDataContext.tsx#L1)
Principal native references:


| Evidence | Location |
| --- | --- |
| Incremental synchronization | [HealthKitSyncService.swift (line 213)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:213) |
| Global watermark | [HealthKitSyncService.swift (line 1047)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1047) |
| Summary creation | [HealthKitSyncService.swift (line 1198)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1198) |
| Route extraction | [HealthKitSyncService.swift (line 1358)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1358) |
| Background handling | [HealthKitSyncService.swift (line 1589)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1589) |
| Daily synchronization | [HealthKitSyncService.swift (line 1867)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1867) |
| Date-key helper | [HealthKitSyncService.swift (line 1999)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:1999) |
| Sleep aggregation | [HealthKitSyncService.swift (line 2267)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:2267) |
| Hourly HR | [HealthKitSyncService.swift (line 2531)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:2531) |
| Mile HR splits | [HealthKitSyncService.swift (line 2697)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:2697) |
| HR chunking | [HealthKitSyncService.swift (line 3716)](/Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard/TrainingDashboard/HealthKitSyncService.swift:3716) |

Native supporting inspection included ObserverService, HealthWorkoutStore, DerivedMetricsStore, package/project configuration, CONTRIBUTING.md, MODULE_RULES.md, MODULE_MAP.md, SYNC_RECOVERY.md, ROUTE_CHECKPOINT_PROPOSAL.md, and historical handoff documentation. No native PRD.md, CLAUDE.md, or applicable on-disk AGENTS.md was found. Supplied user instructions were applied.


## Official external evidence

Verified November 30, 2026:

- [Garmin Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/)
- [Garmin Personal API FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/)
- [Garmin Swagger documentation](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/)
- [Published OpenAPI bundle](https://developer.garmin.com/component---src-pages-gc-developer-program-personal-swagger-docs-js-7ced9e541531dfdd103f.js)
- [Official Python client](https://github.com/garmin/connect-personal-api-python), inspected HEAD 958ef5883ba3b74f1b27a5c00dafc4e96351e723
- [FIT overview](https://developer.garmin.com/fit/overview/)
- [Official JavaScript FIT SDK](https://github.com/garmin/fit-javascript-sdk), inspected HEAD 76389067bafab17e2b75b98332a75c20d7699ff5
- Forerunner manual pages linked in G and K.
- Vercel scheduling/function documentation linked in L.
- Firestore pricing/quotas and Cloud Storage pricing linked in H.
Published Personal API schema fingerprint:

    ff3ffc1cd615ca594814d7fa52aa24aae4987d1b068860c3334d0d5019b005dd
The external schema was inspected in memory; no schema/report file was created.


## Verification performed

Actual non-mutating checks:

    ./node_modules/.bin/tsc --noEmit --incremental false --pretty false -p tsconfig.build.json
Result: exit 0.

    git diff --check
Result: exit 0 in both repositories.

No current unit-test count is claimed. No complete Vitest suite, native build/tests, production build, authenticated browser flow, or Firestore data query was run.


# T. Final recommendation

CONDITIONALLY READY — proceed to an isolated live Garmin API proof of concept after device setup, secure credential configuration, and agreement on private test-artifact handling.

The proposed hybrid direct-ingestion architecture fits the application, but remains provisional until representative exports establish essential field availability, units, timing, coverage, resource use, and retention suitability.

Before production implementation, resolve the material API unknowns and approve the source/data contract. Before production coexistence, fix the MEA checkpoint/source-policy hazards, review deployed security, and preserve production shoe behavior.


## Required output report

- Audit result: PARTIAL — source and read-only deployment discovery completed; live Garmin and deployed data/security verification remain outstanding.
- Training Web repository: /Users/johnfolstrom/Desktop/Apps/training-web; version 0.1.0; branch hub/glance-training-targets; HEAD c63bae2033bccfe01c637f40363794ae7156cb36. Production separately verified at main commit 82463d6b141df3408110a17d86261c0123d7a226.
- MEA repository: /Users/johnfolstrom/Desktop/Apps/Old Apps/TrainingDashboard; version 2.2, build 1; branch main; HEAD d25c4bb96c38fc5276402ce82813acfc1d732471.
- Files inspected: 91 principal on-disk files—74 Web and 17 MEA—through full or targeted inspection, plus additional type/schema reads, repository-wide searches and production Git-object inspection. Principal paths are registered in S.
- Official external sources: Garmin Personal API/FAQ/OpenAPI, official Python client, FIT overview/JavaScript SDK, Forerunner manual, Vercel schedules/functions, Firestore pricing/quotas and Cloud Storage pricing reviewed.
- Files modified: none.
- Files created: none.
- Design impact: discovery only; no design changes.
- Tests: TypeScript no-emit check passed; git diff --check passed in both repositories. Full automated suites not run; no new tests authorized.
- Build: not run; discovery remained read-only and avoided generated outputs or environment-dependent execution.
- Commit: none.
- Deployment: none.
- Production data mutation: none.
- Firestore rule changes: none.
- Firestore index changes: none.
- PRD.md updated: no — discovery only.
- Architecture recommendation: direct Garmin server ingestion with selective independent Apple Health synchronization, stable existing workout identities, Firestore summaries/manifests, private detailed objects, and revision-aware compatibility adapters.
- Product decisions required: 22 principal decisions in P, including storage, retention, ownership, intensity definitions, rings, history, polling, infrastructure and MEA retirement.
- Unverifiable: actual Garmin responses/export fields; historical availability; API/manual FIT equivalence; quotas/polling permission; correction/deletion behavior; retention/third-party terms; watch firmware, settings and sensors; ambiguous timestamp/cadence fields; parser resource use; deployed Firestore rules/indexes/exemptions; database region/billing/usage; current IAM/object policies; Vercel plan, beta availability, Fluid settings and scheduled execution; current MEA remote HEAD and installed iPhone build; actual production health-data quality/completion; external Strava writer activity; consumers outside inspected repositories; complete current test/build status.
- Deferred or blocked: all implementation, live authentication, credential creation, source-policy changes, rules/index changes, storage provisioning, backfills/migration, cutover, UI changes, optional analytics and model research. Production approval also awaits live POC results, security review, terms/license review and owner decisions.
- Next action: Prompt 2: isolated official Garmin Personal API/FIT validation using the Q test matrix, private local artifacts, explicit export comparisons and measured parser behavior; no production Firestore writes or MEA synchronization changes.
