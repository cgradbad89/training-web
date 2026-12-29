---
name: tw-handoff
description: Checkpoint Training Web work and prepare a privacy-safe restart or management handoff with exact evidence and next actions.
---

# tw-handoff

Use [checkpoint template](../../../docs/program/status/TEMPLATE.md) in your designated workstream status record. Record workstream/milestone, UTC and Eastern timestamp, objective, authorization, writer, branch/worktree, base and last verified implementation SHA, engineering/operational status, work and paths, actual tests, evidence, limitations, dependencies, decisions and next executable action. Include PR/head where available and distinguish dirty, local committed, remote visible and merged progress. Verify referenced SHA before sharing; derive status commit rather than predicting its future SHA.

On restart reconcile dirty state, refs, open PR and changed instructions before resuming. Confirm explicit ownership transfer and outstanding conflicts. Use Git show by exact SHA for cross-worktree visibility, with no checkout or merging another worktree. Keep progress concise, no secrets, raw owner data, private Garmin identifiers or recovery material. Summarize unresolved owner decisions, skipped checks and natural evidence with a next action. Report using [CLAUDE.md](../../../CLAUDE.md) format at session end.
