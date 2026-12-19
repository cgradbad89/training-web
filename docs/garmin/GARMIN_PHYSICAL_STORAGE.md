# Garmin workout physical storage

GAR-OPS-01 Phase 1 supplies injected Node adapters for the approved Firestore and dedicated private GCS split. The repository has no application composition that supplies real clients or grants. The canonical transaction writes a private projection and journal under `garminPrivate/{uid}`. The existing native workout and its associations remain in place, and the shared direct-Garmin publication guard still applies. Production authorization for loading these adapters, shared publication and cleanup is separate.

## Firestore and transaction boundaries

| Exact path under `garminPrivate/{uid}` | Function and access |
| --- | --- |
| `bindings/{accountScopeDigest}` | The binding authority records the verified owner, account/namespace scope, credential and claim-key versions, independent continuity and claim-key history. A successful key exchange does not establish continuity. |
| `syncState/workouts`, `executionUsage/{executionId}`, `retryState/{accountScopeDigest}` | One durably identified execution owns the current category fence. Store its deadline, immutable limits, attempts, retry debits, received bytes and account cooldown. Acquisition debits before provider dispatch. |
| `jobs/{jobKey}`, `jobs/{jobKey}/pages/{pageKey}`, `jobs/{jobKey}/candidates/{activityDigest}` | Freeze discovery basis and page digest. Create the durable candidate and queued work in one row. Advance only against a receipt whose exact candidate rows match. New held outcomes include a fixed private reason. |
| `jobs/{jobKey}/stageRefs/{generation}`, `stagedGenerations/{generation}` | Protect the immutable candidate before object creation. Create the verified manifest only with the current job reference and execution fence. |
| `activityMappings/{claimDigest}`, `activityMappings/alias-{aliasDigest}`, `workoutClaims/{workoutId}` | Resolve current and prior key versions, retain the stable claim, and reserve one workout ID. |
| `publicationJobs/{jobKey}`, `publicationJournal/{jobKey}`, `workoutSuppressions/{workoutId}`, `workouts/{workoutId}` | Persist exact jobs, reversible prior heads, private suppression membership, the active projection and recompute revision. The transaction includes checked native history and owner-state dependencies supplied by the bounded reviewer. |
| `workouts/{workoutId}/calculations/{calculationKey}` | Store against a current exact head and recomputed inputs read in the same transaction. The calculation role requires its own grant. |

Read dependencies, including binding, lease, and absent claim or receipt rows, belong to the same Firestore transaction. The canonical callback buffers writes until all reads are available. Every attempt rechecks authorization strictly before the execution deadline. A fence change participates in Firestore conflict detection. Publication commits its journal, private effect, candidate outcome and tracked execution receipt atomically. Resume uses the durable outcome before reacquiring or publishing the candidate. Non-idempotent usage and retry-state mutations use a single SDK attempt. If acknowledgement is ambiguous, stop that work and re-read durable state during recovery.

The initial package uses direct key reads. No new composite is needed for these paths. Before real deployment, review single-field exemptions for manifests, receipt payloads, publication and historical review maps, private calculation results and any unused high-cardinality fields. A future ready-work query would need the reviewed state/next-attempt ordering and corresponding index. No query or index is installed by this package.

## GCS, identities and lifecycle

Use a newly approved dedicated bucket with uniform bucket-level access and enforced public access prevention. Choose an approved location compatible with Firestore residency and the target worker. Keep the bucket and WIF bindings in server configuration. Persist normalized gzip bytes only under a server-derived `p08c/` scope and generation key. Create with `ifGenerationMatch=0`. On a precondition conflict, use a read grant to resolve a generation once. All reads that use the manifest pin the generation on both metadata and media requests. The GCS adapter bounds metadata and streamed media and checks length and GCS MD5. The stage codec verifies the manifest’s SHA-256 of each span and the canonical decoded envelope. Upload and read requests carry the cancellation signal and disallow redirects. There is no delete operation.

| Separate identity | Minimum proposed boundary |
| --- | --- |
| Binding and admission authority | Verified owner binding, independent continuity decisions and bounded execution lease records. Keep binding authority separate from Garmin API secrets. |
| Acquisition | Read the current grant and Garmin secret version, maintain retry and budget records, and write private discovery jobs and receipts. No GCS or publication write permission. |
| Staging | Write stage references and manifests, and use a GCS uploader with `storage.objects.create` for the dedicated prefix. Supply a distinct object reader for verification and conflict recovery. |
| Publication | Private canonical claims, receipts, review, projection, suppression and journal transactions. Allow only required history and owner evidence reads. Inject a separate staged-detail reader. |
| Reading | Read only the current private canonical claim/head and approved manifest and exact object generation. `storage.objects.get` on the dedicated prefix. No create, list, update or delete. |
| Calculation | Read the exact head and current applicable dependencies, and write private calculation results. |
| Cleanup | Keep disabled. A future independent principal would have only the inventory and conditional deletion access necessary after approved retention, reachability and restore checks. |

Verify effective permissions in the target environment. Configuration labels are local assertions and do not establish IAM. Firestore IAM may be unable to enforce collection-level role separation. If it cannot enforce these boundaries, use separately reviewed service identities and a mediated datastore boundary before enabling real writes. Do not reuse capture credentials, its bucket, retention or schedules.

**Retention proposal pending owner approval.** Process the original ZIP/FIT transiently and release it after the operation. Retain referenced manifests and exact object generations while published or required for approved rollback. Base orphan and journal retention on a measured recovery window and applicable processing permissions. The minimum orphan age, rollback horizon, backup/restore coverage and erasure timing remain open. Keep deletion and automatic lifecycle expiration disabled until policy, current-reference checks, exact generation matching and restoration are verified under G17.

## Deployment decisions still open

- Confirm the target worker and reader runtime, credentials and verified use-specific processing authorization. Configure the dedicated bucket, separate short-lived identity audiences and grants, and server-only account binding and key version configuration only after the owner approves.
- Review the effective Console rules and overlapping allows. Deny client reads and writes to the private paths, including guessed IDs and collection-group queries. Verify protected publication fields and legacy operation behavior before any shared read path. Only the owner changes Console rules and indexes.
- Confirm host limits, transaction contention, private object metadata/media response limits, IAM separation, read latency, process memory and request budgets against the actual hosted environment. The initial proposal used 16 parts and a 32 KiB manifest. The six-hour GAR-SYNC-02 fixture envelope allows up to 80 parts and a 64 KiB manifest, with a 160 KiB encoded cap per part. Hosted acceptance for that envelope remains open. [Local staging limits](GARMIN_DATA_CONTRACTS.md#gar-sync-02-local-workout-envelope)
- Approve backfill, owner review, retention, restoration and cleanup controls independently. Synthetic mocks establish adapter behavior only. [Security and deployment gates](GARMIN_SECURITY_AND_OPERATIONS.md#firestore-access-and-index-proposal) · [Validation gate register](GARMIN_VALIDATION_PLAN.md#validation-gate-register)


## GAR-HOST-03 authorization cutoff

The owner approved the authorization cutoff on December 10, 2026, superseding the absolute commit deadline retained in GAR-HOST-02. Firestore and the existing isolated gateway and worker remain the approved architecture.

The deadline prohibits new provider dispatch, acquisition, processing, transaction authorization and retry authorization. Each transaction attempt checks the current verified owner, account continuity and expected binding, execution authority, fence and deadline before handing writes to Firestore. A finish attempt that reaches expiry leaves the existing durable state for status or recovery to read. Explicit Pause, execution-scoped cancellation and read-only reconciliation are independent control operations.

Firestore serializes the transaction with the binding and lease rows it reads. An attempt authorized before expiry can complete afterward when those rows still establish its authority in Firestore's serial order. A prior publication can serialize before a pending revocation even if the revocation was submitted first. An acknowledged revocation remains authoritative and rejects effects serialized after it. A client abort, a failed acknowledgement, or an absent receipt while an earlier transaction remains unresolved cannot establish rollback. Read the durable receipt or resolve the race with a durable fence transaction. The same canonical identity and exact staged generation are used on replay.

Publication journals record the actual application authorization time. The immutable Firestore journal document's creation version supplies the server commit time. The hosted worker records the SDK acknowledgement time when it receives one. The high-level transaction API does not expose the commit RPC submission instant. Direct qualification probes record submission and server commit times where available. Keep timestamps distinct when interpreting traces. [Firestore Commit API](https://cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/commit) · [Firestore transaction contention and isolation](https://docs.cloud.google.com/firestore/native/docs/transaction-data-contention) · [Historical timing evidence](GARMIN_HOST_02_QUALIFICATION.md#hosted-firestore-transaction-results)

## GAR-R1-02B disabled runtime

The named row broker uses one bounded Firestore transaction for all authoritative reads, absences and writes, with a single commit attempt. Use create-only compact V1, parts and manifest with independently verified generation, finalization and bytes. No latest lookup. A terminal row alone never grants visibility. See the [disabled implementation contract](GAR-R1-02.md).
