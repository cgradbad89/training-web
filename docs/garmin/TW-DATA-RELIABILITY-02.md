# TW-DATA-RELIABILITY-02 · Review and recovery rehearsal

**Status — local synthetic engineering only.** Program 03 A builds on `3f8ce2cf1ea3dd3661d01545c952086f77b894ed`. There is no app caller, CLI, job, service binding, real client, durable store or environment switch. Both factories return null unless the literal in-process mode is `synthetic-only`. The diagnostic cannot accept an external reader or an owner export. The [earlier assessment and writer inventory](TW-DATA-RELIABILITY-01.md) still apply. Opening an app page could change the evidence.

## What the owner can conclude

The November 9–December 31 report described 17 missing zone results among 22 runs. **The original 22 identities and the cause of any gap remain unverified.** Dates, titles, the count of gaps and today's visible rows cannot reconstruct that cohort. This exercise uses 22 invented runs. The count of absent fields is fixed by construction.

| Evidence in the fixture | Count | Decision |
| --- | ---: | --- |
| Existing field matches the qualified reader | 5 | Leave alone |
| Absent, complete HR coverage and matching evidence | 14 | Proposal only |
| Absent, no usable HR | 1 | Withhold |
| Absent, partial coverage | 1 | Withhold |
| Absent, owner edit | 1 | Withhold |

This only exercises one possible publication gap. A missing reader value alone establishes neither the absence of a stored field nor a need to acquire data. Keep acquisition, retention, publication, reader, qualification and presentation findings separate in the earlier assessment. Preserve measured zero, sparse coverage, missing, stale, excluded and unsupported as distinct outcomes.

### Future selection and read authorization

1. An independent custodian would first establish whether a contemporaneous, authorized exact-ID selection with provenance and cutoff survives. Only use a separately approved, minimized manifest in a protected workspace. No app navigation, private archive inspection, broad inventory, date query, individual-detail backfill or provider search. If that list cannot be verified, retain the historical result as unknown. John may separately nominate a new exact cohort with a new label.
2. Bind one verified owner, provider and account namespace to each original activity ID and start instant, workout ID, claim, source revision, unique active inventory membership, imported state, receipt and settlement fingerprint. Pin the current parent and publication receipt update times and content, publication revision, object key, generation, digest and length. Bind the actual settings, overrides, exclusion and withdrawal state with revisions or explicit proven absence. Reject ambiguous mappings, moved sources, corrections or missing controls. Require independent attestation of the binding and freshness. Synthetic hashes, integer versions, `fixture-v1` and the fixture's generated IDs cannot establish these facts for real records.
3. Require a new reviewed read implementation, current configuration proof, one operator and John's explicit approval of exact IDs, purpose, code revision, deadline, cancellation, rate card, byte/read/spend ceilings and evidence disposition. Use short-lived, read-only point authority restricted to the selected database, owner documents and immutable object generations. No list, query, download of originals, write, provider, token export or service invocation rights. If resource-level restriction cannot be enforced, stop for a separately reviewed mediation design. Never grant a broad admin account to the diagnostic.
4. Price fresh control reads and final checks independently. Any cross-store race needs an explicit consistency boundary and a fresh comparison before any later action. No cached authority or inference from a matching hash alone. If membership, withdrawal or any dependency cannot be freshly pinned, withhold the entire result.

### Read and cost boundary

[Point review](../../tools/data-reliability/pointReview.ts) issues a 60-second, one-use manifest of at most 64 KiB. It accepts only the exact canonical selection and equal or tighter caps. A malformed or stopped attempt consumes it. [Fixtures](../../tools/data-reliability/pointFixtures.ts) reuse D27 recording normalization, detail encoding, parsing and summaries, the object read interface and the [pure zone preview](../../tools/garmin-hosted/d27HrZonePreview.mts). The two document reads mirror the [settled-detail checks](../../src/app/api/garmin/workouts/settled-detail/route.ts) before and after the immutable detail. No application initialization, status endpoint or metrics workflow runs.

| Per selected run | Attempts | Reserved payload per attempt |
| --- | ---: | ---: |
| Exact parent under `healthWorkouts` | 2 | 64 KiB |
| Exact `ownerWorkoutControl/d27-pub-{workoutId}` | 2 | 16 KiB |
| Exact generation of the already settled object | 1 | Pinned length, at most 8 MiB |

All 22 require **88 document and 22 object reads**, at most 110 attempts, 32 MiB total and 5,000 illustrative microdollars. At 2 per document, 5 per object and 1 per started 8 KiB of reserved payload per attempt, this fixture reserves 3,701,952 bytes and 748 microdollars ($0.000748). Decoded payload totals 180,286 bytes. These assumptions exercise the cap. They do not quote a service price. Metadata, envelope bytes, region, egress, compute, pricing minimums, control reads and any journal storage need separate bounds before a real quote. For example, five additional point checks per run twice would add 220 document reads and exceed this grant. A batch cannot hide those units.

Reserve the full worst case before starting and debit each point before dispatch. A canceled, timed out or failed point remains charged. On abort, rollback of the clock, expiry, mismatch or unavailable data, stop without partial conclusions or automatic retries. The emulator test alone injects a loopback GET implementation with a 16 KiB envelope cap. Its 44 setup creates and 44 independent update-time checks are outside the 88 GETs. Objects stay in memory. No claim of production IAM enforcement, wire billing or a globally atomic snapshot follows.

## One-field recovery boundary

[Field trial](../../tools/data-reliability/fieldTrial.ts) permits only the preselected first pin on a private memory copy, with a separate explicit action. No substitution, loop over proposed rows or existing-field overwrite. A complete, unedited publication must pass the canonical parent reader. Every action checks the window, cancellation, selection and exact cell. Selection revocation sticks. A cell contains the modeled source state and the operation journal.

- The preimage is **absence** of `d27HrZones`. Apply compares the entire original snapshot and creates only that field plus the simulated version change. The same synchronous replacement journals the operation digest, preimage, postimage and applied version. An independent expected copy and the ordinary reader verify the result.
- Repeated apply recognizes the same operation. After a lost acknowledgment, verify before proceeding. Reverse requires the exact postimage, journal, version and unchanged context. Restore absence, advance the model version and retain a reversal marker. Repeated reversal is inert. Reapply after reversal fails. Cancellation, edits, receipt changes, withdrawal or competing mutations prevent blind repair.
- This model survives a lost reply in the same process only. It supplies no durable backup, cross-process recovery or live writer. Real work would require an independently verified immutable preimage separate from the mutable journal, fresh read approval, independent review and explicit time-limited write, verification and reversal authority. Require a single conditional pilot, a create-only operation key, atomic field/journal preconditions, independent readback and a restart test. Ambiguous commit, expired authority, incompatible rollback or any drift stops the group. Never force restoration over newer state.
- Preserve claims, original objects, publication receipts, closed metrics, drift, source dates, plan credit, manual shoe including explicit none, automatic assignment provenance, corrections and withdrawals. No recalculation writers, added acquisition or republishing. Price and approve any later group independently.

## Execution evidence

[Receipt model](../../tools/data-reliability/executionReceipts.ts) uses one in-memory book per synthetic scope. It accepts explicit scheduled instants and attempts, revision, start, finish and independent delivery evidence. Its readout includes wall-clock milliseconds, duration, response code, bounded counts, lane disposition, sanitized status and reason, and the latest verified success still retained for that job at read time. There is no identifier, raw error, health payload, token or artifact locator in the readout.

| Existing path | What a future observer must establish |
| --- | --- |
| [D27 handler](../../tools/garmin-private-worker/d27Main.mts) and [sync engine](../../src/lib/garmin/scheduledSync.server.ts) | The scheduled POST authenticates the scheduler and checks an empty body. Retry eligibility comes from the state and daily checkpoints. HTTP 200 can follow a failed final attempt. The workout result can precede the daily checkpoint, which can itself fail. Correlate the exact invocation, imported IDs, independently matched publication receipts, committed workout checkpoint and due daily persistence before success. Ignore stale last-status caches. |
| [Capture route](../../src/app/api/half-marathon-capture/route.ts) and [checkpoint service](../../tools/race-validation/capture-service.ts) | The route gates services, then ordinary capture runs before optional prediction validation. Mode-specific requests take separate paths. The primary response can mask mixed enrollment results. Observe each authorized enrollment after [generation readback](../../tools/race-validation/scheduled-capture.ts) and the separate [validation disposition](../../tools/race-validation/prediction-capture.ts). A stored abstention proves persistence only. It supplies no prediction. |

A scheduler ACK alone can coexist with a missing receipt. A start without completion becomes unfinished at the deadline. A late or canceled completion is interrupted. Neither implies zero side effects. A duplicate, paused job, no eligible work, failed checkpoint, unverified generation, incomplete validation or partial result cannot advance last success. A verified output with a rejected delivery remains independently visible. A missing receipt or ambiguous response never triggers a resend. A fresh authorized investigation would correlate trusted scheduled time and revision with existing immutable outputs before deciding what happened.

The [documented D27 schedule](GAR-R1-03-D27.md) is 09:07 Eastern with three possible retries 10–60 minutes apart and a 120-second invocation budget. The model bounds admission to four hours and rejects retries under ten minutes. It does not implement scheduler backoff. Preserve six acquisitions per check and Eastern day, 100 per month, separate health limits, manual cooldown and existing reserves. The [four capture slots](../../vercel.json) are 13, 14, 17 and 21 UTC with a 300-second route ceiling. Model one start in the first hour of each slot. Internal checkpoint retries use the existing 5 and 20 second delays within 120 seconds. Validation has its own two claims and 330-second in-progress protection. No code changes these clocks, schedules, responses, service gates or retry decisions.

**Retention and activation.** At most 64 slots, expired lazily after seven days from scheduled time. Process exit loses all evidence. The example readouts fit in 500 bytes each. At a proposed 1 KiB envelope, budget 64 KiB plus storage overhead. Four D27 attempts and four capture slots per typical day, with start, finish and optional ACK, would mean at most 24 modeled updates per day or 720 per 30 days. Retention expiry, reads, storage, contention and service costs are additional and unverified. No paid telemetry or extra scheduled work is authorized.

Before any integration require independent review, owner approval of the exact writer and retention, trusted per-job identity and revision, current schedule proof, clock and duplicate handling, bounded observation cost, explicit expiry enforcement and a tested failure-isolation plan. Prefer existing authorized evidence. Restrict any future writer to its own slot and allowed transitions, with separate operator point reads. Preserve handler deadlines and errors if evidence collection fails. If timing or least authority cannot be proved, keep it detached. Roll back observation independently, preserve evidence and never replay work to fill receipt gaps.

**Next decision.** Review this local candidate independently. Read authorization, a pilot mutation, observer attachment and any release each require a separate decision. None is enabled by accepting this code.
