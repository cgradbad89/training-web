# Garmin history readiness

**Engineering scope only.** [PR #193](https://github.com/cgradbad89/training-web/pull/193) is merged at `92e9da7314fa3f61e53fdddcbe3f1c6fdcb57581`. Its tree matches the checked integration head `d06d4b366cf610de0baf9ba4d678de535dabdbe6`. This follow-up adds tests and handoff material. No change to the production workflow or authority.

## Evidence and review order

Use the [history checkpoint](../program/status/HISTORY.md) for exact results and the [goal](../program/goals/GAR-HISTORY-FINAL.md) for ownership. Keep the three owner documents offline. The inventory indexes the retained comparison by row, the pilot document contains the approval prompts, and the queue describes bounded follow-on work. No live snapshot, recovery file or consent is part of this PR.

The retained comparison was checked against its manifest and reproduced in memory using the merged code. Keep a union by exact provider identity with membership in each observation. An absent row does not invalidate a published recording or an exclusion. Preserve both discrepant identities until independently explained. A coverage gap is unknown. Completing discovery does not settle pending claims.

Review the single pilot first. Hold the rest until the operator has reconciled the pilot. The proposal separates six missing candidates from eight replacement groups including the pilot. Preserve the separate non-run, its hidden copies and stored completion. Reread all same-day activities before considering a date window. Require explicit scope for every group and possible acquisition. Metric work is a separate later decision after canonical settlement.

## What the synthetic checks prove

[Continuity fixture](../../tools/garmin-hosted/d29HistoryContinuity.test.ts) uses invented parents, the in-memory owner inventory, disposable files and the actual prepare, verify, removal, publication and link paths. It follows both originals to a single destination. It checks the following outcomes independently.

| Surface | Required observation |
|---|---|
| Shoes | Re-evaluating the rule selects the same shoe and rule. The persisted assignment remains automatic, the unrelated explicit no-shoe choice survives and credited mileage stays constant. |
| Plans | A derived match stays full. A stored link from a hidden original moves without changing its completion. The separate strength entry and parent survive. |
| Effective and annual history | Three parents become two. The single credited run changes source once. Strength does not add running mileage. Timer pace stays constant and the aggregation revision changes. |
| Metrics | Native energy and load are not copied. Qualified measured zero survives both readers. A mismatched publication loses energy qualification. |
| Hub and Training 265 | The same Eastern week retains actual counts and planned totals. The watch summary reports planned meters and completion for both sessions. It does not report Hub actual mileage. |

The [recovery suite](../../tools/garmin-hosted/d29Replace.test.ts) covers independent verification, stale evidence, hidden-first ordering, wholly hidden holds, interruptions and conditional restoration. [Annual publication checks](../../src/app/(app)/annual-insights/__tests__/annualPublication.test.ts) include later valid revisions and reject ambiguous parents. These checks exercise source contracts. They cannot certify a deployed reader, current activity list, actual provider details, physical watch or recovery custody.

## Future operator handoff

Follow the [D27 procedure](GAR-R1-03-D27.md#replace-apple-copies) and [private recovery contract](GARMIN_DATA_CONTRACTS.md#private-apple-replacement-recovery). The next possible request is a bounded read and dry preview only. HIS-05 and HIS-06 remain dormant.

1. Confirm the operator, maintenance bounds, disabled sharing, exact account, current services and readers, acquisition counters and quiet queues. Hold on conflicts or guards. Recheck every original, protected link, edit and plan against independent source evidence.
2. Require separate approval for real preparation, independent fresh verification and then explicit destructive consent. Preserve immutable recovery, verification receipt and latest operational file. Reject changed selections and stale receipts. Hidden originals precede visible ones in deterministic ID order. Never reorder old evidence.
3. Reconcile removal before separately approved discovery. Use existing settlement when available. Re-arming cannot reopen an `already_recorded` skip. Require proof of resolved coverage and separate retry approval. Never clear an overlap receipt or reimport an existing canonical workout.
4. Independently prove the exact published identity and unique overlap before a separately approved link. Reconcile plan, shoe, source, mileage, metric basis, reports and unaffected history under fresh read authority. Confirm live annual revision parity before expanding the scope.
5. Stop on interruption. Pending reservations and overlapping publications can prevent restoration before linking. Linked originals are skipped. A missing local checkpoint cannot prove remote writes did not commit. Compare remote state before requesting any eligible restore or forward repair. Never promise rollback.
