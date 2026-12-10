# Garmin workout physical storage

GAR-OPS-01 Phase 1 supplies injected Node adapters for the approved Firestore and dedicated private GCS split. The repository has no application composition that supplies real clients or grants. The canonical transaction writes a private projection and journal under `garminPrivate/{uid}`. The existing native workout and its associations remain in place, and the shared direct-Garmin publication guard still applies. Production authorization for loading these adapters, shared publication and cleanup is separate.

## Firestore and transaction boundaries

| Exact path under `garminPrivate/{uid}` | Function and access |
| --- | --- |
| `bindings/{accountScopeDigest}` | The binding authority records the verified owner, account/namespace scope, credential and claim-key versions, independent continuity and claim-key history. A successful key exchange does not establish continuity. |
| `syncState/workouts`, `executionUsage/{executionId}`, `retryState/{accountScopeDigest}` | One durably identified execution owns the current category fence. Store its deadline, immutable limits, attempts, retry debits, received bytes and account cooldown. Acquisition debits before provider dispatch. |
| `jobs/{jobKey}`, `jobs/{jobKey}/pages/{pageKey}`, `jobs/{jobKey}/candidates/{activityDigest}` | Freeze discovery basis and page digest. Create the durable candidate and queued work in one row. Advance only against a receipt whose exact candidate rows match. |
| `jobs/{jobKey}/stageRefs/{generation}`, `stagedGenerations/{generation}` | Protect the immutable candidate before object creation. Create the verified manifest only with the current job reference and execution fence. |
| `activityMappings/{claimDigest}`, `activityMappings/alias-{aliasDigest}`, `workoutClaims/{workoutId}` | Resolve current and prior key versions, retain the stable claim, and reserve one workout ID. |
| `publicationJobs/{jobKey}`, `publicationJournal/{jobKey}`, `workoutSuppressions/{workoutId}`, `workouts/{workoutId}` | Persist exact jobs, reversible prior heads, private suppression membership, the active projection and recompute revision. The transaction includes checked native history and owner-state dependencies supplied by the bounded reviewer. |
| `workouts/{workoutId}/calculations/{calculationKey}` | Store against a current exact head and recomputed inputs read in the same transaction. The calculation role requires its own grant. |

Read dependencies are part of the same Firestore transaction, including absences. Transaction callbacks preserve the existing synchronous canonical contract and buffer writes until all reads are available. On a conflict, Firestore retries against a current snapshot. The adapter rechecks the current lease, execution scope, binding, cancellation and deadline before returning its transaction callback. Firestore Admin commits do not accept a caller-provided wall-clock deadline precondition. Hosted acceptance must measure and bound last-check-to-commit latency, validate takeover races and resolve whether an additional service or transactional deadline enforcement is required before real writes. A current fence change participates in Firestore conflict detection. Never treat a timed-out or lost acknowledgement as proof that a write was rolled back. Resume from persisted receipts.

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
- Confirm host limits, transaction contention, private object metadata/media response limits, IAM separation, read latency, process memory and request budgets against the actual hosted environment. Proposed staging ceilings remain 160 KiB encoded per part, 16 parts and a 32 KiB manifest.
- Approve backfill, owner review, retention, restoration and cleanup controls independently. Synthetic mocks establish adapter behavior only. [Security and deployment gates](GARMIN_SECURITY_AND_OPERATIONS.md#firestore-access-and-index-proposal) · [Validation gate register](GARMIN_VALIDATION_PLAN.md#validation-gate-register)
