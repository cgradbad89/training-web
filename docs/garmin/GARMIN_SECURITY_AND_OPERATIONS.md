# Garmin security and operations

**PHASE 3B-1 TECHNICAL DESIGN APPROVED BY OWNER — APPLICABLE VALIDATION AND ACTIVATION GATES RETAINED — IMPLEMENTATION REQUIRES SEPARATE AUTHORIZATION**

The browser asks for a synchronization or a view of a published workout. The server alone chooses the account, provider IDs, allowed window, storage backend and object generation. Exact collection paths and field names are defined in the [data contracts](GARMIN_DATA_CONTRACTS.md#physical-stores).

## Principals and request contracts

| Caller and operation | Proposed boundary and failure behavior |
| --- | --- |
| Owner · POST manual sync | Verify Firebase ID token via Admin and apply trainingAuthorization.isAuthorizedTrainingUser to normalized email and email_verified; require bound owner uid. Enforce expected origin for browser requests and bearer authorization. Accept only an allowlisted category and bounded idempotency key. Reject caller-supplied uid, credentials, URL or open-ended backfill. Return 202 with opaque receipt, or current receipt on duplicate. Persist work before response. |
| Owner · GET status / review / detail | Owner-only get of sanitized status, server-rendered or JSON review DTO and bounded detail API by canonical workout ID. Verify current publication and uid on **each** part. No bucket names, provider IDs, private object paths, download tokens or redirects. No direct signed URLs. Private, no-store response and no public CDN cache. Re-authenticate before retry. |
| Native client | Authenticate same verified owner for policy subset. Preserve existing native authorization and category write contracts. Prevent every client role from changing provider-owned fields, generations or private sync state. Old client admission is a G09/G13 gate. |
| Scheduler (future D15) | Separate server endpoint, narrowly scoped authenticated scheduler identity/audience or rotated dedicated secret, disabled by default, fixed owner/category server-side. No browser authorization token accepted for scheduler, no scheduler credential accepted for browser actions. Same budget/lease enforcement. |
| Worker / reader / cleanup | Prefer short-lived workload identity federation restricted to approved project, deployment environment and audience. Distinct principals for ingest (secret use, create objects and publish), read gateway (get approved objects), and cleanup (conditional deletion of eligible generations). Scope store permissions by service boundary and bucket/prefix. Admin SDK bypasses rules; validate uid and paths before every server operation. If IAM cannot isolate a necessary role, use a dedicated datastore/service boundary or hold release. |
| Coach | Apply the [trusted server egress contract](#coach-egress-isolation) before shared publication. |

The disabled GAR-HEALTH-01 owner reader calls the canonical Firebase Admin bearer verifier and checks the verified Training Web owner before looking up the UID-scoped data adapter. Adapter injection supplies read data only. The response explicitly constructs allowlisted day, cell and sync fields, including Apple-sourced cells. Hosted Firebase rules and Admin IAM remain separate release gates. [Daily-health contracts](GARMIN_DATA_CONTRACTS.md#gar-health-01-disabled-daily-health-contracts) The R4 reader validates every known metric through the shared qualifier and allowlists parent interval membership. Synthetic withdrawal evidence comes from a separate injected, account-bound receipt reader. The production implementation has no issuer.

Prediction capture demonstrates scoped server auth, a Node route and a GCS/WIF integration pattern. Its existing grants, audit retention/locks, data classes and crons are specific to capture. The owner approved a **dedicated private Google Cloud Storage bucket** as the preferred design for normalized activity detail. Provisioning and use require separate authorization, dedicated IAM, verified location, approved lifecycle and cost review. Disallow anonymous access, public ACLs, user-supplied paths and client enumeration. Immutable part creation uses ifGenerationMatch=0 and exact generation on read/delete. Treat a precondition conflict as a reread-and-verify case. See the [existing capture design](../../docs/automated-prediction-validation.md) and [GCS generation preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions).

## Coach egress isolation

R05 requires the trusted server to check provenance immediately before every outbound AI transport call. Preserve independently validated Garmin-free Coach functionality by constructing allowlisted context from verified Garmin-free server sources. Block raw Garmin measurements, Garmin-derived context, mixed-source aggregates and unknown-lineage data, including cached or enriched values and payloads from legacy clients. Reject arbitrary client-supplied training context. Omit unverified automatic training context while continuing independently proven Garmin-free behavior. Client filtering can supplement this boundary. The server owns enforcement.

P09b implements the outbound boundary in the Coach transport. It rechecks the verified owner and reads only that UID's approved planning fields before calling the AI SDK. The allowlist covers the active running plan's scheduled weekly mileage and the upcoming active race's date, distance and owner pace target. Reads have field masks, document limits and a 1.5-second shared wait budget. Provider-tagged and revisioned sources are withheld. Failures omit the affected context and leave ordinary questions available.

The server discards legacy posted context regardless of provenance labels, feature gates or client model hints. There are no automatic reads of workouts, health rows, measured race results, aggregates, cached predictions or enriched data. The client sends question text only and lets the owner review and submit a question prefilled by an Insights link.

Synthetic R05/T09 tests inspect the exact mocked outbound request. Hosted G16 verification remains required before shared workout or daily publication. D20 remains deferred. [Outbound payload tests](../../src/app/api/coach/__tests__/coachEgress.test.ts)

## Credentials, jobs and status

Load the API key by approved server secret reference only when a worker may run. Constrain egress to the documented TLS Personal API host and fixed endpoints. Disable redirects for credentialed requests. Send ApiKey on token exchange, then Bearer only on resource requests. Read the bounded UTF-8 **plain-text** token response, reject malformed/empty text, store token in process memory only. Decode exp only to schedule renewal with clock skew. Resource service enforces validity. Audit observed 86,400 s on one token; configured key expiry is unknown. Use a bounded token-renewal lease and single-flight per worker. Prefer one worker per active owner/category batch, share in-memory token within its process. Independent cold workers may need another exchange; count those calls. No refresh token. On rotation evict old tokens and apply the [R01 binding and claim continuity contract](GARMIN_SYNC_AND_MIGRATION.md#identity-and-reconciliation) before any worker resumes claims. Revoke affected credentials on compromise through owner-authorized procedure.

Proposed run constraints to test with mocks: one concurrent activity decode per owner, one active discovery per category and one controlled auth retry. Freeze a positive maximum attempts/calls/pages/bytes/deadline per run before live release, debit attempted calls including failed exchanges, persist remaining budgets under the fence. No approved numerical live budget. Select min(delay until approved retry, remaining execution deadline) only for scheduling work; if Retry-After exceeds budget/deadline, **defer until the requested time**, never shorten provider cooldown. Parse delta seconds or HTTP-date, reject malformed values, apply bounded exponential backoff with jitter. Persist nextAttemptAt. Do not keep a function asleep for a long retry.

| Result / failure point | Job, checkpoint and visible status |
| --- | --- |
| 200 / empty page / 204 | Validate body and scope. Terminal pagination records window completion. Legitimate no-content daily response becomes pending/missing based on expected availability. |
| 401 / 403 | One coordinated re-exchange and replay for eligible 401; repeated 401 or 403 → blocked, owner credential/permission action. No credential details or provider body in status. |
| 429 / transient network / 5xx | Apply shared cooldown and retry budget. Exhausted work remains resumable with reason and correlation token. No discovery gap. |
| Worker crash / lease expires | Acquire a higher fence via transaction. Resume from receipts, verify staged bytes. A stale worker may leave unreachable bytes but cannot change pointers, checkpoint or successful status. |
| Atomic commit acknowledged ambiguously | Read job + mapping + expected revision, return existing outcome if committed, otherwise recheck fence and retry. Do not publish a new revision for the same receipt. |
| Read integrity failure / missing part | Stop serving that generation; sanitized incident. Check prior verified revision, owner-authorized rollback through fenced transaction. Never splice generations. |
| Category succeeds partially | Show last attempt, last fully successful sync and latest verified source date/time separately for activities and daily health. Track backlog, stale days, conflict count and retrying/held states without IDs. |
| Reconciliation and cleanup | Compare manifest references against durable jobs; enumerate candidates privately, check no active/rollback/job reference, approved grace/retention and exact generation immediately before removal. Retry idempotently. |

A category status cell carries state (idle, queued, running, retrying, held, failed, success or paused), lastAttemptAt, lastSuccessAt, freshThrough, backlogCount and heldCount as available. freshThrough is the coverage boundary for a fully reconciled category; a single fresh activity cannot advance it over an unresolved window. A current but incomplete daily observation can display its own as-of date. Record unknown key expiration explicitly unless the owner supplies trusted expiry metadata. Token exp does not establish the key's expiration date.

**Settings sketch** (illustrative, all dates/statuses supplied by the server):

```text
Settings / Integrations / Garmin
Connection                 Connected · credential expiry unknown
Imports                    Active             [Pause imports]
Last attempted sync        <local time>
Last successful sync       <local time>        [Sync Now]
Activities                 <fresh through> · <published / held counts>
Daily health               <source day> · <pending or failed categories>
Source ownership           <metric, provider, effective date>
Duplicates                 <open count>       [Review]
Awaiting validation        Sleep · HRV
Most recent issue          <actionable class> · <support reference>
```

Pause blocks admission and fences undispatched writes while preserving history and job receipts. Resume is bounded. A separate owner-confirmed disconnect would unbind credential access, invalidate transient tokens/fence work and mark the status disconnected. It must explain historical display, separate deletion choices and applicable retention. Recommend shipping pause first; defer disconnect with erasure semantics until lifecycle is approved. Never display a key/token, raw provider ID or private storage path even in errors or browser network payloads.

### P08a fixture operations

The disabled foundation provides a Node HTTPS adapter with certificate validation, an endpoint allowlist, fixed authentication headers and no redirect handling. Credential loading, owner/account binding, clock, fenced budget admission and durable cooldown are injected. A bound worker shares one client so concurrent callers coalesce token exchange. Tokens stay in that process's memory. JWT expiry is a renewal hint with a 60-second skew. The authoritative binding provides independent continuity evidence for the current credential and claim-key versions. An old execution holds across a version change, and a new fenced execution resumes only on verified continuity with the same internal account and namespace. Claim-key secrets belong to P09a.

Each attempt is charged before dispatch, including token exchanges and failed calls. The admission adapter checks owner, account, policy, lease, fence, account cooldown, cancellation/deadline and execution limits at the applicable boundaries. Successful response bodies are charged by bytes consumed, including reads without a declared length. Over-limit and unsuccessful bodies are closed and discarded. One eligible resource 401 can re-exchange and replay; a repeated 401, exchange 401 or any 403 blocks the credential version. Response, transport and adapter failures expose coarse codes without raw bodies, identifiers or credentials.

| Synthetic limit | Value |
| --- | --- |
| Request attempts / retry debits | 24 / 3 per execution, including authentication and eligible 401 replay |
| Logical pages / rows per page | 8 per execution / 20 per page; a terminal empty page uses one logical page |
| Token / JSON / original response | 8 KiB / 512 KiB / 8 MiB, also bounded by the execution response cap |
| Body bytes per execution | 16 MiB cumulative |
| Execution / date span | 30 seconds / 31 inclusive activity-local dates including overlap |
| Concurrency | One discovery per owner/category and one renewal per bound client. Cross-process discovery depends on fenced admission. |

Transient transport errors and HTTP 408, 429, 500, 502, 503 and 504 schedule a deferred retry. The exponential ceiling starts at 500 ms and saturates at 8 seconds, with jitter from one-half to the full ceiling. The private retry adapter preserves the later of existing cooldown, backoff and a valid numeric or HTTP-date Retry-After. A provider floor beyond the deadline remains in force for later executions and new epochs. Deferred work returns immediately. The limits above apply only to synthetic verification. G15 remains open for owner-approved live usage and R06 remains applicable to the chosen processing and data lifecycle. [Gate register](GARMIN_VALIDATION_PLAN.md#validation-gate-register)

## Firestore access and index proposal

**Rule fragments for owner review before any deployment.** The Console is authoritative. Repository firestore.rules includes owner-UID matches for existing native paths and a recursive authenticated-read wildcard. Firestore grants access if *any* matching allow succeeds. A nested deny or private-looking collection name cannot defeat the wildcard. Firestore reads return complete documents; a secret field cannot be hidden by a field-level read rule. G13 requires owner-provided effective rules and index inventory, review of every overlapping allow and emulator negative cases before any use. Only the owner may subsequently change rules/indexes manually in Firebase Console. [Firestore rule matching](https://firebase.google.com/docs/firestore/security/rules-structure)

Candidate fragments below assume broader allows have been removed or narrowed **in the owner's reviewed replacement design**. Exact helper implementation must bind the authorized verified account and UID equivalent to server policy. This excerpt shows the get/list split. It cannot be installed on its own.

```text
match /users/{uid}/integrationStatus/garmin {
  allow get: if verifiedTrainingOwner(uid);
  allow list, write: if false;
}
match /users/{uid}/resolvedHealthDays/{date} {
  allow get, list: if verifiedTrainingOwner(uid);
  allow write: if false;
}
match /garminPrivate/{document=**} {
  allow read, write: if false;
}
```

Require client denies for provider mapping, raw observations, policy versions, jobs, leases, manifests, chunks and staged reads, including guessed paths and collection-group queries. For W distinguish legacy native writes and bounded Web cache-field updates from server-owned publication: deny client creation of a Garmin parent, mutation/removal of protected keys on existing or linked parents, forged promotion via update and client deletion of a protected parent. Check *old and new* values/affected keys. Under approved coexistence, a compatible native writer may merge its authorized fields. The proposed Garmin-only exit instead requires all retired native writes denied under the effective deployed rule and privileged writer boundaries. Preserve permitted Web manual entries and owner edits, plus unrelated app access. A client permitted to update all W could forge a pointer; verify gateway ownership independently against mapping and manifest. Test historic native/manual/edit/delete/repair/cache operations as well as malicious client state changes. If effective rules cannot enforce these conditions, keep Garmin private until the owner approves an alternative exposure model.

| Query, exact scope per owner | Candidate index / exemption |
| --- | --- |
| healthWorkouts orderBy(startDate desc), bounded range | Keep current single-field index, existing routes by index and HR chunks by chunkIndex; preserve existing routeClusterId and other consumer query support. No broad reindex. |
| resolvedHealthDays ordered/bounded by date | Single-field date only. Exempt metrics map, projection/policy metadata unused in searches. Legacy healthMetrics needs its existing date query, excludes singleton by missing date. |
| Private jobs within B: state equality, nextAttemptAt asc | Candidate collection-scope composite (state ASC, nextAttemptAt ASC). Where scoped to category too, either distinct queue reads or composite (category ASC, state ASC, nextAttemptAt ASC). Retry budget applies to query page size. |
| Reviews by decision and decidedAt, or pending only | Pending list by single-field decision plus document-name pagination; if ordering decisions by time, composite (decision ASC, decidedAt DESC), ensure query does not omit undecided rows. |
| Mappings, per-metric/day observation, policy version, status, checkpoint and generation by key; chunk ordinal keys in manifest | Direct reads need no new composite. Exempt payload, parts, coverage, density, raw-like maps, high-cardinality digests/IDs and large arrays from single-field indexing where unused. Use immutable known policy version or effectiveFrom single-field order where history resolution needs it. |
| Collection groups, cleanup and staging | Avoid cross-owner client scans. Private cleanup enumerates owner-scoped bounded manifests/jobs or uses a separately reviewed cleanup index. No blanket TTL on active generations. |

## Bounded processing and hosting

Start offline with the Phase 2B-1 envelope as a **candidate test ceiling**: 8 MiB downloaded ZIP, exactly one root regular unencrypted FIT member, stored/DEFLATE only, 16 MiB actual expanded bytes, at most 100× expansion. Reject path separators, traversal, symlinks/special files, multiple entries, nested archives, unsupported compression, header-directory disagreements and unexpected trailing payload. Validate central and local metadata; enforce limits on actual streams, counts, ratio and elapsed wall time independent of declarations. Never extract to caller paths. Reject invalid/missing CRC or unsupported FIT framing. Run allocation-heavy SDK decoding in an isolatable, killable worker/process with enforced memory/time limits. A post-decode record cap cannot contain earlier SDK allocations. Cap normalized output, event/lap counts and compressed part count too. Out-of-envelope means unsupported/held, never truncated success. Final numeric decode/transfer/time limits require G11/G12 on the target configuration. [Bounded experimental envelope](../../audits/garmin/GARMIN_FIT_AND_TERMS_VALIDATION_2026-11-30.md)

The local P08b fixture implementation preflights the strict single-entry ZIP layout, including an optional exact data descriptor, and verifies ZIP CRC-32, FIT framing and the FIT file CRC. It accepts FIT protocol 1.0 or 2.0 with file profile 21.184 or 21.222, 12- or 14-byte headers and the standard optional 14-byte header CRC. ZIP64, comments, split archives, unfamiliar extra fields, developer-field definitions and compressed timestamp headers are held. DEFLATE stops at the smallest permitted expanded bound during inflation, then checks exact input consumption and actual output length. Archive and FIT bytes stay in memory. The preflight worker admits one request per parent module instance, uses a five-second wall-clock deadline, supports cancellation and waits for exit before releasing capacity. V8 limits are 64 MiB old generation, 16 MiB young generation and 4 MiB stack. The 8 MiB input and 16 MiB bounded expansion constrain external byte allocations with bounded zlib output chunks and a bounded contiguous result buffer. V8 limits do not cap process RSS or external allocations, and synchronous native inflation may finish its bounded operation before termination takes effect. Framing counts cap 512 definitions, 64,000 data messages, 500,000 field values, 25,000 records, 2,048 events, eight sessions and 1,024 laps before SDK allocation. The same worker runs the approved SDK after preflight, preserves Record and Event source ordinals and accounts for normalized bytes before serializing the full envelope. GAR-SYNC-02 exercises a local six-hour session limit and a 10 MiB canonical byte ceiling through bounded staging and exact reads. The extra SDK input copy is at most 16 MiB. The worker excludes input strings and exceptions from failure classifications. The pinned SDK is a standalone dependency. GitHub and the Training Web app use the root dependency graph. [Local limits](../../src/lib/garmin/fitLimits.mjs) · [Capacity contract](GARMIN_DATA_CONTRACTS.md#gar-sync-02-local-workout-envelope)

Discovery identified a Node 24.x Vercel target. The checked-in capture route declares nodejs and maxDuration 300, and vercel.json has four capture cron entries. CI quality-gate uses Node 22. None establishes a Garmin function's resources. Node 26.7.0 Mac A1 interoperability included roughly 110 MiB process peak RSS; runtime acceptance must use pinned ESM SDK/ZIP dependencies, exact Node 24 bundle, cold/warm starts, worker isolation, peak memory, wall time and cancellation through upload, parse, normalization and object transfer. Confirm the SDK license scope for operational testing; avoid SDK benchmark comparisons. Record safe headroom at bounded concurrency and maximum supported inputs. Long files and actual Vercel plan/Fluid settings remain open. Public service limits depend on plan/runtime and document a 4.5 MB function request/response payload limit. Design bounded paged projections below actual gateway limits, measure encoded and decoded sizes, and keep bulk provider/GCS traffic server-to-server. Use separately compressed range-addressable parts for long files; a range inside a single gzip member does not provide random record access. If the safe envelope cannot be enforced, use Vercel only for authorized admission/status and propose a dedicated constrained worker for the same protocol. [Vercel Functions limits](https://vercel.com/docs/functions/limitations)

A 202 response needs a durable dispatch path. For the pilot propose a bounded manual worker invocation after job creation, with resumable status and explicit manual continuation on interruption. Do not rely on unawaited work surviving an HTTP response. A durable queue/private worker is an alternative needing its own reviewed identity and delivery model. Restarting a manual job is idempotent even if dispatch failed after the receipt was created.

The normalizer measures mapped rows and sections before full canonical serialization. The SDK's message objects, the worker's mapped records and JS allocation overhead can already be resident at that point. Staging receives a materialized candidate, validates its shape and receipt, then checks actual serialized bytes before compression. The reader bounds compressed and decoded bytes before parsing. Target qualification still needs end-to-end peak RSS and latency with maximum-shape input and multiple admitted executions. [Local measurements](GARMIN_VALIDATION_PLAN.md#gar-sync-02-disabled-backend-readiness)

### P08c private staging authorization and lifecycle

The disabled Node interfaces recheck P08a owner, account continuity, execution fence and deadline and require separate injected staging, exact-read and cleanup grants. Storage interfaces operate on server-derived private keys. Staging has create-only semantics and requires an atomic current job and fence check for the complete manifest. Staging diagnostics use fixed failure codes. Private manifests, object keys, provider identifiers, health detail and URLs stay inside the server boundary. There is no client route, storage listing on the read path or Coach use.

Cleanup requires a scoped, bounded inventory and independent approved retention policy. A candidate must be past the retention floor and have authoritative absence of all manifest, job, active and rollback references. Unknown evidence preserves the object. The planner is read-only. A future deletion adapter must coordinate with new references and in-flight uploads, recheck policy and reachability at deletion admission, and use the exact object generation as a precondition. Synthetic tests rehearse these checks atomically. Review object inventory, job retirement, protective references, restoration, backup and erasure under G17 before enabling cleanup. Approve dedicated identities and GCS policies and verify Console rules before any live adapter use. [Staging contract](GARMIN_DATA_CONTRACTS.md#p08c-private-staging-contract)

### P09a synthetic publication authority

The binding authority attests continuity independently of the credential and claim-key secrets. Publication state keeps the account's eligible key-version ledger and repeatable claim aliases private. The service reloads the current owner, policy, worker and fence within the transaction. The storage adapter must abort when a read dependency changes or the admission expires before commit. A verified stage read alone grants no publication authority. There is no production adapter, route, key configuration, or authority to write historical rows. [Publication contract](GARMIN_DATA_CONTRACTS.md#p09a-canonical-publication-contract)

## Polling comparison and lifecycle

With one discovery and one current-day request per poll, six additional wellness requests/day and one token exchange/day, the historical estimate is as follows. New activities, pagination, cold starts, corrections and retries increase calls. No quota, observed upload-latency distribution or hosted entitlement was established. Distinguish legacy Cron Jobs from any newer Schedules product: verify cadence, jitter, available runs, overlaps, plan and billing before any owner choice. [Audit estimates](../../audits/garmin/GARMIN_API_VALIDATION_2026-11-30.md#m-synchronization-and-reliability-findings) · [Vercel Cron Jobs usage](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)

| Candidate interval | Polls/day | Calls/day estimate | Runs/30 days |
| --- | ---: | ---: | ---: |
| 15 minutes | 96 | 199 | 2,880 |
| 30 minutes | 48 | 103 | 1,440 |
| 60 minutes | 24 | 55 | 720 |

Use structured allowlisted diagnostics: coarse stage, outcome class, counts, retry/fence outcome, duration band and random correlation ID. Exclude Garmin URLs with IDs, credential headers, JWT claims, bodies, health measurements, GPS, object keys, decoded files and SDK exceptions containing input. Include error logging, host/APM tracing, HTTP caching and crash dumps in redaction tests. Restrict access to diagnostic retention/backup locations. Record source freshness, not each observed person's measurements, in operational dashboards.

R06 carries forward G01 planning-review closure by owner acceptance. The exact agreement language was not independently reviewed in the supplied evidence. Before activation, obtain only the permission evidence applicable to the specific use (hosted processing, retention, polling, third-party processing or SDK use as applicable) and the scoped G17 lifecycle evidence for transient input, normalized streams, old generations, observations, jobs, backups, restoration and erasure. A material new reason is required to reopen general agreement review. While D05 is deferred design transient processing with cleanup on success, failure and timeout **only when authorized**. No durable original reference required; re-normalization then needs an authorized re-download if original bytes are still available. A future policy can separately enable original storage by explicit reference, retention mode and access/deletion policy. Prevent a restored backup or replayed job from republishing a tombstoned revision. Neither the GCS path nor chunk fallback inherits permission to retain originals.

## Extended local reliability admission

Before the 30-day P13 observation, review the existing harness in a separate authorized change and verify the protections below with synthetic denial, restart and fault scenarios. The initial GAR-REL-01 manual authorization is closed to further use. A local pilot requires distinct owner approval even if P08a already supplies analogous application contracts.

- Prove a stable private account binding independent of the token or API key. Confirm identity continuity using approved evidence before in-scope calls under a replacement credential. Fence prior work and hold if binding cannot be verified or scope changes. Use independently reviewed binding enrollment and explicitly approved account rebinding. Never trust token rotation or a successful generic response as identity proof.
- Require explicit durable run admission before authentication or provider dispatch. Bind each run to approved owner/account, exact endpoints, civil dates, mode, expiry, per-run/day/total request and byte ceilings, retry limits and retention. Reserve/debit attempts atomically before requests, including auth, pagination, FIT and retry. Use one active lease, a fencing token, persisted cooldown, current stop policy and crash-safe budget/receipt reconciliation. Fail closed on missing policy, lost fence, lock, expired approval or ambiguous remaining budget. Prove no scheduler, legacy command or retry bypasses admission. Exercise alert/kill and audit only sanitized outcomes.
- Record the new permitted manual run windows or separately permitted automation and cadence, independent Garmin Connect reference capture, cost and minimum sample requirements, expected metric/activity scope and authorization for alternate observation periods if needed. Calculate a conservative ceiling from approved run windows × the maximum account/auth, overlap/page and wellness attempts per run, plus the separately bounded FIT downloads, catch-up and retry reserve. Set per-run/day/total ceilings and a stop point for insufficient budget. The historical polling estimates above are planning estimates only. D15 remains deferred.
- Under R06/G17 agree where sanitized reports and any private receipts/reference IDs can live, who can access them, and when they expire. Default to bounded transient payloads and approved cleanup on success, failure and timeout. No durable originals while D05 is deferred. Review the right to process the approved SDK and provider data for this purpose. No production Firebase access, shared projections or automatic promotion in the local pilot.

For hosted P13 validation, reverify controls using the exact runtime and identities. A staging, acquisition or storage identity must not inherit admission, publication or Coach processing authority from another component. The required P14 native fence is independently tested at the effective deployed rule and privileged writer boundaries with allowed writes verified as well. [Retirement fence](GARMIN_SYNC_AND_MIGRATION.md#native-writer-fence-and-drain)

## GAR-HOST-03 stop and recovery

Use explicit Pause and wait for acknowledgement of durable revocation. Observable browser disconnect may initiate a bounded, authenticated cancellation for that dispatch. A missing response leaves its outcome unknown until the receipt is checked. Preserve and report an already committed private publication or completion. Resume with a fresh command and dispatch, the current verified binding and a new fence. Keep the prior publication journal and its exact generation available to reconciliation. Record actual authorization, submission, commit and acknowledgement instants when the interface exposes them.

During the existing pilot's synthetic window, allow only the verified fixture identity and generated inputs. At shutdown, turn off both admission switches, restore the fixtures-off gateway, revoke temporary access, and verify the protected gateway, worker revision and disabled admission. Keep live A1 at the separate owner checkpoint. [Owner controls](GARMIN_MANUAL_WORKOUT_SYNC.md#hosted-browser-disconnect-and-pause) · [Hosted procedure](GARMIN_PRIVATE_HOSTED_ACTIVATION.md)

## GAR-R1-02B disabled runtime

The production registry stays absent. Generated tests use synthetic identity and outbound denial. Activation requires a separate effective rules and IAM review, backup and cross-client drain. Withdrawal hides an exact revision while retaining evidence. See the [disabled implementation contract](GAR-R1-02.md).
