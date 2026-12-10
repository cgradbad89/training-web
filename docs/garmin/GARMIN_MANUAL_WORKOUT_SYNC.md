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
