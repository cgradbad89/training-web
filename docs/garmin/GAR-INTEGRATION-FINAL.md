# Garmin integration review · December 29, 2026

## GAR-01 · What shipped

GitHub reported three successful checks at each of these exact reviewed heads. Merged commits are on the ancestry of 4580c71f169c57f71aa00e24253490ab776bb8a7 (#194). Short IDs here resolve uniquely in this repository or the linked PR. This branch starts there.

| Work | Reviewed head | Merged | Evidence and boundary |
|---|---|---|---|
| [#186](https://github.com/cgradbad89/training-web/pull/186) settled HR | 4703090 | 17f2261 | Owner-only, on-demand recorded HR and Web zones |
| [#188](https://github.com/cgradbad89/training-web/pull/188) metrics | 3f4785a | 4b80398 | v4, active kcal and streamed load. Supersedes the earlier rewrite proposal |
| [#189](https://github.com/cgradbad89/training-web/pull/189) runtime | 7a7e213 | 8cff7f4058526be8c63368bcf9a3bbf861552a0e | Hosted import fix. Worker source in GAR-METRICS-05B |
| [#192](https://github.com/cgradbad89/training-web/pull/192) annual | 9f4ddee | 6e1988c | Includes #190 Training Quality. Annual corrections included in combined Web release |
| [#191](https://github.com/cgradbad89/training-web/pull/191) drift | cb910d7 | 8a25566c228f72c6e1813f47e4c8628f294a14fb | Combined Web and later coverage publisher source |
| [#194](https://github.com/cgradbad89/training-web/pull/194) framework | 8e558bc | 4580c71 | Skills, goals and branch checkpoints. No product qualification inferred |

**Last recorded operations.** The local GAR-METRICS-05B report records the worker at 100% with outdoor_run alone enabled for energy, with a compatible energy-disabled fallback. It predates the combined Web release. The local GAR-DRIFT-02 report records Web READY, the new publisher serving, its prior 8cff7f4 publisher retained for rollback, unchanged worker, restored schedule and successful operational checks. See the [register](../program/RELEASES.md) and those private reports for deployment identity and rollback digests. These are dated reports, not a fresh service inspection. Prior original-file and repaired-row evidence cannot verify the next automatic publication. No GAR-METRICS-05C or GAR-DRIFT-03 result was located in the program records or scoped local reports.

**Coordination.** Compared all 23 paths of #195 at 7eb7847bfb543f272ab00a2120a4fdc07a05615c. Its intensity module moves moderate + twice vigorous and the missing-input guard out of provider I/O, preserving re-exports. Its PRD edits cover navigation. Keep the ring, qualification and sync changes there. #193 at 610c4351f3d50f5b36b78b8e2d7b9f363207bdb6 owns the D29 recovery, replacement, shoes and shared migration documentation. Both were open at review. No integration of unmerged changes, historical work or new product scope here.

## GAR-02 · Drift

The [publisher](../../tools/garmin-hosted/d27Publisher.mts) reads the claim-bound immutable generation with byte count and SHA checks, reconstructs the summary and passes the verified detail into [settlement](../../src/services/ownerWorkoutInventory.server.ts). A replay returns its receipt. Only the initial parent create derives the independent optional sibling. A missing or rejected drift value leaves the closed energy/load map, receipt, active generation and publication revision alone. No extra read for drift.

The reader used to accept an impossible 1,800 seconds from 180 final-half records at a 10-second step cap. At most 179 intervals can contribute. It also let a dense half mask a claimed gap too short to explain the other half's coverage. The [reader](../../src/utils/garminHrDrift.ts) now bounds credited time independently by gap and by available intervals. The chart fixture now includes the terminal observation. This enforces the [existing contract](GARMIN_DATA_CONTRACTS.md#gar-drift-01-parent-hr-drift) without changing valid publisher output, native drift, algorithms or eligibility.

## GAR-03 · Independent natural acceptance procedures

Both gates are **dormant**. Obtain John's exact read-only approval for the operator, time window, environment, sources and one eligible subject per check. Separate permissions cover any authenticated Web or Connect observation. Verify the released revisions and scheduler against prior evidence, attribute a natural scheduled import to its counters, then verify one terminal imported claim, one published receipt and matching owner, inventory, UUID, revision, object generation, byte length, digest and parent. Use only the existing retained recording within scope. Recheck versions before reporting. Stop on mismatches or concurrent changes. Keep private IDs and evidence local. Report only sanitized pass, hold or waiting and the reason. Never request exercise, force a sync, download, repair or clear a claim. A single authorized observation can cover both only if independently eligible and approved for both.

### GAR-13 · First automatic active calories (GAR-METRICS-05C)

1. Require a new, unedited original outdoor run after activation. Exclude repair, replay of pre-activation bytes, corrected distance, manual and ambiguous inputs.
2. Verify one v4 wrapper over eligible v1 or v3, original FIT digest and supported profile, single matching session, type, start, timer, elapsed and recorded distance. Check the retained HR sequence and coverage against that generation. Verify policy `fit-original-session-kcal/v1`. API components must both be absent or both match the FIT integers. Require 0 ≤ resting ≤ total < 65535 kcal.
3. Match those components and publication basis to the closed parent map. Compare total minus resting exactly once with projected activity calories, the released owner display and the same original's separately authorized Connect observation. A measured zero must remain zero. Daily energy and other kinds supply no substitute. Confirm no cross-kind activation. Hold expansion for disagreement or missing corroboration.

### GAR-14 · First qualifying drift (GAR-DRIFT-03)

1. Require a new post-publisher outdoor, trail, track or ultra run (including compact road), file distance, ≥1,200 s or ≥2 mi. For display acceptance require a finished effective comparable outdoor run ≥6 mi in the report window. Check exclusions, edits, classification, event bounds, equal timer and elapsed, no pauses and strictly ordered in-session times.
2. Independently count original 40–220 bpm readings on each side of start + timer/2. Include warm-up, assign midpoint and terminal reading to the second half. Require ≥30 readings, ≥80% of records and ≥80% of half duration each. Credit only to next record, boundary or 10 s, whichever is earliest. No terminal credit, interpolation or averaging across gaps. Largest accepted gap including edges and midpoint ≤120 s.
3. Compare means, counts, covered ms, max gap and signed unrounded 100 × (second − first) / first with `garmin-observed-halves/v1` and the exact parent basis. Check Training Quality shows the same signed rounded observation including zero. Verify energy/load remain independent. A reason-only result, old publication, non-displayable run or missing permission leaves acceptance pending.
