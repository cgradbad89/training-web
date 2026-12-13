# Private Garmin sync and workout-detail interface handoff

Scope: local backend candidate, compatible with the Garmin-first redesign (TW-PROTOTYPE-03; Settings, Runs and Workout Detail). No production provider, evidence, admission or display capability is enabled here. This worktree does not edit the prototype, existing Settings or workout TSX, shared selectors, aggregate metrics, or Coach.

## UI ownership and reusable interfaces

| Surface | Reuse | Initial behavior |
| --- | --- | --- |
| Existing Settings → Integrations | Keep the existing Sync action and status area. Treat selection and limits as capability data, not fixed layout or permanently single-workout product behavior. | Disabled by default. With separate approval, the first routine policy accepts one explicitly selected, server-signed selection per Eastern day. Suppress automatic retry, polling, refresh loops and backfill. |
| Normal Run/Workout Detail (the existing canonical workout) | `QualifiedWorkoutSummary` and `readQualifiedWorkoutSummary` in `src/lib/garmin`; use existing fact rows and unit formatters. | No fetch when the private companion-evidence capability is false. Key the view state by verified owner and original canonical workout ID; abort in-flight reads and clear previous values when either changes, on close/sign-out, or when the capability/gate is withdrawn. |
| Existing duplicate/association review | Explicit compare, link and undo actions; no automatic merges. | Show the reviewed fields only. Use the same canonical workout ID before/after link. No second workout row, new analytical input, or automatic promotion. |

The summary DTO is { summary: null } or a qualified Garmin/outdoor-running object with independently optional startUtc, recordedDistanceM, elapsedSeconds and timerSeconds. Display missing values as absent, not zero, null label, synthesized estimate, or source fallback. Device-recorded distance and elapsed/timer are additional source-labeled facts, not replacements for corrected distance, history, mileage, shoes, planned/race associations, or native fields. No opaque references, Garmin IDs, private storage identifiers or credentials may appear in the UI. Handle signed-out, disabled and missing/withdrawn cases without retaining an older visible value.

## Detached owner-only routes

- `GET /api/garmin/workouts/qualified-summary?workoutId=<existing canonical ID>`: asynchronous private read, verified Firebase owner, signed mapping to an independently qualified receipt and exact immutable generation. Use the existing workout ID, never a Garmin ID chosen by the browser. No listing or provider call. Receipt and approval are checked when reading; the synthetic model does not prove globally linearizable revocation.
- `POST /api/garmin/healthkit-link`: pinned exact reviewed proof. Actions preview, explicit link with the current token, and undo with the expected revision. The client cannot select an alternate provider or command through this route.
- `POST /api/garmin/workouts/manual`: accepts only an opaque server-issued selection reference. Closed without an approved runtime. Completed requires a durable accepted receipt; absent/uncertain work is not success. The production one-shot route remains separate and unchanged.
- Later, the existing Sync control may use a separately reviewed, bounded discovery policy to identify new activities and stage one or more candidates. Do not infer discovery approval from the local initial cap or add automatic matching/deduplication decisions. Do not render a temporary alternate detail page.

## Disabled delivery checklist

- Freeze exact integrated candidate against protected main, independently review the full delta and required CI, run the normal application build, and pin the reviewed artefact before requesting a disabled-only release. No live credentials, route runtime, Firestore/Storage grants, migration, provider traffic or changes to the pilot bundle for this delivery.
- Verify each dormant route denies/returns disabled as expected for anonymous and verified owner, no worker, provider, private DB or Storage access, and no new UI stubs or calls when capabilities are off. Verify existing native workouts, plan history, shoe/override handling, score math and one-shot status remain unaffected. Roll back the whole disabled change or its server registration separately.
- Enabling requires exact real-phone HealthKit capture and an independently trusted issuer (the capture output is unsigned), signed account/activity/command binding, scoped hosted IAM and store wiring, durable operational fencing for ambiguous admission across restarts, signed within-cap routine policy and enforced spend/transport limits, and actual UI regression. No redispatch based solely on a missing receipt. Do not treat the previous one-shot exception as authority for this release.
- No new Garmin provider data suites, shared publication, Coach, automated polling, GAR-REL-02, native-writer changes or closed A1 changes are part of this work.
