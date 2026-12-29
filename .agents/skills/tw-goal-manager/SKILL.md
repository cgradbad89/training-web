---
name: tw-goal-manager
description: Execute or resume a Training Web native Goal by reconciling evidence, selecting authorized milestones and recording checkpoints.
---

# tw-goal-manager

Read the active goal, applicable repository instructions, [operating model](../../../docs/program/PROGRAM.md), [roadmap](../../../docs/program/ROADMAP.md), exact goal specification and your status checkpoint. Verify worktree and branch ownership, base, changed paths and PR head. Compare verified implementation and release evidence before selecting work.

Repeat a finite loop: select the highest-priority approved milestone with satisfied dependencies and authority; establish observable acceptance criteria; implement and validate; correct routine defects; checkpoint actual results and choose the next executable milestone. Each iteration must either complete a milestone, advance evidence, or record a specific blocker. Skip already satisfied work; changed inputs justify targeted regression. After three consecutive failures of the same gate, preserve sanitized errors and hold that gate; continue independent work. Never widen scope, assume skipped tests passed, treat plans as implementation, or close an operational acceptance from deployment alone.

Resume from dirty status, committed ref and remote ref, preserving other work. Reconcile if the branch advanced before modifying. Use the handoff template. Stop when all authorized acceptance is satisfied or only owner decisions, natural evidence or genuine blockers remain. Collect decisions in one package; never stop merely because an intermediate milestone passed.
