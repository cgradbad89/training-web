# Native Codex capabilities

Verified during TW-AUTO-01 on December 29, 2026. Local CLI reports 0.162.0. Desktop build/model picker was not inspected. This assignment started with an active native Goal and a referenced objective. The current-thread goal inspection returned active, objective, elapsed/token usage, and no requested budget. Do not create a second goal to test the first.

| Capability | Evidence and supported use |
|---|---|
| Creation and inspection | This desktop thread actually received a native goal and exposed current objective/status through get_goal. Submit the documented `/goal` objective on supported desktop models. |
| Objective updates | Current-thread tool exposes status updates only. Official CLI supports goal editing; desktop controls may differ. Steer the active goal with an owner message and inspect the objective/control UI. |
| Interruption and continuation | Native current-thread pause is owner controlled; platform resumes a paused goal. Actual interruption/recovery and automatic continuation across turns require subsequent observation. Restart from branch checkpoint if a fresh thread is required. |
| Completion | Goal tool permits status complete only when objective achieved. No simulated execution or nested goal was used. |
| Budgets/limits | Current status exposes token and time usage, optional token budget; no budget was supplied. Usage limits may interrupt work; owner/system control continuation. |
| Skill format/discovery | Documented repository `.agents/skills/<name>/SKILL.md` YAML front matter name and description. Current loaded skill catalog predates the new files. Structural validation is possible here; actual refresh/discovery/invocation requires fresh session observation. |
| Explicit invocation | Official skills documentation supports `$skill-name` and interactive skill selection. Verify availability in actual checkout, and select by exact name. |
| Worktree instructions | Repo instruction discovery applies to active directory and ancestors; use correct checkout with root and nested instructions. Each worktree must contain the framework commit. Fresh-session discovery and refresh behavior remain to be tested. |
| Desktop vs CLI | Official CLI offers goal inspect, pause, edit, resume and clear; desktop can use Persistent mode on supported models. Do not presume identical slash subcommands. |
| Cross-session coordination | Git checkpoint/PR/handoff is supported. No evidence of automatic visibility into other sessions or guaranteed execution with the Mac offline. |

References: [Using Goals in Codex](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex), [Codex skills](https://developers.openai.com/codex/skills), [testing skills](https://developers.openai.com/blog/eval-skills-agents-sdk).

Fresh-session test after framework approval: verify target checkout contains these five skill directories and the exact goal file at the approved revision. In a dedicated desktop session, type `$` and choose tw-goal-manager and other required skills. Send a read-only ordinary prompt requesting the skill to identify its procedure and the checkpoint fields for an invented assignment. Verify the tool/UI shows skill selection or loading and the correct path; if unavailable, open a fresh session in the correct checkout, then repeat. If still unavailable, read each SKILL.md directly and use normal instructions/checkpoints, document the discovery limitation. Verify `/goal` is available and use the launch text only after this check. Do not launch an additional Goal simply to test detection.
