# Garmin decision log

**PHASE 3B-1 TECHNICAL DESIGN APPROVED BY OWNER — APPLICABLE VALIDATION AND ACTIVATION GATES RETAINED — IMPLEMENTATION REQUIRES SEPARATE AUTHORIZATION**

**Decision date for D01–D22: November 30, 2026.** **Owner record: 7 APPROVED, 12 CONDITIONALLY APPROVED, 3 DEFERRED.**

The “Owner wording” line in each entry reproduces the supplied decision text. APPROVED records a product requirement. CONDITIONALLY APPROVED records a preferred architecture direction with its gates still open. DEFERRED leaves the specified decision with the owner. Phase 3A grants documentation authority only. The entries below preserve the Phase 3A record as of that decision. Subsequent owner acceptance is recorded separately below. Rationale, alternatives and reconsideration triggers below are design analysis.

Evidence references use **Discovery** and **Live** for the two November 30, 2026 reports. **G01–G22** link by ID to the [current validation gates](GARMIN_VALIDATION_PLAN.md#validation-gate-register). **P01–P16** identify the [roadmap phases](GARMIN_IMPLEMENTATION_PLAN.md#phase-index).

- [Discovery audit, especially P](../../audits/garmin/GARMIN_DISCOVERY_AUDIT_2026-11-30.md)
- [Initial API validation, especially Q](../../audits/garmin/GARMIN_API_VALIDATION_2026-11-30.md)

## D01 · CONDITIONALLY APPROVED

**Owner wording** — Direct Garmin API plus selective Apple Health

- **Evidence and rationale.** Discovery D/J identified the official API and independent HealthKit coverage. Live C–F/I authenticated, downloaded and decoded one run, and found retained Apple needs. An Apple-only bridge leaves FIT and independent provenance gaps. A separate service remains a hosting choice under D16. Unofficial Garmin login is outside the acquisition contract.
- **Gates and downstream effect.** G01, G02, G07, G09, G10 and G15. D06 and D17 define selective coexistence. P07–P09 and P11–P14 use separate provider adapters and explicit ownership. Revisit if terms, available inputs or mirror handling prevent the intended separation.

## D02 · APPROVED

**Owner wording** — Preserve existing workout identities and associations

- **Evidence and rationale.** Discovery C/I documents ID-keyed overrides, exclusions, shoes, plans and races. Live H/K found stable A1 identity and compatibility with existing effective-workout inputs. Rekeying or replacing the workout model would put those associations at risk.
- **Gates and downstream effect.** G09, G10 and G20 verify the implementation, with no live prerequisite for the preservation requirement itself. D04 and D14 depend on it. P06/P09/P10/P14 retain IDs and manual state while linking provider records separately. Escalate any unresolvable identity collision or association conflict to the owner.

## D03 · CONDITIONALLY APPROVED

**Owner wording** — Prefer hybrid Firestore and private object storage, with chunks as fallback

- **Evidence and rationale.** Discovery H/I evaluated point documents, chunks and objects. Live L observed 2,554 A1 GPS points, an 11-document 250-sample chunk projection and a 91,369-byte gzip stream. Hybrid avoids per-point document amplification while retaining queryable summaries. Object-only storage still needs a queryable index. Firestore chunks add bounded serialization, ordering, revision and index requirements.
- **Gates and downstream effect.** G01, G11–G14 and G17. D05 separately controls original retention. P05/P06/P08/P09 specify immutable detail generations and compatible reads. Any chunk fallback requires explicit approval and its own security, index and load validation. Revisit if storage permission, IAM, size, latency or resource bounds fail.

## D04 · APPROVED

**Owner wording** — Do not migrate or rewrite historical Apple Watch data initially

- **Evidence and rationale.** Discovery C/H/J identified legacy route, HR, split and goal contracts. Live H/L exercised a new normalized fixture independently. Selective or full backfill would add reads, reconciliation and association risk before it is needed.
- **Gates and downstream effect.** G20 covers historical read compatibility and G22 covers preservation at rollout. D02 and D10 constrain P06/P09–P11/P14. Keep legacy readers and storage on the initial path. Revisit through separate owner scope if historical storage becomes untenable or a specific migration is required.

## D05 · DEFERRED

**Owner wording** — Production original FIT retention policy

- **Evidence and rationale.** Discovery D/I identified reprocessing value. Live G/L/O found stable extracted FIT bytes, unstable ZIP wrappers and sensitive original content, with no established production retention rights. Discard-after-normalization, local-only review and cloud retention have different reprocessing and privacy costs. No production option has been selected.
- **Required resolution.** Applicable terms, retention duration, deletion, backup and privacy policy.
- **Gates and downstream effect.** G01, G14 and G17. P05/P08/P09/P13 may plan processing only within its approved lifecycle. D03 remains independent of durable original retention. Reconsider when terms and an owner-approved lifecycle establish whether originals may be retained, in which form, where and for how long.

## D06 · CONDITIONALLY APPROVED

**Owner wording** — Effective-dated ownership for individual metrics

- **Evidence and rationale.** Discovery C/J showed incomplete field-level HealthKit lineage. Live I/N found populated movement data alongside missing nights and a weight provenance/unit issue. Immediate all-metric replacement risks gaps. Unconditional fallback or last-writer-wins obscures provenance and double counts.
- **Gates and downstream effect.** G04–G06, G09, G10, G18, G19 and G21 apply to the affected source or metric. D07–D11 and D17 guide P07/P11/P13/P14. Validate each definition, date boundary and ownership change independently. Revisit any metric whose source, coverage or definition no longer satisfies the approved contract.

## D07 · APPROVED

**Owner wording** — Retire standing hours prospectively while preserving history

- **Evidence and rationale.** Discovery J/K and Live I found no equivalent in the reviewed Personal API. Approximating stood hours would change the metric. Continuing an independent Apple standing source for the future ring set was an alternative.
- **Gates and downstream effect.** G19/G21 cover correct definition and prospective applicability. D06/D09/D10 and P11/P14 preserve historical values/goals and assign future applicability from an approved date. Revisit only by owner decision if a verified equivalent or a renewed independent Apple use case emerges.

## D08 · APPROVED

**Owner wording** — Introduce separate Garmin intensity minutes

- **Evidence and rationale.** Discovery K and Live I observed/documented separate moderate and vigorous components and a weekly Garmin target. Weighted credit, unweighted minutes, activity duration and Apple Exercise Time have different meanings. Relabeling or overwriting the Apple metric would destroy continuity.
- **Gates and downstream effect.** G19/G21 apply to field mapping, policy and any goal. D09/D10/D11 and P11/P14 preserve both components, derive weighted credit as moderate plus twice vigorous, and retain Apple history. Revisit if the provider's field semantics change. A future goal needs separate owner approval.

## D09 · CONDITIONALLY APPROVED

**Owner wording** — Four future rings: active calories, weighted intensity, steps and sleep

- **Evidence and rationale.** Discovery K proposed prospective applicability with historical five rings. Live I/N supports the movement inputs provisionally but observed no measured sleep. Keeping five future rings would require a separately supported standing measure. A configurable set adds product and denominator choices.
- **Gates and downstream effect.** G04, G19 and G21 block activation of the proposed configuration. D06–D08/D10 guide P11/P13/P14. Preserve five-ring history and obtain explicit approval for the cutover date, intensity goal and scoring behavior before activation. Revisit the direction if sleep or another ring input fails validation.

## D10 · APPROVED

**Owner wording** — Preserve historical goals and distinguish missing data from zero

- **Evidence and rationale.** Discovery K and main's ring code establish effective-date/weekday goals and historical denominator behavior. Live I shows 204, placeholder/null and true-zero observations. Flattening states would present data gaps as measured inactivity.
- **Gates and downstream effect.** G18/G19/G21 verify the future resolver without changing legacy scoring. D06/D09/D11 and P11/P14 retain historical goal versions, applicable periods and denominators. Revisit proposed future missing-data scoring if cross-cutover tests expose ambiguity. Historical rescoring requires a new owner decision.

## D11 · CONDITIONALLY APPROVED

**Owner wording** — Provider observations plus canonical daily projection

- **Evidence and rationale.** Discovery C/I found flat daily merge writes can keep stale values. Live I/M found source-tagged partial V2 observations and V1/V2 agreement for some fields on a brief recheck, with no actual correction observed. A flat last-writer scheme loses source lineage and state.
- **Gates and downstream effect.** G01, G13, G18 and G19. D06/D10 and P06/P11/P13 add source-specific observations, explicit missingness and a revisioned resolver. Revisit if corrections, provider-day semantics or legacy MEA writers cannot coexist safely under the proposed projection contract.

## D12 · CONDITIONALLY APPROVED

**Owner wording** — Provisional timer-based duration; preserve all clocks

- **Evidence and rationale.** Discovery E/F and Live E/F/K compare workout duration inputs. In A1 timer and elapsed were equal while Garmin moving duration was shorter. FIT session/activity/lap summary timestamps all equaled start. Elapsed or moving duration as the default would change timing inputs with different pause semantics.
- **Gates and downstream effect.** G02, G03, G07, G08, G18 and G20. D13/D21/D22 and P05/P08–P10 keep separate timer, movement, elapsed, event and absolute clocks. Revisit canonical duration and eligible consumers when paused, indoor and multisession evidence or provider clarification changes the compatibility assessment.

## D13 · CONDITIONALLY APPROVED

**Owner wording** — Canonical device distance; retain GPS distance and overrides

- **Evidence and rationale.** Discovery E/F and Live E/K found A1 recorded distance matched across API and FIT while integrated GPS exceeded device distance by about 0.7162%. GPS-only canonical mileage would alter inputs and exclude indoor cases. Existing efforts can retain their own GPS basis.
- **Gates and downstream effect.** G02, G07, G08 and G20. D02/D12/D21 and P06/P08–P10 keep recorded and GPS channels, explicit consumer bases and read-time owner overrides. Revisit on calibrated indoor distances, corrections or unexplained divergence.

## D14 · CONDITIONALLY APPROVED

**Owner wording** — Deterministic duplicate prevention and reversible reconciliation

- **Evidence and rationale.** Discovery I/J found no comprehensive cross-provider matcher. Live M/N validated stable provider IDs and offline de-duplication, with no observed mirror pair. Fuzzy automatic merge/delete could collapse legitimate overlaps or remove owner associations.
- **Gates and downstream effect.** G09, G10, G18, G20 and G22. D02/D06/D17 and P07/P09/P10/P13/P14 use deterministic same-provider claims, multi-signal review and a reversible analytical exclusion. Revisit mirror rules and review thresholds if real-pair or false-positive evidence changes.

## D15 · DEFERRED

**Owner wording** — Automatic polling frequency

- **Evidence and rationale.** Discovery L discussed candidate intervals. Live M observed no quota headers or upload-latency timeline. Candidates such as 15, 30 and 60 minutes trade freshness for request and hosting load. Manual synchronization is the proposed initial control.
- **Required resolution.** Applicable API limits, polling permission, latency and hosting constraints.
- **Gates and downstream effect.** G15 and G11/G12 for its chosen runtime. D16/D22 and P12–P14 keep automatic polling inactive until separately approved. Reconsider when permitted call budgets, recovery demand and measured upload latency support an owner choice.

## D16 · CONDITIONALLY APPROVED

**Owner wording** — Prefer Vercel hosting, subject to runtime and security validation

- **Evidence and rationale.** Discovery B/L documented the existing host and a Node 24 target. Live B/L exercised a local Node 26.7.0 parse, with no long or hosted test. Vercel offers operational continuity. A dedicated worker or Firebase service could offer different isolation and resource limits at higher operational complexity.
- **Gates and downstream effect.** G01, G11–G15 and G17 for the selected path. D03/D15/D22 and P05/P08/P12/P13 require permitted hosting, runtime fit, private state, controlled execution and recovery. Revisit the hosting choice if limits, permissions or security prevent a bounded implementation.

## D17 · CONDITIONALLY APPROVED

**Owner wording** — Retain MEA with individual synchronization controls

- **Evidence and rationale.** Discovery B/J and Live N identify the shared `syncedAt` watermark, no complete category policy and independent dental/weight/BMI needs. Total retirement loses those inputs. Unfiltered parallel writes invite duplicates and source collisions.
- **Gates and downstream effect.** G09/G10 are required before shared-workout coexistence. G06/G18/G19 govern affected daily categories. D01/D06/D14 and P07/P11/P13/P14 apply controls across native paths and verify the installed build. Revisit category retirement only with validated replacement, a safe checkpoint and explicit cutover approval.

## D18 · CONDITIONALLY APPROVED

**Owner wording** — Individual recovery metrics before a combined readiness score

- **Evidence and rationale.** Discovery N and Live I/J found partial-day Body Battery, stress and respiration, with sleep and HRV unpopulated. A combined score would hide unequal coverage and require independent product and model validation.
- **Gates and downstream effect.** G01, G04, G05, G17 and G19 apply per metric. D06/D11 inform P11/P15. Use source-labeled individual observations with adequate trend coverage. Revisit a combined readiness score only as separate owner-approved product work.

## D19 · APPROVED

**Owner wording** — Introduce running power and dynamics in phased enhancements

- **Evidence and rationale.** Discovery G/N and Live F/J found watts on 2,554 of 2,554 A1 records and several dynamics on 2,546. Immediate exposure would add unverified sport, unit and coverage assumptions. Indefinite postponement would leave observed inputs unused.
- **Gates and downstream effect.** G07/G08/G19/G20 as applicable to each enhancement. D12/D13/D18 and P15 stage optional support after core stability with field-specific acceptance. Revisit sequencing or exposure if availability varies across devices, sports or accessories.

## D20 · DEFERRED

**Owner wording** — Garmin-derived outbound AI Coach context

- **Evidence and rationale.** Discovery F/N and Live K/O show existing Coach inputs can be built locally. No outbound request or Garmin processing permission was established. Raw, derived and no-input options have different privacy and terms implications.
- **Required resolution.** Applicable processing permissions and privacy review.
- **Gates and downstream effect.** G01/G16/G17. D06/D11/D18 inform provenance. P06/P09–P14 must keep Garmin records and every Garmin-influenced aggregate or summary out of outbound Coach context. P16 requires a new owner decision backed by processing permissions and a tested privacy boundary.

## D21 · APPROVED

**Owner wording** — Preserve existing race predictions and training-load methodologies

- **Evidence and rationale.** Discovery F and Live K exercised existing load inputs on one normalized run with synthetic settings and inspected prediction dependencies. One activity cannot support recalibration. Garmin Training Effect/activity load use separate provider definitions.
- **Gates and downstream effect.** G03/G07/G08/G20/G22 apply to eligible inputs and rollout. D12/D13/D22 and P06/P10/P13 retain formulas, qualification gates, evidence limits and existing load bases. Revisit changes only through separate owner-approved P16 research with adequate longitudinal and race evidence.

### December 11 approved product direction

The approved product baseline makes Health analytical, the Weekly Dashboard training-first, Personal Insights race-first and Plan Insights focused on race preparation. Garmin Exercise Load becomes the primary display after a separately approved, effective-dated cutover and qualification across supported workouts. Training Web load history and dependent calculations are retained during the transition. Load scales remain separate. Garmin dated race predictions become primary for their qualified scope only after supported acquisition is verified. Training Web keeps its future race-day forecast and custom plans.

D21 governs historical results and existing calculation methods. Cutover dates, release criteria, retirement of dependent calculations and acquisition or rollout authorization require separate approval. [Metric disposition](GARMIN_ARCHITECTURE.md#product-direction-and-metric-disposition)

## D22 · CONDITIONALLY APPROVED

**Owner wording** — Versioned corrections, explicit clock policies and safe deletion handling

- **Evidence and rationale.** Discovery I/L and Live F/G/M show unchanged FIT-member hashes across changed ZIP wrappers, unresolved summary clocks and offline failure/revision checks. In-place replacement can mix old/new detail or erase the only usable generation. One 404 is insufficient evidence of source deletion.
- **Gates and downstream effect.** G02, G03, G07, G08, G12, G15, G17, G18, G20 and G22. D02/D12–D15 and P05/P08–P10/P12–P14 use staged revisions, fencing, explicit time/session policies and owner-safe tombstone and rollback rules. Revisit when actual corrections, deletion semantics or multisession evidence call for a different contract.

## Subsequent owner acceptance

**November 30, 2026 · G02.** The owner stated:

> I accept the bounded A1 transcription evidence and approve closing the core A1 portion of G02. Exact lap timing, broader activity compatibility and all remaining terms, security and production gates remain open. Production implementation is not authorized.

The manual Garmin Connect original and Personal API original have byte-identical 200,816-byte FIT content. The six differing ZIP bytes were timestamp fields. The display comparison used browser transcription without screenshots. The owner accepted that limitation for this one outdoor run. Of 205 comparisons, 46 were exact, 46 agreed within displayed rounding, 68 reconciled after unit conversion, two used different measurement definitions, three discrepancies remained unresolved, 39 comparisons were unavailable and one measurement was display-only. [Export and timing evidence](../../audits/garmin/GARMIN_FIT_AND_TERMS_VALIDATION_2026-11-30.md) · [Display reconciliation](../../audits/garmin/GARMIN_DISPLAY_RECONCILIATION_2026-11-30.md)

For A1, Garmin active energy was **434 kcal**, derived from **496 total minus 62 resting**. Ground contact time of 290.9 ms reconciled to displayed 291 ms. Five lap summaries and HR/power zone durations reconciled at displayed precision. Three lap W/kg differences of 0.01 remain unresolved. Separately, the exact lap boundary deltas of +1.666 s and −1.678 s failed the proposed one-second screen. All FIT activity/session/lap summary timestamps repeated the activity start. Explicit start plus elapsed agreed with the terminal timer event within 0.493 s. These observations establish neither precise lap membership nor broader class/Apple energy equivalence. [Display reconciliation](../../audits/garmin/GARMIN_DISPLAY_RECONCILIATION_2026-11-30.md)

**G01 agreement planning review.** The owner confirmed receipt of the agreement and stated:

> close agreement review. it is sufficent

G01 agreement review is closed for planning by owner acceptance. The supplied evidence contains no independent review of the exact agreement or its contractual language. No specific retention period, polling frequency or outbound processing permission was established. D05, D15 and D20 remain deferred. Neither acceptance changes the 7/12/3 Phase 3A decision distribution or authorizes implementation.

## Phase 3B-1 owner approval

**November 30, 2026.** The owner stated:

> I approve the following Phase 3B-1 technical design directions, retaining all applicable validation, security, licensing and activation gates:
>
> B01 — Firestore summaries and immutable private detailed storage
>
> B02 — Dedicated private GCS bucket as the preferred backend, subject to security and lifecycle gates
>
> B03 — Shared workout parent, private integration collections and resolvedHealthDays overlay
>
> B04 — Versioned sparse normalized stream and content-based revisions
>
> B05 — Independent device/category checkpoints with bounded replay
>
> B06 — Independent MEA controls with parent-dependent route and HR synchronization
>
> B07 — Provisional timer duration, explicit elapsed end time and device-recorded distance
>
> B08 — Unique provider claims and reversible owner-reviewed duplicate reconciliation
>
> B09 — Effective-dated source ownership and revisioned daily health projection
>
> B10 — Daily intensity visibility with weekly goal assessment; numerical target deferred
>
> B11 — Bounded manual Sync Now, pause and resumable receipts
>
> B12 — Owner-authorized server access and private infrastructure
>
> B13 — Small independently reversible implementation packages
>
> B14 — Scoped validation gates by activity class and metric
>
> Decisions requiring further discussion: None
>
> R01–R06 safeguards: Approved
>
> Additional comments: None
>
> D05, D15 and D20 remain deferred. Prepare the documentation reconciliation and proposed P06a fixture-only implementation prompt for separate authorization. Production implementation, infrastructure provisioning and deployment are not authorized.

Every direction in the matrix is owner-approved for design, with its validation, security, licensing and activation gates retained. This keeps the Phase 3A decisions intact and requires separate authorization for each implementation package and environment. [Safeguard acceptance requirements](GARMIN_VALIDATION_PLAN.md#safeguard-acceptance-requirements) · [P06a entry criteria](GARMIN_IMPLEMENTATION_PLAN.md#p06a-entry-criteria)

## Owner review matrix

| ID | Design choice and fallback considered | Rationale / downstream impact | Complexity, risk and outstanding evidence | Status and retained boundary |
| --- | --- | --- | --- | --- |
| B01 | Firestore summary plus immutable private detail; alternative bounded Firestore chunks or legacy point docs | Avoid thousands of point operations for one A1 view; preserve summary queries and one stream adapter. | Medium/high. Two-store publication and orphan handling; G12–G14/G17. | Owner-approved. Backend activation waits on scoped security and lifecycle evidence. |
| B02 | Dedicated private GCS bucket with separate WIF roles; alternative reviewed dedicated worker/storage or approved chunk fallback | Exact generations and create-only writes, independent health lifecycle. | High. IAM, location, retention and costs unverified G11/G14/G17. | Owner-approved. Provisioning and backend activation require separate authorization. |
| B03 | Shared legacy workout parent, private mappings/manifests/jobs, separate resolved-day overlay; alternative isolated workout query union | Preserve URLs and associations; avoid native daily merge collisions. | High. Wildcard rule, native writers, query compatibility G09/G13/G20. | Owner-approved. Shared exposure waits on native, rule and consumer compatibility gates. |
| B04 | Versioned sparse UTC stream with canonical units and content hashes; alternative backend-specific arrays | Enables correction detection, common route/HR projections and gated dynamics. | Medium. Exact laps, sparse and multisession behavior G03/G07/G08. | Owner-approved. Extend beyond core scope only after scoped evidence. |
| B05 | Dedicated per-device/category checkpoint + bounded idempotent replay; alternative filtered max or HK anchors | Prevent imported timestamps hiding independent Apple arrivals; preserves recovery lane. | High. Old builds, reinstall, late arrivals G09/G10. | Owner-approved. Installed-device acceptance remains open. |
| B06 | Independent category flags, parent-bound route/HR and paired UI for related metrics; alternative coarse global switch | Preserve independent Apple dental, weight and other approved sources. | High. Native background/repair bypass or mirror misclassification G09/G10/G19. | Owner-approved. Category effective dates and installed-device acceptance remain open. |
| B07 | Timer duration, start + elapsed end, recorded device distance plus owner overrides; alternatives moving/elapsed duration or GPS distance | Compatible provisional summary, retain each clock/distance for dedicated consumers. | Medium. Pauses, indoor distance, laps and irregular records G03/G07/G08. | Owner-approved. Workout-level timing remains provisional; exact laps and pauses stay gated. |
| B08 | Scoped unique claim, owner-reviewed cross-provider links, reversible suppression; alternative fuzzy auto-merge | Replays idempotent, existing IDs, explicit nulls and assignments survive. | High. Ambiguous mirrors, competing associations and deletion policy G10/G18/G20. | Owner-approved. Any thresholds or automated review actions require new evidence and permission. |
| B09 | Effective-dated per-metric source, typed state and revisioned daily overlay; alternative in-place daily merge | Prevent double counts, stale fields and false continuity. | High. Missing nights, unit discrepancy, dates G04–G06/G18/G19. | Owner-approved. Accept each source/metric separately after evidence. |
| B10 | Daily weighted-minute visibility plus weekly assessment; alternatives independent daily target or weekly-only display | Matches observed weekly goal period and preserves historical five-ring denominators. | Medium. Four-ring completeness, partial weeks, scoring and target G04/G19/G21. | Owner-approved. Target, scoring, dates and activation remain open. |
| B11 | Authorized, bounded manual Sync Now with pause and receipts; alternative manual worker queue, automation separately deferred | Recoverable work, controlled usage with no schedule dependency. | Medium. Call budgets, cold starts, dispatch and cooldown G11/G12/G15. | Owner-approved. Live usage limits and operation require separate approval. |
| B12 | Server-only owner-checked detail gateway and private IAM, verified-owner status reads; alternative fully server-mediated status too | No secrets, raw IDs or object paths in browsers, deny mixed Coach context. | High. Effective Console rules and IAM, legacy clients, logging G13/G14/G16/G17. | Owner-approved. Hosting, effective rules and IAM must pass before exposure. |
| B13 | Small protected-main packages by contract, native, staging, publication, consumers, pilot and cutover; alternative combined integration PR | Independent rollback and narrow acceptance; no shared publication before native/egress gates. | Medium. Cross-repo rollout order G09/G10/G16/G20/G22. | Owner-approved. Authorize each package and environment separately. |
| B14 | Per-class/per-metric validation plus global environment/release gates; alternative wait for all optional data | Enables synthetic core progress and keeps missing nights from blocking identity work. | Medium. Silent scope expansion or untested production assumption; review all scoped G01–G22 exits. | Owner-approved. Owner signs scoped evidence, pilot and release separately. |

## Remaining owner decisions

D05 durable original retention, D15 automatic polling and D20 outbound Garmin-derived Coach processing remain deferred. The owner must still authorize each package and evidence environment, and approve supported activity classes and per-metric source ownership, applicable hosted use and lifecycle, any account rebinding or erasure, manual budgets, installed MEA rollout and older-client admission, pilot scope and exit criteria, and any cutover/rollback by effective date. The numerical weekly intensity target, prospective scoring and ring activation also await a decision. There is no approved cutover date, automatic polling frequency or original FIT retention period. [Package boundaries](GARMIN_IMPLEMENTATION_PLAN.md#protected-main-work-packages) · [Gate register](GARMIN_VALIDATION_PLAN.md#validation-gate-register)

## GAR-ARCH-02 owner approval

**Approved December 10, 2026.** This record supersedes the earlier D01, D17, B05 and B06 direction to the extent stated below. The original decisions and approval evidence remain above as the historical record. The owner intends to let Apple Developer membership lapse in 2027. The owner approved the strategic direction and documentation delivery. Each operational step requires separate authorization.

| Record | Approved direction and outstanding decisions |
| --- | --- |
| D01 | Make official direct Garmin the sole active wearable ingestion source after P13 acceptance and P14 cutover. Keep Web manual activities and historical Apple readers and records. Continue MEA during a private Garmin transition. Require a separate decision if Garmin cannot meet the accepted scope before membership lapse. |
| D17 | Keep MEA operational during transition and retain both delivered disabled foundations. Defer broader native category controls. Approve cancellation of remaining permanent coexistence work only after G09/G10/G13/G20/G22 acceptance of the fence, final bounded sync, reconciliation and device/consumer evidence. Decide whole-app retirement separately from Training integration retirement. |
| B05 | Preserve delivered P07a checkpoint/receipt work and the safe recovery lane. Apply bounded checkpoint requirements while the relevant native writer is in use. Accept demonstrated final bounded coverage, drain and old-client denial as the approved exit for eliminating ongoing native checkpoint operations. |
| B06 | Preserve delivered P07b exact-UUID source admission and F04–F08 verification. Replace the proposed permanent category control rollout for the retirement route with private staging and effective server-enforced fencing of all retired native writers, including distinct health writers, while preserving authorized Web and unrelated app operations. Retain existing installed-device coexistence exit if concurrent shared publication is ever proposed. |
| D06/D14 and B03/B09 | Keep the effective-dated daily overlay, per-metric lineage, explicit missingness and gated source ownership. Close native active ownership at accepted boundaries. Owner decides manual, historical-only or explicitly retired scope for unsupported inputs. Keep legacy readers and minimum necessary downstream compatibility work. |
| D07/D08 and B10 | Retain the approved direction of five historical rings and four prospective rings. Approve effective date, timezone, weekly weighted intensity target, incomplete/split-week scoring, coverage and denominator before activation. Apple Exercise Time keeps its own history and units. |
| D02/D04/D10/D21 and B08/B14 | Keep historical data, links, methods and evidence. Approve class and metric scope, identity adjudication and narrow compatibility ports without revising existing algorithms or broadening research. |
| D05/D15/D20 and B11/B12/B13 | Keep durable FIT originals, automatic polling and Garmin-derived Coach use deferred. Keep bounded manual sync, scoped owner access and separately approved small packages. Approve any local/hosted pilot, SDK use, request budget, retention and activation independently. |

The owner adopted 30 days of local reliability observation and 14 days of post-cutover stability as design targets. All applicable R01–R06 safeguards and validation gates remain in force. Remaining owner decisions include installed/older build and fence evidence, effective rule changes, final-sync scope, disposition of outstanding receipts, acceptance thresholds and catch-up window for 30 days of reliability observation, affected native and downstream functionality, backup/restore readiness, exact source boundary, rollback authority and timing, and authorization for the actual cutover and irreversible retirement actions. [Acceptance criteria](GARMIN_VALIDATION_PLAN.md#december-10-gar-rel-01-and-reliability-release-criteria) · [Retirement sequence](GARMIN_SYNC_AND_MIGRATION.md#proposed-retirement-sequence)

## GAR-HOST-03 authorization cutoff and owner stop

**Approved December 10, 2026.** Retain Firestore and the isolated Vercel gateway and Cloud Run worker. The execution deadline closes provider dispatch, acquisition, processing and authorization of every transaction attempt and retry. A pre-authorized transaction can complete later only while the verified owner and expected account binding, execution and fence remain current in Firestore's serial order. Durable revocation defeats later serial effects. Private canonical effects and their replay receipts commit together. Recover ambiguous outcomes from the receipts before repeating work and retain prior publication or completion when reporting cancellation.

Explicit Pause is the authoritative owner stop. An observable browser disconnect initiates best-effort durable cancellation scoped to that dispatch. Use confirmed cancellation, prior publication, prior completion and unknown outcomes. This approval authorizes SDK-free qualification and protected-main delivery within the existing pilot. Private A1 activation, live provider calls, credential enrollment, hosted licensed SDK use and shared publication remain separately gated. [Storage contract](GARMIN_PHYSICAL_STORAGE.md#gar-host-03-authorization-cutoff) · [Cancellation protocol](GARMIN_MANUAL_WORKOUT_SYNC.md#hosted-browser-disconnect-and-pause)

## GAR-A1-01A private preparation decision — December 10, 2026

The owner confirmed that the accepted Garmin Personal API terms and applicable FIT license permit this private own-data pilot. The exact accepted agreement was not independently inspected. A1-D01 authorizes processing in the isolated Google/Vercel boundary. D02 permits private server-side SDK 21.222.0 with unchanged notices. D03 permits transient originals only. D04 limits normalized data to seven days subject to verified erasure. D05 sets 72 hours for rollback. D06 sets 24 hours for orphans. D07 permits a dedicated-bucket soft-delete change after impact verification, with no scheduled backup or replication of real pilot data. D08 permits preparation for reuse of the existing API key with pinned secret versions. D09 restricts this phase to existing pilot resources and cost envelope. Only preparation and independent review are authorized. The owner must decide how to resolve the missing acquisition/claim identities and disabled Secret Manager API before enrollment or activation. [Activation and erasure procedure](GARMIN_PRIVATE_HOSTED_ACTIVATION.md#gar-a1-01b-owner-procedure)

## GAR-A1-01A-R1 owner decisions — December 10, 2026

| Decision | Authorized scope and disposition |
| --- | --- |
| R1-D01 | Deliver the unchanged reviewed A1 implementation through protected main. PR #128 merged after the required GitHub and Vercel checks passed. |
| R1-D02 | Enable pilot Secret Manager, create acquisition and claim identities, create the three empty containers and grant the minimum named-resource access. Applied. |
| R1-D03 | Disable soft delete on the dedicated pilot bucket. Applied after recording the inventory. All 25 generations were preserved. |
| R1-D04 | Inspect production authorization metadata for pilot access. Independent review passed for all ten listed pilot service accounts. Production application data remained outside scope. |
| R1-D05 | Publish the reviewed private Linux image by platform digest and deploy the closed pilot worker and compatible protected gateway. Applied with both admissions off. |
| R1-D06 | The product owner operates cleanup. Target day five and verify before day seven from the earliest in-scope real pilot copy. Erasure needs separate approval of the actual itemized inventory. |

The private processing and SDK terms confirmation from A1-D01/D02 remains effective. Real enrollment, activation, any live request, Resume and erasure require later authority. G11, G12, G17, G20 and G22 remain open. [R1 evidence](GARMIN_VALIDATION_PLAN.md#gar-a1-01a-r1-operational-evidence) · [Owner checkpoint](GARMIN_PRIVATE_HOSTED_ACTIVATION.md#gar-a1-01b-private-owner-checkpoint)

## GAR-R1-02B disabled runtime

Local generated work only. The proposed ceilings, proof issuers, prospective cutoff and retention have no new operational approval. The decision to enable remains with John. See the [disabled implementation contract](GAR-R1-02.md).
