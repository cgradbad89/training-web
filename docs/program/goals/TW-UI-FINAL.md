# TW-UI-FINAL

## Native Goal objective

Correct approved UI behavior and complete cross-page synthetic and visual acceptance, collecting remaining live/device or owner decisions.

Reference before starting: [PRD.md](../../../PRD.md), [CLAUDE.md](../../../CLAUDE.md), [AGENTS.md](../../../AGENTS.md), [PROMPT_RULES.md](../../../PROMPT_RULES.md), [PROGRAM](../PROGRAM.md), [ROADMAP](../ROADMAP.md), [status](../status/UI.md), [capabilities](../CAPABILITIES.md).

Work type: Discovery, engineering implementation, validation and documentation; design evaluation against approved decisions. No new material product decisions. Recommended local desktop dedicated session, GPT-6.3 Astra High if available; verify picker, equivalent capable supported model otherwise. Resume existing owned session if valid; no duplicate writers. Branch `codex/tw-ui-final`, worktree `~/Desktop/Apps/training-web-worktrees/tw-ui-final`; if existing, confirm ownership and do not overwrite. Start from freshly verified origin/main containing all approved framework files. Required skills: `$tw-goal-manager`, `$tw-visual-acceptance`, `$tw-release-manager`, `$tw-handoff`. Check discovery and read exact files before acting; ordinary instructions fallback until discovery verified.

## Authority and invariants

Upon John's explicit launch of this specification, routine repo inspection/fetch, isolated worktree/branch, in-scope engineering fixes, synthetic tests and browser, docs, explicit staging/commit/push and one review PR after required gates are authorized. John retains merging, releases, all real production reads/writes, consequential data operations, permissions and scope or material design decisions. No cloud config, scheduler, IAM, Firestore rules, external writes, paid services or other goals. This spec is dormant until explicit launch and verified framework synchronization.

Use approved PRD and dated prototype/design evidence, [UI redesign docs](../../ui-redesign/TW-UI-03A.md), [Health and metrics contracts](../../garmin/GARMIN_DATA_CONTRACTS.md), and actual routes under `src/app/(app)`, components, hooks and utils. Reconcile TW-UI-ACCEPTANCE-01 if available. Correct approved behavior using existing primitives; no major redesign or new function. One effective workout once; preserve source, coverage, corrected/recorded values, no inferred zeros, future actuals or unsupported causal claims. Keep approved plan matching, race, pace and date semantics. Local browser only with synthetic data and isolated startup; production authentication can trigger mutations. Real iPhone Safari Back/swipe and visual acceptance require actual evidence/owner. Compare approved prototype FR/FA/FIN IDs, audit dispositions and metric register; do not treat pending proposals as approvals.

Relevant verified entry points: [mobile navigation](../../../src/components/layout/MobileTabBar.tsx), [unsaved changes](../../../src/hooks/useUnsavedChanges.ts), [matching](../../../src/utils/planMatching.ts), [HR targets](../../../src/utils/hrTarget.ts). Discover page-specific components and focused tests from the current checkout.

## Ordered milestones

Priorities follow row order among executable milestones. Dependencies mean evidence-backed completion. All rows have designated writer TW-UI-FINAL subject to confirmed ownership. A natural row requires natural evidence and separate read authority; an owner row is dormant until exact approval. Independent work continues.

| ID | Dependencies | Authorization | Outcome | Completion evidence |
|---|---|---|---|---|
| UI-01 | - | routine | Reconcile prior audit, prototype, merged PRs and current backlog | Evidence matrix with accepted vs outstanding behavior |
| UI-02 | UI-01 | routine | Audit desktop/mobile navigation, Safari Back and gesture behavior | Reproducible synthetic browser flows; physical device gap explicit |
| UI-03 | UI-01 | routine | Correct responsive and enlarged text including known 320 px overflow | No clipping at 320/390/768/1280/1440 and 100/150/200% text; keyboard access |
| UI-04 | UI-01 | routine | Dashboard, run/workout details and drill through | Source/units, coverage, route/HR/lap detail, and Workouts modal consistency with fixtures |
| UI-05 | UI-01 | routine | Calendar, Plans and Plan Insights | Pending/future/elapsed, canonical matching and row focus; Back |
| UI-06 | UI-01 | routine | Annual Insights and Training Quality | Revisions, exclusions, metric eligibility, accessible chart values |
| UI-07 | UI-01 | routine | Health, Garmin freshness and missing values | Zeros/missing/stale distinct; supported measured coverage and dates |
| UI-08 | UI-01 | routine | Races, records and source labels | Canonical effective records, measured provenance and confirmed goal/finish |
| UI-09 | UI-02,UI-03 | routine | Accessibility and dark-mode defects | Keyboard focus, labels, chart alternatives, contrast and both themes |
| UI-10 | UI-02 | routine | Editing, saves and navigation protection | Unsaved changes, failure/retry and Back tests with fixtures |
| UI-11 | UI-04,UI-05,UI-06,UI-07,UI-08,UI-09,UI-10 | routine | Cross-page regression | Same fixture totals across pages, including Personal Insights, Shoes, Routes, Settings and Coach navigation; full gates passed |
| UI-12 | UI-11 | routine | Consolidated visual acceptance evidence | Interactive HTML with reproducible screenshots and review findings |

## Validation, checkpoints and completion

See PROGRAM for coordination, isolation and three-failure policy. Review shared-file ownership before edits; refresh main and PRs, integrate accepted changes, preserve other work. Run focused tests, `npm run validate` (typecheck, lint, tests, worker, build), `npm test` after build; use synthetic Firebase settings and OS outbound denial inherited by workers. Run pinned hosted `node tools/garmin-hosted/check-d27-runtime.mjs` in approved local context and `git diff --check`. Check current scripts and instructions. Record precise counts, skips and failures. Review explicit staged paths, commit only after gates, push assigned branch and open one review PR, verify exact head CI and normal preview. No merge or promotion.

Checkpoint [template](../status/TEMPLATE.md) per milestone and interruption. Recover from own current dirty state, base and commit; compare remote ref and current approval. Use sanitized artifacts and evidence pointers; do not publish private logs. After three consecutive same-gate failures, hold affected milestone, report complete sanitized error, proceed with independent work.

After first corrected milestone, checkpoint before/after captures and tests for independent review; continue other authorized work. Final completion: all authorized engineering and synthetic verification complete, physical-device/live and material visual acceptance items explicitly collected.

Deliver milestone outcomes, evidence paths and revisions, status/owner decisions, exact tests and build/skips, PR/checks and operational boundary, restart next action and repository-required CLAUDE output. No downstream goal launch.

## Copy-ready launch

```
/goal TW-UI-FINAL: Correct approved UI behavior and complete cross-page synthetic and visual acceptance, collecting remaining live/device or owner decisions. Read docs/program/goals/TW-UI-FINAL.md and required reference header. Use $tw-goal-manager $tw-visual-acceptance $tw-release-manager $tw-handoff. Follow the specification's authority, ordered milestones, isolation, validation, checkpoints and completion boundaries. Verify framework files/skills in the approved checkout before executing. Continue independent authorized work until completion or genuine owner decisions; do not merge or deploy.
```
