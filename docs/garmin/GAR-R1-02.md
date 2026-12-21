# Routine Garmin Sync · disabled runtime and local verification

**Disabled.** GAR-R1-02B supersedes the fixture-only composition. Only generated inputs are approved for local execution. It does not enroll anyone, register a production service, enable a pilot, establish a migration date or grant any spend. The developer handoff records the exact candidate and executed checks. No existing production receipt qualifies this version.

## Entry and authority

The Node handlers at `/api/garmin/workouts/manual` use `registeredRoutine`, explicitly absent. A fixture supplies a registry in process. No credentials, environment value, browser flag or legacy one-shot setting supplies one. The five independent server flags are `GARMIN_R1_WEB`, `GARMIN_R1_DISPATCH`, `GARMIN_R1_PUBLISH`, `GARMIN_R1_WORKER` and `GARMIN_R1_READ`. New admission also requires `GARMIN_GUARDED_WORKOUT_WRITES`. Default all to false. Admission can close independently of status, pause and qualified reads. Absent registration returns private no-store 404. Owner entry verifies an exact release-bound HTTPS origin, method, path, same-origin fetch metadata when supplied, a Firebase bearer with verified owner email and pinned UID, a current registry, policy and clock. Do not log bodies, tokens or evidence.

All requests below use authenticated same-origin JSON POST. The request limit is 512 bytes except the original 144-byte manual selector. Five seconds cover entry. The client never supplies a provider ID, start, signature, budget, account or deployment.

| Suffix | Exact fields | Outcome |
| --- | --- | --- |
| /discover | intent (UUIDv4) | Persist or join an owner search. Return empty, choice references and Eastern times, pending, review or already imported status. |
| /select | choiceRef | Consume one option from a verified receipt. Return selectionRef. |
| root | selectionRef | Verify the existing 13-element server selection. Reserve and await a separate signed invocation. |
| /status | operationRef or null in the operationRef field | Resolve durable state. A qualified completion includes workoutId and revision. No acquisition retry. |
| /pause | fence | Revoke sends and journal the pause. Preserve active slot evidence until recovery. A stale fence fails. |
| /history | from, through, version, offset | Epoch milliseconds, half-open. First version null, offset zero. Continue with the same version, 20 rows per page. |
| /detail | workoutId | Exact canonical ID. Verify exact generation. Return measured channels where supported. |
| /freshness | empty object | Authenticated revision and expiry only. |

A pending response uses 202 and a held review uses 409. A completed response requires a verified, current, settled read. Status after uncertain publication can reconcile a timely committed journal by exact read. An unsuccessful status read cannot authorize a new request. Do not resubmit an interrupted operation. Repeated intents, current operations and the same day's completed admission coalesce. Missing or expired authority fails closed.

## R1 ceilings and execution

Yesterday and today in America/New_York intersect the prospective cutoff, the last 48 elapsed hours and frozen server now. Check exact UTC instants and matching local dates and times. Require stable ordered membership through an empty terminal page. Choices expire within 60 seconds. One unambiguous run may continue in the same click. Multiple runs require an explicit choice. Unsupported known classes are skipped. Unknown classes, conflicts and incomplete evidence are held.

* Discovery reserves at most two searches per Eastern day and fourteen per epoch. Each allows a separate 8 KiB token request and up to four 512 KiB pages of 20, including the terminal empty page. At most 60 nonempty entries and 70 requests per epoch.
* Admission reserves one import per Eastern day and seven per epoch of at most seven elapsed days. Four physical attempts and 8 MiB total per import give 28 requests and 56 MiB per epoch. Token, detail, associated list and FIT are each single-use. Debit before sends and meter response chunks including errors. Stop on 429 or uncertainty. No retry or refund. These are test ceilings only.
* The common cutoff is no later than selection expiration, issuance plus 30 seconds, next Eastern midnight and the signed grant, policy and deployment expirations. Five-second entry checks do not replace or reset this deadline. A process restart never renews a command.
* `routineStartup.mts` builds one reusable listener for POST `/r1/run` with canonical JSON up to 24 KiB. `r1-deployment-1` pins project, region, revision, principal, audience, identity, source, OCI, configuration, policy, distinct Ed25519 role keys, stores and validity. Each `r1-run-1` binds selection, receipt, owner, lineage, server request and dispatch, fence, claim, nonce, limits, class, coverage and original cutoff. Every command gets a fresh acquisition port. The release and caller are checked again during work. The dedicated HTTP server uses explicit ports only. The checked-in entry exits disabled without a binding. The pilot remains separate.
* Require independent affirmative outdoor evidence plus original, nonmanual, unstructured running, one session, no associated workouts, matching detail and continuous moving positions. Before import, certify no overlap in [start, min(frozenThrough, start + 6 hours)). Verify a fresh exact elapsed interval before staging. Coverage requires complete legacy and direct partitions, reconciled and committed watermarks, a stable fence and at most 32 pages of 100. Adjacent endpoints are disjoint. The fixture supplies the authoritative partition and positive attestation. Their live issuers remain undecided.

## Storage and visibility

The owner root `garminPrivateRoutineOwners/{ownerHash}` has separate guard, active slot, control, search, selection, counter, command, immutable charge and recovery records. Control carries revision, current references, fence state and integrity digests. History uses at most 32 interval pages of 100 and fetches 20 selected heads at a time, plus bounded current epoch evidence. At saturation, hold for review. Never discard a claim or infer a zero debit on missing evidence.

Use the named Firestore beginTransaction, batchGet and commit protocol. A commit includes the original transaction and individual expected updateTime or create-only checks. Missing and unchanged documents participate. A read or pre-send cancellation rolls back. Never retry a dispatch or an ambiguous commit. The adapter caps a batch at 64, total reads at 640, writes at 48, a row at 192 KiB and commit bytes at 8 MiB. Exact row paths are internal. No list or general mutation route is available.

Persist the operational guard before the reservation. Persist the durable invocation marker before the first import send. The assigned UUID never changes. `garminDirectClaims/{directClaim}` carries the meter, binding evidence and exact object proofs. The named private transaction writes `garminPrivate/{uid}` activity aliases and mappings, reverse workout claims, head, publication job and journal, visibility and owner terminal publication. No default healthWorkouts parent is created. Claims, quotas, generations and receipts survive errors and withdrawal.

Use the approved prefix, create-only generation zero, compact V1 at `private-import/{binding}` up to 512 bytes and separately versioned normalized parts and manifest. Keep the staging codec limits of 64 KiB manifest, 80 parts, 128 KiB decoded and 160 KiB encoded per part and 10 MiB normalized aggregate. Every read pins both generation and ifGenerationMatch. Verify unmasked metadata, media, name, bucket, size, encoding, MD5, SHA-256 and nanosecond server finalization. No latest read or second upload. An independent witness checks the original V1 terminal proof and signs the actual journal revision and publication. Only a timely, matching, settled head can contribute. A late commit stays quarantined. A lost acknowledgement can resolve by exact readback.

Withdrawal requires owner, reverse claim, UUID, revision and generation. Increment the snapshot version and hide membership without deleting history or associations. Pause blocks admission. Recovery needs independently signed stopped and exclusion or sealed evidence, a separate single-use apply approval, exact row revisions and preserved spend. Recovery leaves the owner blocked. A stopped abandoned send or late publish requires separate signed isolation and apply proofs over the exact observed attempt, fence, stopped-writer evidence and orphan inventory. A new release plus a separate signed rearm must bind the prior policy, version and fence to a non-overlapping, unused epoch. Retain lineage, cutover, storage, claim keys, charge history and the overlapping Eastern day. A lost guard acknowledgement requires a separate isolation grant, exact guard and slot revisions and transactional absence of command, activity charge and publication. No automatic rearm, expiry-based release or live cleanup is provided.

## Compatibility and capabilities

`NEXT_PUBLIC_GARMIN_R1_FIXTURE=true` on the demo-training project selects the fixture UI. It confers no authority. The Settings card checks status on entry, announces outcomes and offers explicit Sync Now, choice, Pause, Check status and a verified run link. No periodic discovery. The shared loader replaces full membership, rejects collisions and stale responses, clears incomplete results, and blocks derived writes when incomplete. Overrides and shoe assignments stay keyed by stable workout ID. Runs, Dashboard, plan and shoe callers use the existing shared projection. Workouts continues to exclude runs. Existing Apple, manual, historical rings and load formulas stay in place.

| Data | Direct fixture capability |
| --- | --- |
| Distance and pace | Recorded meters divided by 1609.344 and timer seconds per mile. |
| Interval | Start plus elapsed seconds. Publication time supplies import freshness. |
| HR, cadence, gain | Recorded session values only. A measured stream can supply the existing HR target calculation. Missing channels stay unavailable. |
| Route, laps and splits | Verified positions supply map geometry. Full altitude and distance continuity gate route calculations. Show measured laps separately. Never read native children for a direct UUID. |
| Energy and load | No active-energy equivalent. Existing load formulas and eligibility remain unchanged. No direct native cache backfill. |

### Visibility and consumer parity

The private control listener emits no workout payload. Each visible tab authenticates independently and receives short leases with a 20 second maximum validity, a 10 second server recheck and a four minute stream renewal. Heartbeats recheck authorization, the visibility revision and the bounded overlap index, without provider traffic. The legacy predicate must throw on lost proof and return false only on confirmed overlap. Confirmed overlaps use the exact withdrawal path. Loss of proof clears the shared history, blocks writeback and invalidates outstanding range and ID work. A disconnected client must establish a new lease. A hidden page drops its lease and verifies on return. Browser scheduling, proxy buffering and live listener timing need separate qualification.

| Surface | R1 behavior and local evidence |
| --- | --- |
| Dashboard, Runs, detail | Generated weekly sum and exact detail reads. Shared list includes one settled ID. Existing component suites cover the guard-off lifecycle. |
| Plan progress and shoes | Existing matching and ID assignments tested with effective override and exclusion. R1 uses complete shared history, including older assignments. |
| Annual and personal insights, PRs | Qualified annual rows and effective mileage. Existing thresholds remain in effect. Recompute displayed PRs from current effective rows. Persist guarded badges on native parents only. |
| Hub and Training 265 | Server-only scoped mileage input plus existing overrides. Generated week totals and plan completion change after withdrawal. Planned meters stay plan-derived. Existing response fields only. No access to raw objects or telemetry. |
| Routes, exports, races | Summary mileage follows the effective list where used. Native route clusters and exported native splits require native route evidence. No inferred race, shoe or plan link. |
| Workouts, Coach, watch and health | Non-run view remains non-run. No new provider authority, health import or native changes. |

`NEXT_PUBLIC_GARMIN_GUARDED_MANUAL` is a routing hint. Both guarded handlers are absent by default. Guarded review and CRUD use `/api/manual-activities/guarded`. Default-store interval changes require a separate private owner barrier, an atomic receipt with the mutation and exact readback. A lost outcome retains the barrier. No cross-database transaction. `/api/workouts/derived` accepts workoutId, requestId, action, data and expected. A null expected returns a basis hash. A current hash authorizes only the supported recalculated fields or validated weather. The transaction adapter rechecks parent, settings, route, HR and split revisions, updates existing parents only and stores an operation receipt. The server runs the existing route cluster, overlay, GAP, zone, path, mile split and PR functions. Verify updated rows or split documents and the receipt. The Settings cursor stops at 32 pages of 100 and reports overflow. Guarded failure must never fall back to client writes.

## Source custody and retention

Construct a clean context only from `tools/garmin-private-worker/routine-context-files.txt`. Select `Dockerfile.routine` and its Node 24.24.0 linux/amd64 digest. Verify worker-thread imports, standalone lock, FIT SDK 21.222.0 Release and license digest separately before approving any licensed layer. No SDK is in the source archive. The local generated transport substitutes exact object responses and the normalized FIT result. The signed target, account HMAC, caller, command and storage checks remain in use.

Proposed only, subject to owner and licensing review. Discard originals in memory. Retain durable identity, evidence, charge and withdrawal records. Keep referenced generations for the approved display lifetime. Isolate unreferenced or ambiguous generations, inventory by exact name and generation within 24 hours and hold pending independent reconciliation. Never remove a referenced object. Require separate approval, generation preconditions and auditable readback for any later cleanup. Pilot time limits do not authorize routine retention.

## Rollback and outstanding authority

Close dispatch and publication, pause, drain and reconcile outstanding work, then withdraw affected exact heads and invalidate all readers. Preserve evidence. Keep the guarded writers until the owner verifies old-client safety. No automatic switch to the one-shot pilot. Pilot retention does not establish R1 retention. No SDK or original archive is included. The source-only allowlist must be reverified before any separate licensed build. Never use the repository as Docker context.

Before activation require a qualified Linux/amd64 builder, license and custody confirmation, isolated deployment and pricing approval, owner-approved outdoor evidence, signed renewal policy, verified effective IAM and Console export, backup and restoration proof, native interval inventory, drain and health-tail coverage. A blanket client fence can block other MEA workout classes, descendants and delayed health coverage. John alone applies any future Console changes after review. No migration, cutoff, deletion or live operation is authorized here.

## D19 local owner candidate

**Production disabled. D7 HOLD.** This section describes the separate owner candidate. Earlier supervised behavior, dates, keys, image, tests and approval limits are historical. No December 19 exception, old $10 ceiling or $8 stop supplies authority. Leave Garmin workout sharing to Apple Health off. That preference does not prevent duplicates.

The existing Settings action uses authenticated same-origin POST handlers. A single eligible run can advance from the click. Multiple options require the owner to select one. A timeout, reconnect, status check or remount cannot resubmit. When totals are withheld, Settings retains review, Check status and Pause. An owner can check for a completed result without a new admission grant. Activity search stays manual and prospective. No scheduling, backfill, automatic linking, recovery automation or other workout classes are included.

The host selects withOwnerSync before dispatching requests. It requires the independent release hash, verified deployment and identity, pinned owner, HTTPS origin, policy, clock, account lineage, coverage and writer authority, separate grant issuers, scoped provider, invocation, object reader, witness and revocation checks. Nested or failed selections close the route. There is no live resolver for this binding. Only the generated issuer and demo database pair are accepted. A browser hint cannot activate either service. The worker host can install one binding before ownerMain.mts boots. Without it the process exits 78. Dockerfile.owner and owner-context-files.txt are separate from Dockerfile.routine and its supervised closure. No operator process or per-import configuration belongs to the service flow.

Keep the R1 ceilings above. Only original, nonmanual, unstructured outdoor runs with independent affirmative evidence are eligible. Intersect Eastern today and yesterday with cutover, the preceding 48 hours and frozen server now. Cap search at two per Eastern day and fourteen per epoch. Cap import at one per Eastern day, seven per epoch of at most seven days, four single-use sends and 8 MiB per import. Honor the earliest cutoff. Debit before sending. Stop on throttling or uncertainty without retry or refund. These are test limits only.

### Membership and recovery

D18's demo-only synthetic parent adapter remains unchanged. The separate demo-restricted owner adapter consumes a proposed mea-workout/v1 JSON payload inside Swift's opaque Data. It carries the exact workoutId, healthkit source, sourceName, activityType, displayType, isRunLike, startMs, endMs, durationSeconds and paired distanceMiles and distanceMeters when measured. Only mapped classifications are accepted. MEA must confirm the wire format and precision before use. Use the original uppercase HealthKit UUID, server sync time and separate owner generation. Manual IDs retain manual_ and manual provenance. Never infer a missing class, source, distance or generation. Do not rewrite existing parents or children during initialization.

Only an explicit authorized initializer can create users/{uid}/ownerWorkoutControl/current and ownerWorkoutInventory pages after a complete count and bounded transaction scan. Reconcile parents, overrides, page digests and ownerWorkoutReceipts on subsequent reads. At most 32 pages of 100 intervals and 3,200 decisions are supported. Hold malformed, incomplete, overlapping or overflowing history. Preserve both originals. A held native receipt remains reviewable independently of an unrelated strength admission. Guard old and proposed intervals for manual mutations and overrides. Derived writes require the existing parent and a current generation and revision.

The named private store and the default store commit independently. After private admission, reserve the shared conservative interval before signing the worker command. Bind the ticket, epoch, UUID, private reservation revision and shared generation through signed coverage. Recheck the reservation and exact elapsed interval before staging. Only explicit settlement or status can promote the same row after verifying private evidence. A reservation contributes no mileage. A missing or mismatched promotion blocks totals. Stalled work stays held. Never reacquire to resolve uncertainty.

Routine reads check operation-local membership. Pulses cannot withdraw, merge or delete a workout. Separate reconciliation requires its own authority. A pulse checks the complete inventory on both sides of an enforced owner lease, verifies writer participation through expiry and rejects stale callbacks or a shared deadline of 5,000 ms or more. Keep the 10-second cadence, 20-second maximum and 240-second replacement. Denied writers wait for safe expiry and need an explicit new action. A stopped stream needs a fresh authenticated session. The legacy supervised comparisons remain separate.

### Evidence and open decisions

The local emulator uses separate default and r1-fixture databases in a disposable demo project. Its gRPC transport preserves server revisions and inverse update-time preconditions while advancing a generated clock across days. The external provider, licensed decoder boundary, object storage, identity, keys, invocation and participation guarantee are simulated. The combined gate stopped at a nested registration in the concurrent-tab test after two earlier transport failures. The corrected tab scopes still require a fresh two-run qualification. Independent writer and private projection passes do not qualify production.

Require approval of retention, data custody, outdoor evidence, cutover, epoch and budget policy, plus a signed deployment and tested hosted worker. Verify effective Console and privileged permissions, installed MEA version, queue drain and all writers including delayed health paths. Rehearse backup, restoration, withdrawal and rollback. Only John may change rules manually in Console. No live migration, rule or index change, licensed download, deployment or provider access is authorized.
