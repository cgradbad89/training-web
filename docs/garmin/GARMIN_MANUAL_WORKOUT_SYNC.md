# P12 manual Garmin workout synchronization

P12 connects verified-owner commands to a bounded workout worker with injected provider, decoder and storage ports. The checked-in application route returns `disabled` for authenticated owners. Settings can display this state in local development with `NEXT_PUBLIC_GARMIN_SETTINGS_PREVIEW=true`. Execution authority requires a separately approved hosted runtime.

## Owner interface

`GET /api/garmin/workouts` returns a private status. `POST` accepts only `action` (`sync`, `pause` or `resume`) and an idempotency `requestId` (UUID v4). The configured interface requires the trusted application origin for mutations and rejects foreign browser origins. Both methods reuse Firebase token verification and the verified Training Web owner rule. The verified token UID must match the bound operations instance and the stored binding on each command. Payloads are capped at 256 bytes and read with a short deadline. The server chooses the provider, credentials, workout scope, policy and US Eastern date window. The response allowlist contains only state, coarse issue and owner-facing attempt, success and retry instants. Responses are private and `no-store`.

The Settings section uses the existing Settings card, verified Firebase session and loading indicator. It provides Sync Now, Pause, Resume and explicit refresh. A newer owner action prevents a slower response from superseding the visible status. The browser reads once when mounted and after a manual action.

## Admission and recovery

All persisted rows use the owner prefix `garminPrivate/{uid}`.

| Path | Purpose |
| --- | --- |
| `manualStatus/workouts` | Current status and last successful synchronization. An expired running lease reads as interrupted. |
| `manualJobs/{key}` and `manualCommands/{key}` | Frozen window, invocation count, current worker authority and command replay receipt. |
| `syncState/workouts` and `executionUsage/{id}` | Category lease, deadline, current fence and atomic provider attempt, retry and byte accounting. Pause revokes the current fence. |
| `jobs/{key}/candidates/{id}` and `stagingReceipts/{key}` | Durable discovery and work outcomes. The immutable acquisition handoff binds admitted scope, source and normalized evidence before staging. |

The admitted lease and command receipt commit before any provider dispatch. Discovery resumes from pinned pages and acknowledged receipts. Once coverage is complete, each invocation processes at most `pageSize` pending workouts. Bounded status checks query at most one additional queued row and one row each for existing held and published work. These are single-field equality queries on the scoped candidate collection. A completed run updates the last-success time. Held work yields a review status. Interrupted or budget-limited work retains durable progress. Pause invalidates the fence before returning and preserves prior work. A later Resume takes a fresh execution lease for the same job and frozen window. A repeat completed command does not dispatch again. An ambiguous publication acknowledgement can be replayed through stable claims, deterministic immutable staging and the canonical journal.

Only an exact candidate match can reach intake. The worker requests activity detail and workout association evidence, skips unsupported activity types, manual activities and associated structured workouts, and accepts an outdoor normalized result only from its injected decoder and classification. Phase 1 grants still authorize exact staging and canonical transactions. The private lookup takes published revision and generation into the existing analytical boundary. Ordinary shared publication and direct-Garmin eligibility remain gated.

## Hosting requirements for the first private pilot

The owner request awaits the worker and returns a final status. If the client or host interrupts the invocation, manual resume uses the durable receipt after the lease expires. The checked-in execution path uses an awaited manual invocation. Before enabling the runtime, verify the selected Node host can sustain the configured absolute lease plus time for authentication and final status persistence. Verify request cancellation on the deployed route, including any host opt-in, killable decoder limits, process and transferred memory, independent datastore grants, and safe termination at every checkpoint. If these cannot be met inside the request, use a separately approved private worker with durable dispatch before returning an asynchronous receipt. [Vercel cancellation behavior](https://vercel.com/docs/functions/functions-api-reference#cancel-requests)

Proposed fixture ceilings inherit the acquisition defaults (24 attempts, 3 retries, 8 pages, 20 entries per page, 8 MiB per response, 16 MiB transferred and 30 seconds per invocation). The control policy supplies a smaller named US Eastern workout window and caps repeated invocations per job. A two-day window and four invocations are exercised in the fixture. Actual budgets, hosted FIT SDK use, provider credentials, the dedicated bucket and worker configuration require separate approval. P11 daily observations remain a separate category and product decision. D15 polling remains deferred.

## Hosted browser disconnect and Pause

The pilot gateway generates a dispatch UUID for each forwarded Sync Now or Resume. The browser's command UUID still controls command replay. The gateway has a separate authenticated, bounded cancellation call to the Cloud Run worker when Vercel observes a disconnect. It registers the call with Next.js `after` before the dispatch, forwards the verified owner's authentication, and uses a fresh timeout signal. The worker authenticates the owner, checks the trusted origin and stored binding, and processes the cancellation against the dispatch UUID. The cancellation interface is internal to the worker.

For a current dispatch with an enabled lease, one Firestore transaction revokes that fence, records the interrupted status, and stores the cancellation receipt. A cancellation that arrives first stores a tombstone that prevents admission of that dispatch. A delayed duplicate or cancellation of a replay cannot revoke the fence for a subsequent execution. A committed publication stores its journal, private effect, published candidate state and execution receipt in one transaction. If the publisher fails to receive the commit acknowledgement, Resume finds the published candidate and skips it.

Cancellation outcomes are `cancelled`, `completed-before-cancellation`, `published-before-cancellation`, and `unknown`. A lost cancellation acknowledgement can be resolved from the durable receipt. The gateway records only the allowlisted outcome. A committed private publication persists when cancellation follows it. Browser disconnect can prevent either Vercel or the worker from completing cancellation, and a disconnected browser cannot receive confirmation. The owner-facing instruction is **Use Pause and wait for confirmation before leaving. Closing this page may leave the sync running.** Confirmed Pause remains category-wide and revokes its current fence. Resume is explicit and uses a new dispatch.
