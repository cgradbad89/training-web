# Training Web autonomous engineering

John owns product direction, material design, visual acceptance, main merges, releases, consequential data operations and permissions. ChatGPT coordinates priorities and reviews evidence. Codex owns authorized local engineering and reports observable results. The repository is the durable source for coordination. The private operations ledger remains authoritative for its private evidence.

Read [AGENTS.md](../../AGENTS.md), [CLAUDE.md](../../CLAUDE.md), [PRD.md](../../PRD.md) and [PROMPT_RULES.md](../../PROMPT_RULES.md) before using this framework. Current owner instructions control scope, then applicable repo instructions, approved requirements, verified evidence and historical proposals in that order. Raise material conflicts to John. A later release supersedes an earlier delivery status without rewriting product decisions.

## Start or resume

1. Confirm the native goal objective and exact specification in [goals](goals/). Confirm the skills exist and have been discovered in the active checkout. Read the designated status file and current [roadmap](ROADMAP.md).
2. Check `git status --short --branch`, `git worktree list`, `git fetch origin main` and `git rev-parse origin/main`. Inspect PR heads/checks and branch ownership. Start from freshly verified main in the assigned isolated worktree. If it exists, inspect its branch, dirty state and checkpoint before using it. Confirm no other writer owns the assignment. Never reset or clean unrelated work.
3. Reconcile verified evidence with the roadmap. Select the highest priority approved milestone with completed prerequisites and available authority. Skip evidence-backed completed work unless a changed baseline requires targeted regression. Work independently around blocked tasks. Resolve ordinary defects and record checks.
4. Establish measurable acceptance, implement within owned paths, run relevant isolated tests and required full gates, inspect the complete diff, record the checkpoint. Continue automatically. After three consecutive failures of the same gate, record sanitized full error, stop that affected work and continue independent milestones. Avoid unchanged retries.
5. When engineering and verification are exhausted, prepare one consolidated decision package for remaining owner approvals or natural evidence. Record all actual outcomes and use the repository report format.

## Authorization

| Class | Operations | Authority |
|---|---|---|
| Routine | read repo, Git inspection/fetch, isolate branch/worktree, in-scope changes, ordinary fixes, invented fixtures, isolated browser checks and screenshots, documentation | Explicit goal scope and existing permissions |
| Delivery | explicit-path staging, commits after required gates, push assigned branch, one review PR and checks | Explicit assignment authorization |
| Owner | new feature, material design/architecture, wider scope, merge, release, private production reads, live Garmin acquisitions, Sync Now, real backup, remove/replace/link/backfill, schedule, IAM/credentials, rules/indexes | Separate exact owner authorization for operation, environment, scope and timing; honor repository prohibitions |
| Forbidden shortcuts | protected-main bypass, treating tests as approval, blanket reuse of old authority, clearing receipts/guards, real credentials in fixtures, Full Access for convenience, uncoordinated edits | Never |

A single named production operator is required for each separately authorized live window. Confirm with John and other workstreams before entering it. A calendar/Markdown claim is advisory; ownership and authorization must be explicitly confirmed. Live operations stay dormant unless separately authorized. Scope for one historical group cannot authorize another.

For the explicitly launched [GAR-HISTORY-TARGETED-01 exception](../garmin/GAR-R1-03-D27.md#gar-history-targeted-01-single-use-delegation) only, the designated history session may act under two bounded owner decisions. Each group needs explicit inclusion in the reviewed manifest. A pilot pass releases only listed subsequent groups inside the grant. No other writer or goal inherits it.

## Ownership and coordination

John designates a single program coordinator (initially the framework review owner) for PROGRAM, ROADMAP, DECISIONS, RELEASES and HANDOFF. UI, Garmin and History each have one designated branch writer for their own status file and explicitly claimed implementation paths. See [environment inventory](ENVIRONMENT.md). New writer requires explicit handoff including current commit, dirty state, pending actions and scope. A session ending unexpectedly leaves ownership uncertain until reconciled; never infer inactivity from timestamps or worktree existence.

All PRD, CLAUDE, AGENTS and PROMPT_RULES edits, shared types, reporting utilities, Garmin contracts, shared navigation and design primitives require serialized ownership with the relevant domain writer and coordinator. Before changing shared paths, compare base and current main using `git diff --name-only BASE..origin/main`, inspect open PR file lists and ask the coordinator to resolve overlaps; integrate other accepted changes transparently. Required PRD updates belong with their implementation commit. If main or the task branch advances unexpectedly, checkpoint, inspect the new commits and preserve accepted changes. Revalidate the integrated head before delivery.

Use distinct worktree-local dependency/build output, unique localhost ports and browser profiles, synthetic demo Firebase/emulator namespaces, no inherited owner env or authenticated browser sessions, task-specific temporary evidence folders and distinct disposable Docker image/container names in the approved local context. Check which ports/contexts are already in use; avoid stopping existing services. Use inherited OS outbound denial for app tests including workers; loopback only for synthetic fixtures. No real data or credentials in developer artifacts.

## Evidence and progress visibility

Use the [checkpoint template](status/TEMPLATE.md) at each meaningful milestone and before interruption. The checkpoint current SHA means last verified implementation SHA; derive the status commit by Git. Save dirty checkpoints in your own worktree even when gates prevent a commit. After gates pass, stage explicit paths, commit and push only if authorized. Main remains protected.

A coordinator can inspect `git show refs/heads/BRANCH:docs/program/status/UI.md` for local committed status, or after authorized fetch use `git show refs/remotes/origin/BRANCH:docs/program/status/UI.md`. Resolve the ref with `git rev-parse`; substitute the owned status path. Inspect `git show SHA:path` and PR head without checkout or merge. A dirty status file is only local to its worktree, a commit may be local only, a verified remote ref makes it remotely visible, and main reflects reviewed merged work. ChatGPT consumes accessible PR/files at exact SHA or sanitized handoff; session contents and uncommitted files require explicit sharing.

Report separate engineering and operational states using Proposed, Approved, In progress, Implemented, Tested, In review, Merged, Deployed, Production-verified, Awaiting natural evidence, Awaiting owner decision, Blocked, Deferred and Closed. Specify target behavior, revision, environment, evidence and unverified gaps. A passing preview or deployment confirms only that check.

## Validation and delivery

Use current package scripts and [CLAUDE.md](../../CLAUDE.md). At this baseline `npm run validate` runs typecheck, lint, app tests, worker tests and build; run the required post-build `npm test` under the same isolation. Use the pinned hosted check `node tools/garmin-hosted/check-d27-runtime.mjs` after dependency install with approved local Docker context and linux/amd64. See [D27](../../docs/garmin/GAR-R1-03-D27.md). Verify actual counts and skipped tests, build, whitespace, and CI/preview at exact head. Record baseline discrepancies. Never lower thresholds. Review the staged diff for agreed scope, secrets, private evidence and conflicts. Owner retains merge and deployment decisions.

Run `python3 tools/program/verify.py` for framework structure, scenario and local Git fixture checks. The [visual example](examples/visual.html) demonstrates fixture comparison. Review the [launch and restart guide](HANDOFF.md).
