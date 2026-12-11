# GAR-HOST-02 qualification evidence

At the GAR-HOST-02 checkpoint, the owner retained the absolute commit deadline and held live A1. GAR-HOST-03 later approved the [authorization cutoff](GARMIN_PHYSICAL_STORAGE.md#gar-host-03-authorization-cutoff). The results below preserve the original qualification scope.

## Hosted Firestore transaction results

The SDK-free GAR-HOST-01 Firestore probe was rerun on December 10, 2026 in `training-web-gar-pilot-7q2k6m`. It sampled authorization 500 ms before the deadline, submitted 755 ms after it, committed 857 ms after it, and received acknowledgement 858 ms after it. The independent receipt read returned the server commit version. Reusing its create-only receipt returned `ALREADY_EXISTS`. A stale fence version failed its precondition and produced no receipt.

A second direct Admin API probe used six independent generated cases. Each transaction read the fence, sampled authorization, then submitted an invented effect and create-only receipt together. Offsets are rounded milliseconds relative to that case's application deadline. Exact Firestore timestamps are preserved in UTC.

| Authorization | Submission | Commit | Acknowledgement | Server commit time (UTC) |
| ---: | ---: | ---: | ---: | --- |
| −500 ms | −500 ms | −400 ms | −399 ms | 23:19:25.797925 |
| −250 ms | −250 ms | −156 ms | −156 ms | 23:19:26.487084 |
| −125 ms | −125 ms | −40 ms | −39 ms | 23:19:27.150178 |
| −25 ms | −25 ms | +57 ms | +57 ms | 23:19:27.788429 |
| −25 ms | −25 ms | +52 ms | +52 ms | 23:19:28.354517 |
| −100 ms | +84 ms | +165 ms | +165 ms | 23:19:29.100727 |

The effect and receipt both had the commit version in all six cases. Independent reads recovered the receipt in each case, and each replay returned `ALREADY_EXISTS` without modifying it. Two commits crossed the deadline even though the client submitted before it.

In the contention case, a Firestore read-write transaction first read fence 1. The concurrent revocation call was then submitted before the publication call. The publication committed at 23:19:29.756186 UTC and revocation committed at 23:19:29.765290 UTC. The final fence was 2. A subsequent fence-1 verification returned `FAILED_PRECONDITION`, and the attempted stale receipt read returned 404. This exercise used direct synthetic Firestore transactions. It did not inject packet loss or host termination into the Cloud Run worker.

## Cancellation and recovery

The prior GAR-HOST-01 synthetic completion/replay snapshots matched at six acquisition attempts, two mapping rows, one claim, one private workout head, one staged generation, one publication journal and a disabled fence 1. The task brief records the previous browser-disconnect finding. The current pilot policies expose no fixture-token signing permission to the operator, so this qualification did not reproduce that finding through an authenticated hosted browser or exercise the corrected browser-to-worker loop.

Local tests exercise gateway disconnect and independent request dispatch, explicit Pause, cancellation before admission and during acquisition, staging and publication, delayed cancellation, lost acknowledgements, completed replay and resume. The existing synthetic application rehearsal tests exercise exact-generation restoration and byte limits. Cloud Run process termination, a provider-proxy disconnect, peak worker memory under worst-case inputs and hosted restoration remain to be exercised with an authorized fixture identity.

## Pilot rules and IAM

The active Firestore release was `f88a92e7-d3d8-470b-8c0e-8eef7975c046`. The downloaded owner-published source was deny-all for recursive client reads and writes. Its SHA-256 was `cd4b3030287ceb2ce9b3ad7cf3d10bb4399dbd8b09aae8c743ec282ffc4b1b70`. Live anonymous read and conditional write probes returned 403. Current same-owner and mismatched Firebase-client probes require the authorized fixture identity flow. Rules and indexes were left untouched.

The project had no parent organization or folder in the reported ancestry. The service IAM policy had no direct invoker bindings, and the project policy had no broader Cloud Run invoker grant. Eight project service accounts had zero user-managed keys. The runtime Firestore role was conditional and held database metadata get plus entity get, list, create and update. Object reader and writer were separate roles scoped to `p08c/`; the builder had separate private registry and build-context access. Vercel federation was bound to the exact pilot project and production environment, with the workload-identity grant limited to that subject. The fixture authentication service account had no direct signer binding, and a permission check on the current caller returned neither sign-JWT nor mint-ID-token access there. IAM inspection required no grant changes.

## Historical live authorization checkpoint

At the GAR-HOST-02 checkpoint the instruction was to keep `GARMIN_PILOT_ENABLED` and `GARMIN_PILOT_FIXTURES_ENABLED` off and keep temporary invoker grants revoked. At that checkpoint the owner required enforceable commit deadlines and an authorized synthetic fixture sign-in before proceeding. The current approval and remaining hosted gates are in the [physical storage contract](GARMIN_PHYSICAL_STORAGE.md#gar-host-03-authorization-cutoff) and [validation plan](GARMIN_VALIDATION_PLAN.md#gar-host-03-targeted-hosted-qualification).
