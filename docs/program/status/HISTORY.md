# HISTORY workstream checkpoint

- Workstream: GAR-HISTORY-FINAL
- Milestone: HIS-12
- Updated UTC: 2026-12-30T08:47:00+00:00
- Updated Eastern: 2026-12-30T03:47:00-05:00
- Objective: Prepare historical migration and verify continuity offline
- Scope and authorization: Owner launched offline engineering and one review PR. Only #193 approved for merge. No live operations.
- Owner: GAR-HISTORY-FINAL, continuing sole history writer from GAR-HISTORY-02
- Branch: codex/gar-history-final
- Worktree: training-web-worktrees/gar-history-final
- Base SHA: 92e9da7314fa3f61e53fdddcbe3f1c6fdcb57581
- Last verified implementation SHA: 17d965297647c649290a2bd9c465b113694e26d1
- Engineering status: Tested
- Operational status: Awaiting owner decision
- Work completed: Merged #193 after integrating #194. Reproduced the retained union, prepared private decisions and tested continuity with invented records.
- Changed paths: tools/garmin-hosted/d29HistoryContinuity.test.ts, docs/garmin/GAR-HISTORY-FINAL.md, docs/program/status/HISTORY.md
- Tests and actual results: Node 24.19, synthetic Firebase and OS outbound denial. Focused 294/294 including six new tests. Validate and post-build each 7,435 passed, 171 skipped, 0 failed (7,606 across 518 files). Worker 111 passed, 0 skipped or failed. Build, typecheck, lint (92 warnings, 0 errors), direct test lint and typecheck, pinned D27 publisher and worker, framework and diff checks passed.
- Evidence references: #193, GAR-HISTORY-01 retained evidence, private owner package offline only, [handoff](../../garmin/GAR-HISTORY-FINAL.md), [merged checks](https://github.com/cgradbad89/training-web/actions/runs/52712651100). Derive the subsequent review head from Git and check its PR separately.
- Remaining limitations: Partial historical source coverage. No new live qualification. No GAR-HISTORY-03 report located.
- Dependencies and blockers: HIS-05 and HIS-06 dormant. Require fresh exact approvals and a named operator.
- Owner decisions: Review engineering separately. Approve only scoped inspection first if pursuing the pilot.
- Next executable action: Publish the tested branch and verify both checks on its exact head. Owner review only. On restart resolve the remote PR head and read the checkpoint before any action.

| Milestone | Evidence and outcome |
|---|---|
| HIS-01 | Accepted 281eb14, integrated #194 at d06d4b3, both required checks green. Squash 92e9da7 has the same tree. |
| HIS-02 | Fresh 166/166 on merged source. Independent prepare and verify, stale and mismatched proofs, hidden-first order, interrupted undo and reservation, publication and link holds passed. |
| HIS-03 | Retained comparison reproduced in memory with merged tools. Two prior observations missing from the later list remain accounted for. Source coverage partial. |
| HIS-04 | Owner-only decision package prepared. Pilot is for fresh read review only. HIS-05 and HIS-06 dormant pending separate exact approvals. |
| HIS-05 | Dormant. No live read, real backup or mutation authorized. |
| HIS-06 | Dormant. Requires pilot and separate reconciliation authority. |
| HIS-07 | Six missing candidates split into three prospective searches. Require approval per identity and recheck claims separately from discovery. |
| HIS-08 | All eight groups itemized privately. Preserve independent non-run credit, exclusions and discrepant identities. Separate windows, reserve and conditional recovery recorded. |
| HIS-09 | Fixture retained the winning automatic shoe and credited mileage, one full derived match and stored completion from a hidden original. Independent strength link survived. |
| HIS-10 | One visible run and one independent session before and after. Annual source totals changed once, pace and mileage stable, aggregate revision changed, stale metrics withheld. |
| HIS-11 | Eastern Hub totals, planned distance conversion and Training 265 completion matched on the same invented parents before and after. |
| HIS-12 | Offline gates and decision package complete. Coordinator owns shared CLAUDE.md integration counts per UI handoff. Counts here apply only to this branch. No path conflict with #195 or #196. |
