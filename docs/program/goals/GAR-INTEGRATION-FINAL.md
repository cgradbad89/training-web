# GAR-INTEGRATION-FINAL

## Native Goal objective

Complete authorized offline Garmin integration engineering and evidence reconciliation, collecting separate real-world verification and product decisions.

Reference before starting: [PRD.md](../../../PRD.md), [CLAUDE.md](../../../CLAUDE.md), [AGENTS.md](../../../AGENTS.md), [PROMPT_RULES.md](../../../PROMPT_RULES.md), [PROGRAM](../PROGRAM.md), [ROADMAP](../ROADMAP.md), [status](../status/GARMIN.md), [capabilities](../CAPABILITIES.md).

Work type: Discovery, engineering implementation, validation and documentation; design evaluation against approved decisions. No new material product decisions. Recommended local desktop dedicated session, GPT-6.3 Astra High if available; verify picker, equivalent capable supported model otherwise. Resume existing owned session if valid; no duplicate writers. Branch `codex/gar-integration-final`, worktree `~/Desktop/Apps/training-web-worktrees/gar-integration-final`; if existing, confirm ownership and do not overwrite. Start from freshly verified origin/main containing all approved framework files. Required skills: `$tw-goal-manager`, `$tw-garmin-safety`, `$tw-release-manager`, `$tw-handoff`. Check discovery and read exact files before acting; ordinary instructions fallback until discovery verified.

## Authority and invariants

Upon John's explicit launch of this specification, routine repo inspection/fetch, isolated worktree/branch, in-scope engineering fixes, synthetic tests and browser, docs, explicit staging/commit/push and one review PR after required gates are authorized. John retains merging, releases, all real production reads/writes, consequential data operations, permissions and scope or material design decisions. No cloud config, scheduler, IAM, Firestore rules, external writes, paid services or other goals. This spec is dormant until explicit launch and verified framework synchronization.

Read [D27](../../garmin/GAR-R1-03-D27.md), [architecture](../../garmin/GARMIN_ARCHITECTURE.md) and [data contracts](../../garmin/GARMIN_DATA_CONTRACTS.md). Inspect `tools/garmin-hosted`, `tools/garmin-private-worker`, `src/lib/garmin`, `src/services` and relevant utils/tests. Reconcile GAR-DRIFT-02 and GAR-METRICS-05B reports, and later GAR-DRIFT-03/05C if available. Preserve receipt/claim/publication identity, exact generation/revision, staged v4 compatibility, separate parent drift and closed d27Metrics, measured coverage, active energy semantics, reserve zones, streamed versus fallback load, existing quotas and scheduler. No additional automatic acquisition, costs, forced import, Sync Now or new exercise solely for evidence. Optional measurements require product approval before implementation or activation. Initial goal grants no production operations; future exact read-only authorization may coordinate natural calorie and drift checks, but acceptance remains separate.

Relevant verified entry points: [publisher](../../../tools/garmin-hosted/d27Publisher.mts), [parent drift qualification](../../../src/lib/garmin/d27HrDrift.server.ts), [shared drift calculation](../../../src/utils/garminHrDrift.ts). Preserve qualified halves, no interpolation across gaps and no new routine acquisition.

## Ordered milestones

Priorities follow row order among executable milestones. Dependencies mean evidence-backed completion. All rows have designated writer GAR-INTEGRATION-FINAL subject to confirmed ownership. A natural row requires natural evidence and separate read authority; an owner row is dormant until exact approval. Independent work continues.

| ID | Dependencies | Authorization | Outcome | Completion evidence |
|---|---|---|---|---|
| GAR-01 | - | routine | Reconcile merged, deployed and real behavior | Exact reviewed/merged/deployed refs, release and missing evidence |
| GAR-02 | GAR-01 | routine | Review HR drift publisher evidence and compatibility | Retain qualified halves contract, serving evidence, natural gap |
| GAR-03 | GAR-02 | routine | Prepare bounded natural calorie/drift acceptance | Two separate checklists and scope; no real access |
| GAR-04 | GAR-01 | routine | Audit metric coverage across activity types | Implemented vs qualified vs activated vs observed matrix |
| GAR-05 | GAR-04 | routine | Qualify supported additional energy kinds offline | Synthetic eligibility/units/compatibility tests; activation decision |
| GAR-06 | GAR-04 | routine | Verify per-mile HR, splits and device laps | Qualified coverage and gaps; no rejection for unusable laps |
| GAR-07 | GAR-04 | routine | Verify elevation, routes and GPS gaps | Measured segments, unavailable gaps, no fabricated path |
| GAR-08 | GAR-04 | routine | Verify efforts, records and zone coverage | Canonical identity and profile basis with fixture evidence |
| GAR-09 | GAR-04 | routine | Assess optional available measurements | Proposal with coverage/cost/authority; no feature implementation |
| GAR-10 | GAR-06,GAR-07,GAR-08 | routine | Validate exports and cross-app consistency | Synthetic comparison, no real exports or external mutations |
| GAR-11 | GAR-05,GAR-10 | routine | Operational and cost regression | Existing acquisition budgets, schedule, staged and rollback safety |
| GAR-12 | GAR-03,GAR-09,GAR-11 | routine | Release recommendation and gaps | Full gates, distinct natural drift/calorie acceptance decisions |
| GAR-13 | GAR-03 | natural | Separately authorized automatic outdoor-run calorie readback | Valid original FIT policy, profile/binding, v4 exact settled projected active kcal |
| GAR-14 | GAR-03 | natural | Separately authorized qualifying natural drift readback | Exact parent/claim identity, qualified halves, published value and display |

## Validation, checkpoints and completion

See PROGRAM for coordination, isolation and three-failure policy. Review shared-file ownership before edits; refresh main and PRs, integrate accepted changes, preserve other work. Run focused tests, `npm run validate` (typecheck, lint, tests, worker, build), `npm test` after build; use synthetic Firebase settings and OS outbound denial inherited by workers. Run pinned hosted `node tools/garmin-hosted/check-d27-runtime.mjs` in approved local context and `git diff --check`. Check current scripts and instructions. Record precise counts, skips and failures. Review explicit staged paths, commit only after gates, push assigned branch and open one review PR, verify exact head CI and normal preview. No merge or promotion.

Checkpoint [template](../status/TEMPLATE.md) per milestone and interruption. Recover from own current dirty state, base and commit; compare remote ref and current approval. Use sanitized artifacts and evidence pointers; do not publish private logs. After three consecutive same-gate failures, hold affected milestone, report complete sanitized error, proceed with independent work.

Complete all independent engineering and local verification; GAR-13/14 remain awaiting natural evidence and specific owner read authorization when applicable. Record each independently; never force import. Consolidate activation or release decisions.

Deliver milestone outcomes, evidence paths and revisions, status/owner decisions, exact tests and build/skips, PR/checks and operational boundary, restart next action and repository-required CLAUDE output. No downstream goal launch.

## Copy-ready launch

```
/goal GAR-INTEGRATION-FINAL: Complete authorized offline Garmin integration engineering and evidence reconciliation, collecting separate real-world verification and product decisions. Read docs/program/goals/GAR-INTEGRATION-FINAL.md and required reference header. Use $tw-goal-manager $tw-garmin-safety $tw-release-manager $tw-handoff. Follow the specification's authority, ordered milestones, isolation, validation, checkpoints and completion boundaries. Verify framework files/skills in the approved checkout before executing. Continue independent authorized work until completion or genuine owner decisions; do not merge or deploy.
```
