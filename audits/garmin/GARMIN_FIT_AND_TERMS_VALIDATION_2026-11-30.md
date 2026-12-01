# Training Web — Garmin Phase 2B-1 FIT and terms validation

November 30, 2026 (America/New_York) · Validation / discovery · **Overall result PARTIAL**

## A. Executive result

- **A1 export parity passed.** The retained Personal API ZIP and the owner-supplied Garmin Connect manual original both contain the same **200,816-byte FIT**, confirmed by decompressed SHA-256 and direct byte comparison. Six bytes differ across the ZIPs, all in ZIP wrapper timestamp fields. This result applies to one outdoor run. **F/L**
- **The FIT timing anomaly is present in both exports.** An independent wire read and both SDK decode modes agree that the Activity, Session and five Lap timestamps repeat the session start. Garmin's documentation supports reading Session and Lap spans from start plus elapsed duration. It does not establish the reason for the repeated timestamp values. The workout-level alternative reconciles on A1. Two lap boundaries exceed a one-second cross-check, so precise segment boundaries remain provisional. **F/O/I**
- **Garmin Connect display comparison is pending.** The owner supplied the manual original. The designated evidence locations contained no displayed summary. **P**
- **Personal API terms remain a global gate.** Garmin publicly describes single-user personal applications using their own data. The exact accepted agreement was unavailable. The separate FIT SDK license addresses internal use, third-party access, distribution, modification and benchmarking. Hosted Garmin processing, retention and outbound Coach use require further resolution. **O/I/P**

Evidence labels follow the prior audit. **O** official documentation, **L** retained live Personal API evidence, **F** decoded or directly inspected original FIT, **C** current-main source or repository evidence, **S** offline synthetic fixture, **I** inference or proposal, **P** owner decision or evidence required. No new live API evidence was acquired.

## B. Environment and reference revisions

- GitHub main was verified by read-only comparison against [commit 89815ec6257e3ae17753ea2a6143db74663b3955](https://github.com/cgradbad89/training-web/commit/89815ec6257e3ae17753ea2a6143db74663b3955). GitHub returned identical, with zero commits ahead or behind. The read-only GitHub connector resolved the reference after command-line DNS failed. The retained main snapshot matched the GitHub blobs for `PROMPT_RULES.md` (`063b5992039fe334a18403036eeca72af3f9f9ad`), `CLAUDE.md` (`670c321625d811f8481777d4107c09761e0644f7`) and `PRD.md` (`31808e46246b3e58961b94c069b159ac436300dc`). Reviewed the prompt and workflow rules, and the PRD's workout schema, domain and calculation contracts and Garmin initiative. Section 8's pending wording predates the completed discovery and partial live evidence documented below. The supplied AGENTS instructions applied. No on-disk AGENTS or override file was found in the applicable ancestry or retained main snapshot.
- Local checkout `hub/glance-training-targets` remained at `c63bae2033bccfe01c637f40363794ae7156cb36`. Local `main` and `origin/main` remained at `82463d6b141df3408110a17d86261c0123d7a226`. The validation used the current-main references and the owner-supplied local Garmin documents. **C**
- Reviewed local [Discovery audit](GARMIN_DISCOVERY_AUDIT_2026-11-30.md), [initial API validation](GARMIN_API_VALIDATION_2026-11-30.md), [Phase 3A decision log](../../docs/garmin/GARMIN_DECISION_LOG.md), [preliminary architecture](../../docs/garmin/GARMIN_ARCHITECTURE.md) and [implementation plan](../../docs/garmin/GARMIN_IMPLEMENTATION_PLAN.md). The five pre-existing Markdown files were fingerprinted before and after this review.
- Examined the prior private `DEPENDENCIES.json`, `decode_fit.mjs`, the A1 portion of `api-evidence.json`, the retained `normalized/A1-workout.json` timing projection, the original API ZIP and its existing extracted FIT, and the one candidate manual archive. Used the prior harness's decoder/options as a reference. A separate read-only harness avoided overwriting its evidence and ran a raw pass with scaling, expansion, date conversion, enum conversion and heart-rate merging disabled.
- Verified the Phase 2 workspace, manual-export directory and applicable private subdirectories/files as owner-only before opening sensitive inputs. Archive and evidence reads enforced owner UID, permissions, regular file type, no symlink following and size limits. Local execution used macOS 26.6.2 arm64, Python 3.13.15 and Node 26.7.0. The official [JavaScript SDK](https://github.com/garmin/fit-javascript-sdk/tree/76389067bafab17e2b75b98332a75c20d7699ff5) is `@garmin/fitsdk` 21.222.0, commit `76389067bafab17e2b75b98332a75c20d7699ff5`. Verified the SDK archive and license SHA-256 against the prior pins, and matched 27 package, license and source files to the archive before concluding the validation.

## C. Manual export identification and integrity

The owner-provided manual directory contained one candidate ZIP. Its decompressed FIT matched the retained A1 API member exactly, including its entire message sequence. That content match established A1 identity without relying on filename convention. The retained API ZIP and its FIT member also matched the prior private acquisition manifest and the existing extracted FIT. Activity filenames, identifying hashes and device or account metadata are omitted. **F/L**

| Check | Retained API ZIP | Manual original ZIP |
| --- | ---: | ---: |
| Archive size | 87,217 bytes | 87,217 bytes |
| FIT members | 1 | 1 |
| Compressed member | 87,055 bytes | 87,055 bytes |
| Decompressed FIT | 200,816 bytes | 200,816 bytes |
| ZIP member CRC | Pass | Pass |
| FIT signature, exact length, independent header and file CRC | Pass | Pass |
| Official SDK format and integrity checks | Pass | Pass |
| SDK errors, raw / scaled | 0 / 0 | 0 / 0 |

Extraction used in-memory bounded ZIP reads and fixed private output aliases. The Phase 2B-1 limits were 8 MiB archive, one regular unencrypted root FIT member, 16 MiB decompressed, at most 100× expansion, and stored or DEFLATE compression. Member names were inspected for safety and never used as output paths. Both FITs used a 14-byte header, a 200,800-byte payload and a two-byte file CRC. The FIT header declares protocol 1.0 and profile 21.184. These intake bounds and the wire reader are scoped to this experiment. **F/I**

## D. API versus manual FIT comparison

**The FIT files are byte-identical.** The ZIP SHA-256 values differ. A byte-offset comparison located all six differences in the local and central directory DOS date/time fields. The compressed payloads also match. No FIT metadata or measurement difference was observed. For a future content revision check, use the decompressed FIT digest plus separately tracked provider revision metadata. **F/I**

Raw and scaled decoding each matched across all decoded groups, individual record, Lap, Session, Activity, Event and timestamp-correlation rows, message definitions and global message order. Both originals contain **8,153 data messages, 40 definitions, 19 SDK-named message types and 12 types unknown to the pinned profile**. The raw defined inventory included 436 known and 493 unknown distinct message/field pairs. Populated decoded keys numbered 257 known and 336 numeric unknowns in the raw pass, and 269 known and 336 unknowns in the scaled pass with profile expansion. These are distinct pairs, with a field counted once per message type. Definition counts include fields that may only carry invalid or absent values. **F**

| Group | Messages per export | Populated named keys, raw / scaled | Populated unknown keys |
| --- | ---: | ---: | ---: |
| Record | 2,554 | 17 / 17 | 6 |
| Lap | 5 | 44 / 47 | 1 |
| Session | 1 | 49 / 52 | 8 |
| Event | 3 | 5 / 6 | 0 |
| Activity | 1 | 7 / 7 | 0 |
| Timestamp correlation | 1 | 3 / 3 | 0 |

Other named counts include 2,592 GPS Metadata, 14 Device Info, 10 Time in Zone, 6 Battery, 4 Split, 4 Split Summary and 1 each for File ID, File Creator, Device Settings, User Profile, Sport, Training Settings and Zones Target. The unknown FIT message numbers and counts were 22 (7), 79 (1), 113 (4), 140 (1), 141 (1), 233 (2,592), 288 (2), 325 (293), 326 (44), 327 (4), 394 (1) and 499 (1). No developer data IDs, developer field descriptions, developer field definitions or decoded developer-field values appeared. Unknown native fields persisted in both exports. Their meanings and developer-field parity for exports that actually contain such fields remain untested. **F**

| Record coverage | API / manual |
| --- | --- |
| Timestamps, coordinate pairs in valid geographic ranges, distance, enhanced altitude | 2,554 / 2,554 records in each export |
| Positive HR, power, cadence and fractional cadence | 2,554 / 2,554 each |
| Step length, ground contact time, vertical oscillation and vertical ratio | 2,546 / 2,554 each |
| Ground-contact balance | 0 / 2,554 each |

The retained API detail and the FIT Session agree on UTC start, distance, timer, elapsed, average speed, average/max HR, average/max running cadence, elevation gain/loss, activity calories, average/max power and numeric aerobic/anaerobic Training Effect. FIT running cadence adds fractional cycles before converting to steps/min. API step length and vertical oscillation align after cm-to-mm conversion, and vertical ratio agrees. The retained detail includes populated top-level `groundContactTime`, agreeing with FIT `avgStanceTime` within 0.000006 ms. That specific finding supersedes the earlier audit's summary-table entry stating top-level absence. FIT `trainingLoadPeak` equals retained API `activityTrainingLoad` numerically for A1. Semantic equivalence across Garmin views or firmware remains open. The comparison against moving duration and displayed values is addressed below. **F/L**

## E. Timing anomaly investigation

All seven Activity, Session and Lap field-253 values equal the Session start in both originals. The independent reader walked FIT definitions and read the on-wire unsigned timestamp values. Both SDK passes matched those offsets and the independently read lap/session starts and millisecond-scaled durations. The earlier normalized fixture's end also matched API UTC start plus API elapsed at millisecond precision. **The original bytes already contain the repeated timestamps.** The export comparison establishes that both routes deliver the same behavior. The device file before Garmin ingestion, any shared Garmin export transform and Garmin's reason for this encoding remain unverified. **F/L/I**

Activity, Session and all Lap messages precede the first Record and Event, consistent with Garmin's documented summary-first ordering. The pinned profile represents the common timestamp and start values in integral FIT-epoch seconds. Session/Lap elapsed fields carry milliseconds, with separate timer fields that exclude pauses. Garmin's decoding guide defines the Session/Lap time spans by start plus elapsed and treats Record/Event timestamps as points. The prescribed span interpretation fits the observed workout-level clocks. The documentation does not prescribe setting every summary timestamp to the common start, including subsequent laps. The encoding cause and full timestamp-field semantics therefore remain unresolved. **O/F/I** [Garmin FIT Activity File](https://developer.garmin.com/fit/articles/file-types/activity.html), [Decoding FIT Activity Files](https://developer.garmin.com/fit/articles/cookbook/decoding_activity_files.html), [FIT Date Time](https://developer.garmin.com/fit/articles/cookbook/datetime.html), [pinned FIT profile](https://github.com/garmin/fit-javascript-sdk/blob/76389067bafab17e2b75b98332a75c20d7699ff5/src/profile.js).

- **Start and end evidence.** FIT Session start, retained API `startTimeGMT`, timer start and first Record agree. First through last Record span offsets 0 through 2,553 s, with all 2,553 gaps equal to one second. The timer group starts at offset 0 and stops with `stopAll` at 2,553 s, 0.493 s after start plus elapsed. The only other event is a marker at 360 s (event enum 39), with no established pause or other semantic interpretation.
- **Three durations.** Session timer, Session elapsed, Activity timer and the corresponding retained API timer/elapsed all equal 2,552.507 s. API moving duration is 2,546.739 s, 5.768 s shorter. FIT Session `totalMovingTime` is defined in the profile and unpopulated here, as it is on all five A1 laps. Equal timer and elapsed, uninterrupted Record spacing and lack of a mid-activity stop/resume support treating this sample as unpaused for validation.
- **Correlation.** One timestamp-correlation message is populated. Its UTC timestamp and system timestamp equal the start. Its separate local time gives the same offset as the Activity local/UTC pair and the retained API local/UTC start pair. No fractional or millisecond correlation fields are populated. It confirms the start-time mapping for A1 and provides no end-time or pause boundary. Travel and DST behavior remain untested.

| FIT lap index | Start offset, s | Elapsed = timer, s | Start + elapsed, s | Next start or Session end minus calculated end, s |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 609.334 | 609.334 | +1.666 |
| 1 | 611 | 633.211 | 1,244.211 | −0.211 |
| 2 | 1,244 | 635.038 | 1,879.038 | −0.038 |
| 3 | 1,879 | 635.739 | 2,514.739 | +0.261 |
| 4 | 2,515 | 39.185 | 2,554.185 | −1.678 |

Session `firstLapIndex=0` and `numLaps=5` link all five laps. Lap sums agree with the Session's elapsed, timer and distance. The +1.666 s internal gap and −1.678 s terminal delta exceed the proposed single-second reconciliation screen. A1 gives no basis for classifying them as pauses or attributing both to rounding. **F/I**

| Clock | Proposed contract for Phase 3B | Evidence and limit |
| --- | --- | --- |
| Workout start | Treat schema-qualified API GMT as UTC. Cross-check FIT Session start and timer start. For a single-session FIT-only candidate, use Session start with source provenance and the same validation checks where fields exist. Keep local date/zone separately. | A1 absolute starts agree. Travel, DST and session selection remain open. |
| Workout end | For the bounded single-session outdoor candidate, calculate UTC start + explicit elapsed. Cross-check terminal timer event and last Record where applicable, retaining observed timestamps and deltas. Treat summary timestamps as source metadata. | Verified A1 calculation. End is derived. Withhold automatic promotion when the chosen clock is missing or materially conflicts with appropriate evidence. |
| Timer | Keep API `duration` and FIT `totalTimerTime` separately attributable. Use the verified timer basis for eligible existing workout calculations, subject to D12 and consumer gates. | A1 matches exactly. Pause/resume and other sports need validation. |
| Elapsed | Keep API `elapsedDuration` and FIT `totalElapsedTime` independently, including pauses by definition. | A1 matches exactly and cannot demonstrate the timer/elapsed split. |
| Moving | Keep the explicit provider moving duration. For FIT-only input, expose a populated `totalMovingTime` only as a separate source value pending validation of its relationship to Garmin Connect/API moving. Missing stays missing. | API value exists here, FIT field unpopulated. |
| Laps | Associate by Session lap index/count when valid, and keep raw Lap start, timer and elapsed separately. Record `start + elapsed` as a candidate end and check adjacent starts and Session end. Flag the affected intervals and defer exact Record-to-Lap assignment or segment analysis when inconsistent. | Lap ordering and aggregates verified. Seam/endpoint contract unresolved. |
| Pauses | Model intervals only from supported paired timer stop/start transitions in the correct group and session. Preserve final stop separately. Flag missing, ambiguous or unpaired events. Use sample gaps and duration deltas for diagnostics. | Only one start and terminal stop observed. Real pause and Auto Pause semantics remain gated. |
| Precision | Retain original integral FIT seconds and millisecond-scaled durations. For A1-like comparisons propose ≤0.001 s between equivalent declared durations and ≤1 s when checking a second-resolution timestamp against an applicable derived boundary. Preserve deltas. Keep any display tolerance tied to its observed unit and rounding rule. | Provisional screening thresholds. A1 workout end passes, two lap checks are flagged. Real Smart Recording, paused, indoor and multisession examples may need different eligibility and boundary rules. |

## F. Garmin Connect displayed-summary comparison

**Pending.** No owner-supplied Connect display screenshot, text export or equivalent was present in the designated manual-export and retained validation locations. The manual FIT establishes file parity. Visible labels, displayed values, rounding and activity layout require separate evidence. No Garmin account page or activity data was requested during this validation. **P**

| Display items to reconcile | Retained comparison basis |
| --- | --- |
| Distance and activity, moving and elapsed durations | Device Session distance and explicit API/FIT clocks. FIT moving is unavailable for A1. Preserve units and compare each labeled time separately. |
| Average pace | A1 timer/distance gives 627.662 s/mi, and moving duration/distance gives 626.244 s/mi. Retain both calculations and compare against the actual displayed metric definition and precision. |
| Average/max HR, average/max cadence, elevation gain/loss | Matching API/FIT aggregates, with a single running cycles-to-steps conversion. |
| Calories | FIT total calories agrees numerically with API activity calories. API BMR calories are separately populated. Determine which field the visible label denotes and keep Apple Health workout active energy as a separate semantic validation. |
| Running power and dynamics | Running power summary, step length, vertical oscillation, vertical ratio and ground contact time reconcile across API/FIT after unit conversion. Check display labels and units. |
| Lap summaries | Compare display lap order, clocks and distance with the five FIT laps. The retained API split categories summarize different groups of measurements. Apply the Lap limitations in E. |
| Training Effect and activity load | Compare the Garmin aerobic/anaerobic fields and activity load against the visible provider labels. They remain separately sourced from Training Web's load and prediction calculations. |

## G. Personal API agreement findings

All public references were retrieved or rechecked on **November 30, 2026 America/New_York**. Version/date below describes the observed source. The data/processing conclusions remain conditional on the exact accepted agreement. **O/P**

| Document | Version or date found | Relevant sections and evidence |
| --- | --- | --- |
| Garmin Connect Personal API | Undated public page | Key-creation procedure requires acceptance of terms. Authentication guidance documents exchanging a key for an access token. [Official documentation](https://developer.garmin.com/gc-developer-program/personal/personal-api/) |
| Garmin Connect Personal API FAQ | Undated public page | General section describes individual access to one's own data and personal applications and places commercial multi-user apps outside the stated scope. Getting Started and Authentication describe key expiries, revocation, token validity and the absence of a refresh token. [Official FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/) |
| Using Garmin Connect Personal API | Undated public support article | Overview and key-creation sections confirm personal scope and terms acceptance. [Garmin Customer Support](https://support.garmin.com/en-US/?faq=HfTwLfw1Gn2A7WS1GdAMH8) |
| Garmin Connect Personal API Swagger / OpenAPI | Retained official OpenAPI `info.version` 1.0.0 with compact SHA-256 `ff3ffc1cd615ca594814d7fa52aa24aae4987d1b068860c3334d0d5019b005dd` | Documents activity download and `SummaryDTO` start/duration/energy fields. This version identifies the technical schema. [Official Swagger](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/) |
| Exact accepted Personal API terms | Unavailable. Actual title, version, acceptance date, effective date and clauses unverified. | Owner supplied no copy in the designated evidence locations. Public sources describe acceptance and did not establish the text accepted for this key. Commercial Garmin Connect Developer Program, Garmin Health and Connect IQ terms were excluded as substitutes. |

The FAQ documents personal access to one's own Garmin account data and the intended individual-app scope. It establishes 30-, 90-, 180-day or one-year key options, token validity of up to 24 hours or key expiry, and loss of access from key revocation. These public statements provide evidence on intended use and authorization mechanics. Specific contractual grants, conditions and restrictions on data handling require the accepted text. **O/P** [Garmin Personal API FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/).

| Use | Assessment and required evidence |
| --- | --- |
| Single-owner personal Training Web | Purpose fits the public individual-use description. Confirm the accepted agreement applies to this app, access model and data flow. |
| Vercel server-side processing | Technical candidate under D16. Confirm transient host processing, worker and region boundaries, diagnostics and subprocessors under the accepted terms and SDK license. |
| Private Firestore | Confirm permission for the exact persisted summary, normalized telemetry and revision fields, and Google/Firebase processing under owner-only access. |
| Private object storage | Confirm cloud transfers, processor/region constraints and the specific data classes permitted. Private IAM is a separate security requirement. |
| Original FIT retention | Confirm temporary versus durable retention, format, lifetime and reprocessing purpose, and any differences between API acquisition and owner-supplied exports. D05 stays deferred. |
| Normalized telemetry and derived metrics | Seek distinct treatment for sample streams, summary fields, rollups and persisted derived or mixed metrics. Define permitted uses and lifetime for each. |
| Backups and deletion | Confirm treatment of versions, archives, backups, restoration, expiry, revocation and account deletion. The FAQ addresses invalidation of access. Data lifecycle obligations remain unknown. |
| Automated polling and rate limits | Public docs reviewed supplied no verified quota, allowed cadence, history limits or polling grant. Prior ordinary requests supplied no quota headers and no real throttle evidence. Establish bounded owner-triggered usage separately from automatic polling and retry rights. D15 stays deferred. |
| Third-party processing | Confirm whether providers and their subprocessors may receive/process Garmin data, under which conditions, in which regions and for which purposes. |
| AI Coach | Local derivation and outbound raw, derived or Garmin-influenced inputs need appropriate use analysis. Provider inference, logging, retention, evaluation and training require explicit scope. Keep production egress Garmin-free under D20. |

No Personal API terms were accepted and no key operations or Garmin support outreach took place.

## H. FIT SDK licensing implications

The **Flexible and Interoperable Data Transfer (FIT) Protocol License Agreement** shipped with the pinned SDK. It has no printed version or effective date in the file. Source is the official JavaScript SDK commit and the previously retained package. The verified license SHA-256 is `6cc7ff94b5afc8c3a2b14aeb3e90da97a9fb6c8d40644304da94df5cf56428cf`. Reviewed November 30, 2026 America/New_York. **O** [Pinned Garmin FIT SDK license](https://github.com/garmin/fit-javascript-sdk/blob/76389067bafab17e2b75b98332a75c20d7699ff5/LICENSE.txt).

| Clause | Explicit language in substance | Training Web implication |
| --- | --- | --- |
| Preamble and §1 | Use signifies agreement. The conditioned grant is limited, royalty-free, non-transferable and non-sublicensable, for internal business purposes, including FIT protocol use in licensee software and modifications subject to §3. Garmin reserves ungranted rights. | Confirm how the grant applies to this single-owner hosted use. Pin and review the actual license used for any later package release. |
| §2(a), (c), (d), (h) and §3 | Preserve proprietary notices and protocol compliance. Third-party availability/distribution and certain source-disclosure or modification-rights terms are restricted. Modifications must preserve FIT interoperability and version compatibility. | Confirm private Vercel artifacts, provider access, packaging and any distribution plan. Keeping a bundle server-side is a technical control. Review whether the arrangement fits the grant. |
| §2(f) | Use for SDK benchmarking or competitive analysis is restricted. | This phase ran interoperability and integrity tests without decoder performance measurement or comparison. Confirm scope for worker acceptance tests, runtime profiling or operational telemetry before measuring SDK performance. |
| §§4–5 | Confidentiality obligations and stated exclusions apply to the licensed technology. Modifications and feedback carry rights for Garmin. | Keep SDK access and any output sharing within the reviewed scope. Assess the clauses before modifying or distributing licensed code or reporting SDK-specific internal results. No SDK edits were made. |
| §§9–10 | Termination ends rights and requires cessation and deletion as specified, with a limited exception for certain automated backup copies of confidential information. Continued use following an Update constitutes acceptance of that Update. | Define artifact removal and upgrades for the licensed technology. Resolve Garmin activity-data backups and deletion independently under the Personal API agreement. |

The FIT license covers SDK technology. It supplies no affirmative finding about Personal API permissions for the owner's health data. The prior Python example's Apache-2.0 license governs the example code. **O/I**

## I. Updated gate recommendations

All previous statuses below are from the local Phase 3A architecture gate register. The last two columns propose evidence treatment and owner action for Phase 3B. No production gate closure or owner decision is recorded here.

| Gate | Previous status and new evidence | Proposed status and remaining uncertainty | Owner action and Phase 3B impact |
| --- | --- | --- | --- |
| G01 · terms and SDK | Open global. Public documents rechecked, pinned license verified, accepted agreement absent. | **Open, global blocker** for selected live/hosted processing. Actual processing and SDK deployment rights remain unknown. | Supply exact agreement and seek interpretation of proposed data flows and SDK hosting. Phase 3B may document alternatives and assumptions. |
| G02 · original/display parity | Open. API/manual bytes, decoded fields and measurements match for A1. | **A1 original-export component passes.** Gate open for same-activity display, any scope exception and developer-field/other-export coverage where needed. | Supply A1 display evidence or approve a specific exclusion with bounded scope. |
| G03 · activity clocks | Open. Repetition verified on-wire in both originals. Workout alternative reconciles and two lap discrepancies exceed one second. | **A1 workout-level rule supported provisionally.** Exact lap/pause consumers and broader clock contract open. | Review provisional contract and explicit lap exclusions. Obtain Garmin clarification or corroborating examples before core timing signoff. |
| G07/G08 · classes/recording | Open, scoped. Identical unpaused outdoor one-second sample. | **Open outside A1's tested shape.** Real paused, indoor/calibrated, interval, long, Smart Recording and other activity classes remain. | Provide representative exports or scope exclusions. Long input bounds independently matter to G12. |
| G11/G12 · runtime/intake | Open, selected hosting. Local Node 26 bounded ZIP/FIT and offline controls passed. | **Open.** Node 24 target, exact plan, long-file bounds, concurrency, timeout, memory and recovery unverified. | Approve future scoped environment and validation method within confirmed SDK permissions. Hosting stays conditional. |
| G14/G17 · object access and lifecycle | Open. Byte parity supports content-based revisions. Terms and deletion/backup behavior unverified. | **Open for the selected cloud path.** Baseline temporary/normalized lifecycle differs from optional durable-original policy. | Approve permitted storage/IAM and data classes, retention, backup, deletion and rollback. D05 decision required only for durable originals. |
| G15 · allowed usage and scheduling | Open. Public docs still yield no verified budget or cadence. | **Open for live usage.** Basic call/retry scope and automatic polling permission/latency separate. | Obtain written guidance and scope bounded owner-triggered usage first. D15 stays deferred for scheduled use. |
| G16 · Coach boundary | Open. Terms for outbound processing remain unavailable. This phase did not exercise egress. | **Open** for proof of Garmin-free egress on core rollout. Garmin input remains a separately deferred enhancement. | Maintain D20 boundary, approve provenance and failure/denial tests, and require a later decision for expansion. |
| G18 · revisions and time/session cases | Open. A1 used a static local offset, one Session and equal contents across exports. | **Open.** Actual corrections, deletion, late uploads, travel/DST and parent/child sessions unverified. | Exclude unsupported cases explicitly or obtain sample evidence and approve behavior. |
| G19/G20 · metric meaning and compatibility | Open. A1 summary and coverage comparisons advanced, including contact time and numeric load. Display and Apple energy semantic evidence still absent. | **Open for selected metrics and consumers.** Existing algorithms and eligibility require separate verification. | Choose first-release metrics, reconcile display/energy evidence, and agree conditions for precise lap, power, dynamics and derived consumer exposure. |

Shared-workout release dependencies **G09/G10** (MEA watermark and real mirror handling), **G13** (authoritative Firestore rules and approved index/access evidence) and **G22** (parallel acceptance, halt and rollback) remain independent release blockers. This phase supplied no new evidence for them. Sleep, HRV, weight/BMI and ring gates G04–G06/G21 were outside this targeted pass.

## J. Questions requiring Garmin or owner clarification

**For Garmin, prepared for owner review**

1. Which Personal API agreement title, revision and date applies to the key? Where can the key owner retrieve the version they accepted?
2. May an owner-only app use Vercel, Firebase/Firestore and private object storage for transient processing, summary rows, normalized streams, derived metrics and original FITs? Which processor, region, onward-transfer, logging, attribution and security conditions apply?
3. What retention, backup, restoration and deletion limits apply to those data classes, including after key revocation, account deletion or termination? Do the rules differ for owner-exported originals?
4. Which quotas, lookback/pagination limits, retry guidance and polling patterns apply to a single account? Is periodic acquisition allowed, and is there a recommended cadence?
5. Is local derivation permitted for coaching? Can raw, derived or mixed metrics be sent to an inference provider if further use, logging, training and retention are restricted? What written authorization or agreements would be needed?
6. How do SDK §§1–3 apply to a private server-side bundle and hosting-provider access? What worker capacity or resource diagnostics are allowed under §2(f)?
7. For a summary-first FIT that repeats the session start in Activity/Session/Lap field 253, what timestamp semantics should consumers apply? Does Garmin define how to handle lap start/duration disagreements, fractional seconds, final stop, pauses and Connect display-clock selection?

**Owner evidence requested.** Supply the terms accepted for the existing key with version/effective or acceptance date if available, and a redacted same-activity Connect summary and lap view, with units visible. A screenshot or text capture can omit names, identifiers, absolute activity start and route. Later samples should preserve original export provenance and cover real pauses, indoor runs and multisession timing. Support questions remain unsent.

## K. Phase 3B readiness

**Ready for conditional architecture discussion of a single-session outdoor-run candidate.** This evidence supports extracted-FIT revision checks, A1's core summary inputs and a provisional workout-level elapsed/end contract. G01 and G17 block finalization of a live hosted data path. G02 and G03 still require closure or an explicitly accepted bounded exception for the selected core scope. G07/G08 require evidence for any included activity and recording modes. P05 can document unsupported cases, the remaining gates, and evidence needed for each decision. P08 live/hosted uptake and P09 shared publication retain their usage, runtime, security, data lifecycle and native coexistence gates.

Exact lap/interval analysis, unvalidated sport classes, advanced power/dynamics presentation, sleep/HRV, wellness cutover and Garmin-derived Coach expansion can be scoped out of a core outdoor-run release. D05 durable original retention, D15 scheduled polling and D20 outbound use remain **DEFERRED**. A permissible transient/normalized lifecycle, a bounded live usage policy and a verified Garmin-free Coach boundary remain relevant to core publication.

**Recommended next step:** obtain the exact accepted Personal API terms and A1 Connect display evidence. Use the two in the P05 decision package to determine whether the provisional outdoor slice can be approved and what lap use, activity modes and data flows must be withheld.

## L. Final verification and limitations

- Executed owner/mode/type checks, prior-manifest reconciliation, bounded extraction, ZIP CRC, decompressed SHA-256 and direct byte comparisons, compressed-member and ZIP timestamp localization, independent FIT CRC/wire read, SDK raw and scaled decoding, record/summary equality, known/unknown/developer inventory, coverage, unit and clock comparisons, clean isolated replay, SDK package/source matching, local Markdown fingerprint preservation, final report checks and Git state verification.
- Synthetic controls rejected 11 archive cases (invalid ZIP, traversal, absolute path, symlink, multiple members, unexpected suffix, expansion limit, archive cap, FIT cap, unsupported compression and member CRC mismatch), accepted a valid stored ZIP, and rejected two FIT controls (bit flip and truncation). No application or native suite, production build, hosted timing test or formal performance benchmark was executed.
- **Files created.** The only repository addition is `audits/garmin/GARMIN_FIT_AND_TERMS_VALIDATION_2026-11-30.md`. The owner-only temporary directory `/private/tmp/garmin-phase2b-1.AuihMxkW` retains `check_archives.py`, `compare_fit.mjs`, `archive-result.json`, `decoded-result.json`, `field-inventory.json` and `wire-evidence.json`. Temporary decompressed copies were removed. The original owner export, retained API originals and existing audit/architecture files were preserved.
- **Agent choices.** Used exact FIT bytes for identification, omitted personal content hashes and absolute activity times, reused the pinned SDK in a separate local harness, and chose workload-specific archive limits and provisional precision screens. These are validation choices, with any production equivalents subject to Phase 3B acceptance.
- **Unverifiable here.** Display values, the origin and purpose of the repeated summary timestamps, exact lap seams, actual developer-field parity in populated files, other activity/recording regimes, Garmin contractual grants, permitted quotas, hosted/runtime security and release readiness.
- **Zero production mutations, new Garmin Personal API requests, Firestore rule/index changes, commits, pushes, PRs or deployments.** No credential read, production Firebase access, MEA changes, dependency changes, provisioning, scheduling or outbound AI processing of raw or detailed activity data. PRD and the owner-approved decision record were preserved. Production implementation remains unauthorized.
