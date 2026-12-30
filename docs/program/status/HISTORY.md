# HISTORY workstream checkpoint

- Workstream: GAR-HISTORY-TARGETED-01
- Milestone: Decision 1, scoped engineering and preparation
- Updated UTC: 2026-12-30T09:34:47+00:00
- Updated Eastern: 2026-12-30T04:34:47-05:00
- Objective: Enforce one bounded delegation, verify the reviewed inventory and return for a separate destructive decision.
- Scope and authorization: John authorized #197 and one engineering merge, then bounded inspection, separate preparation and verification for 48 hours from receipt. No workout or control writes.
- Owner: Existing GAR-HISTORY-FINAL desktop session, sole designated operator
- Branch: codex/gar-history-targeted-01
- Worktree: training-web-worktrees/gar-history-targeted-01
- Base SHA: 69a02da3345c088c859f1b454fbd16e97e5fa965
- Last verified implementation SHA: 69a02da3345c088c859f1b454fbd16e97e5fa965
- Engineering status: Tested
- Operational status: In progress
- Work completed: #197 merged with the exact approved tree. Single-use delegation, local approval interlock and isolated tests prepared. Derive this engineering commit from Git.
- Changed paths: .agents/skills/tw-garmin-safety/SKILL.md, PRD.md, docs/garmin/GAR-R1-03-D27.md, docs/garmin/GARMIN_DATA_CONTRACTS.md, docs/program/DECISIONS.md, docs/program/PROGRAM.md, docs/program/status/HISTORY.md, tools/garmin-hosted/d29TargetedApproval.mts, tools/garmin-hosted/d29TargetedApproval.test.ts
- Tests and actual results: Isolated Node 24 baseline 7,435 passed and 171 skipped. Focused 156/156 passed including 24 new tests. Validate and post-build each 7,459 passed, 171 skipped, 0 failed, 7,630 across 519 files. Worker 111 passed, no skips. Build, typecheck, lint (92 warnings, 0 errors), direct fixture typecheck and lint, D27 probes, framework and whitespace passed. Shared CLAUDE.md count reserved for coordinator.
- Evidence references: [Single-use procedure](../../garmin/GAR-R1-03-D27.md#gar-history-targeted-01-single-use-delegation), [contract](../../garmin/GARMIN_DATA_CONTRACTS.md#targeted-approval-evidence), [history preparation](../../garmin/GAR-HISTORY-FINAL.md) and private owner evidence.
- Remaining limitations: Local guard checks consistency. The operator must authenticate the actual owner message, call the interlock separately and independently reconcile observed state. No runtime, app, UI, credential or service contract changes.
- Dependencies and blockers: Require verified encrypted custody and coordination before live preparation. A merge cannot establish current identity, state, sources or proof.
- Owner decisions: Decision 1 confirmed. No Decision 2. Per-command human stops are superseded only as specified in the linked exception.
- Next executable action: Verify integrated delivery, then check the private clock, scope and evidence. Stop at a complete Decision 2 card or report blocking exceptions. Never infer consent from an earlier goal.

## Previous offline checkpoint

[PR #197](https://github.com/cgradbad89/training-web/pull/197) preserved the previous results at `bb940575dde4bc0e47b3960718ad1c93e986335e`. The table records that historical scope. The targeted exception above supersedes earlier authorization guidance only for the named run.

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
