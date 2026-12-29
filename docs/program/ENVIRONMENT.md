# Environment and ownership snapshot

Verified 2026-12-29 on owner's Mac. Repository cgradbad89/training-web, origin/main 8a25566c228f72c6e1813f47e4c8628f294a14fb after fetch. Owner checkout on hub/glance-training-targets at c63bae2033bccfe01c637f40363794ae7156cb36, with untracked owner artifacts. Preserve it and all existing worktrees. New isolated assignment codex/tw-auto-01 at training-web-worktrees/tw-auto-01, initially same main SHA.

Paths below are relative to the existing worktree parent unless noted. Worktree presence and branch tip establish repository state only. Session activity and owner availability remain unknown; coordinate before touching any assigned path.

| Assignment | Branch / worktree | Last verified commit | Review and delivery | Potential conflict |
|---|---|---|---|---|
| TW-AUTO-01 | codex/tw-auto-01 / tw-auto-01 | 8a25566 baseline | new framework | program files; shared instructions if required |
| Hub | hub/glance-training-targets / owner checkout | c63bae2 | upstream branch gone; no new inference | shared reporting and Hub API |
| GAR-HISTORY-02 | codex/gar-history-02 / gar-history-02 | 610c435 | #193 open exact head; local gates reported and GitHub build/Vercel/preview comments SUCCESS | Garmin contracts, owner tooling, CLAUDE |
| TW-ANNUAL-02 | codex/tw-annual-02 / tw-annual-02 | 9f4ddee | #192 merged 6e1988c | Annual and shared reporting |
| GAR-DRIFT-01 | codex/gar-drift-01 / /private/tmp/training-web-gar-drift-01 | d909d02 local; reviewed cb910d7 | #191 merged 8a25566 | metric types, drift, quality |
| GAR-DRIFT-02 | detached /private/tmp/training-web-gar-drift-02-release | 8a25566 | rollout report PASS, natural evidence open | production operator |
| TW-GAR-RELEASE-02 | detached /private/tmp/training-web-tw-gar-release-02 | cb910d7 | release report main 8a25566 | production operator |
| GAR-HISTORY-01 | detached / gar-history-01 | e1a36b9 | reconciliation report; pilot awaiting authority | historical tooling |
| TW-QUALITY-03 | codex/tw-quality-03 / tw-quality-03 | 450e3b8 | #190 merged | quality/shared analytics |
| TW-HEALTH-02 | codex/tw-health-02 / tw-health-02 | 505050b | #187 merged | Health/shared design |
| GAR-METRICS-01/02/03A | corresponding codex branches and worktrees | f61aaeb / 3f4785a / 7a7e213 | #186/#188/#189 merged | metric and hosted contracts |
| GAR-HISTORY-03, TW-UI-ACCEPTANCE-01, GAR-METRICS-05C, GAR-DRIFT-03 | unknown | unknown | no separate completion report located in inspected project directory and named evidence roots; DRIFT-02 report mentions prospective verification | confirm before new assignment |

Evidence: fresh Git fetch, worktree list and GitHub recent PR list (#182–193), Dec 29 management handoff, named local release/history/drift reports and prototype register. Older UI/prototype worktrees remain intact; use `git worktree list --porcelain` and `gh pr list --state all` to regenerate complete inventory; never infer active sessions from them. No change to existing worktrees.

Reference availability: owner checkout predates root AGENTS and PROMPT_RULES; both tracked in verified main. Both requested management documents (Training-Web-Garmin-Migration-and-UI-Handoff-2026-12-29.md and Training-Web-Garmin-and-UI-Finalization-Audit-2026-12-26.md), prototype DESIGN_SPEC, PRODUCTION_ACCEPTANCE_REGISTER, AUDIT_DISPOSITION, METRIC_REGISTER, GM_TRACEABILITY, REVIEW and README, prototype HTML/archives, and named local evidence locations are present. Local GAR-DRIFT-02 report and ledger entry independently corroborate serving source; GAR-HISTORY-01 REPORT/TRIAL/VALIDATION and GAR-HISTORY-02 REPORT establish the observed inventory and safeguards. Private ledger is read-only. Relevant later reports were not found in those inspected locations. Exact private paths remain in John's task brief; no real identifiers or raw private operational evidence were copied. Project data and credentials were excluded from artifacts.

Resources: CLI Node default v26.7.0, pinned Node 24 and Node 22 installed; use documented Node 24 isolation for local app/hosted tests, CI Node 22. Docker contexts default and colima-garmin-qual-local exist; use verified local context only. Allocate unique ports, temp prefixes, browser profiles and emulator namespace per [program rules](PROGRAM.md); worktree-local .next and node_modules. Existing profile and port occupancy are dynamic, check immediately before launching. No existing sessions stopped.

## Registered worktree reference inventory

Source: Git worktree porcelain, observed December 29. Branch/HEAD is the last verified local commit; PR/delivery status for the relevant current assignments is above. For other registrations, PR/activity state is unverified and path ownership remains with its original assignment. Flags describe Git registration only.

| Worktree | Branch or detached | Local HEAD | Registration |
|---|---|---|---|
| `~/Desktop/Apps/training-web` | `hub/glance-training-targets` | `c63bae2033bccfe01c637f40363794ae7156cb36` | registered |
| `/private/tmp/garmin-hk-link-local` | `detached` | `ce6dc9af35529fb19a0137202c276941df2591a6` | prunable |
| `/private/tmp/garmin-hosted-seam` | `detached` | `11e158192cd1b82a350b52b317ec16553e942425` | prunable |
| `/private/tmp/training-shoe-rules` | `codex/show-retired-shoe-history` | `ee33238f329daf7d20b4fedd58c401225c0480d2` | prunable |
| `/private/tmp/training-web-gar-drift-01` | `codex/gar-drift-01` | `d909d022354a391939b97e9f51a4245f3ad01e26` | registered |
| `/private/tmp/training-web-gar-drift-02-release` | `detached` | `8a25566c228f72c6e1813f47e4c8628f294a14fb` | registered |
| `/private/tmp/training-web-gar-workout-02` | `codex/gar-workout-02` | `9d34959ad2a6b180aa78c6502bd44925eb6ac4dc` | prunable |
| `/private/tmp/training-web-garmin-docs-20261203` | `codex/garmin-daily-health-docs-20261203` | `5ed5d6f70efcc64175aaa279fd8a8d37ba2ef356` | prunable |
| `/private/tmp/training-web-garmin-p08a` | `codex/garmin-p08a` | `ea39de8d040b6c558ade7daa86dd255f0e4a969d` | prunable |
| `/private/tmp/training-web-garmin-reconciliation-audit` | `codex/garmin-daily-health-reconciliation-audit` | `03941de081aad63cc56d46d7e64cd2f5f8a7aea1` | prunable |
| `/private/tmp/training-web-tw-gar-release-02` | `detached` | `cb910d77788a82b2627eddb656538c673068c454` | registered |
| `~/.codex/worktrees/be58/training-web` | `codex/tw-ui-01` | `e855adcb15515169e7b7e3c846dab10681d40a78` | registered |
| `~/.codex/worktrees/f433/training-web` | `codex/garmin-eligibility-integration` | `11e158192cd1b82a350b52b317ec16553e942425` | registered |
| `~/.codex/worktrees/garmin-visible-one/training-web` | `codex/garmin-visible-one` | `97e8154be1f1c70bcb47d79689fc89f8a6d56a19` | registered |
| `~/.codex/worktrees/tw-03a-fidelity/training-web` | `codex/tw-03a-fidelity` | `8b0ab3ac31fa93c04ea35b6d51a906b7242c4842` | registered |
| `~/.codex/worktrees/tw-03a-fixture-preview/training-web` | `codex/tw-03a-fixture-preview` | `0554cacc3ffb682a7520b7fc93ee3fd0570bdaab` | registered |
| `~/.codex/worktrees/tw-03a-phone-fidelity/training-web` | `codex/tw-03a-phone-fidelity` | `0e1a86d86d0ac6548fcde5e8fec9924ab6ea0901` | registered |
| `~/.codex/worktrees/tw-03a-reconcile/training-web` | `codex/tw-03a-reconcile` | `cd801a9618805fb0e2bc4276035964adb2610374` | registered |
| `~/.codex/worktrees/tw-03a-workout-return/training-web` | `codex/tw-03a-workout-return` | `b577a6988a93c59ccd1b222e07be93ff0f7fbaac` | registered |
| `~/.codex/worktrees/tw-ui-02a/training-web` | `codex/tw-ui-02a` | `970c430bbb271dbe391ca0bb1cafcea44ff535b3` | registered |
| `~/.codex/worktrees/tw-ui-02b/training-web` | `codex/tw-ui-02b` | `ebc3277287e531dbec1a6409c0c916ecea5f83e7` | registered |
| `~/.codex/worktrees/tw-ui-02c/training-web` | `codex/tw-ui-02c` | `a45313cdfb0fb4a9753146d6faea64bb98ee5cb3` | registered |
| `~/.codex/worktrees/tw-ui-03a/training-web` | `codex/tw-ui-03a` | `965ac6e9c299d16d6bf5cccb5257a058a30e2fb6` | registered |
| `~/.codex/worktrees/tw-ui-03c/training-web` | `codex/tw-ui-03c` | `7812d7587e0c646c834fef580a3cf3f4965d1603` | registered |
| `~/.codex/worktrees/tw-ui-03d/training-web` | `codex/tw-ui-03d` | `aed18e1398ec10946a027fce4703ae6742532d08` | registered |
| `~/.codex/worktrees/tw-ui-04/training-web` | `codex/tw-ui-04` | `9d91e6f50e09b382b857d53862f585bd93c7323b` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-annual-redesign` | `feat/annual-redesign` | `a1c70704239925255f87df13158150ce458afdad` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-baseline` | `detached` | `2fe43ff73885b32fdebacc76148524083b4c7790` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-garmin-hiit-bikes` | `feat/garmin-hiit-bikes` | `655aad0a14963876f8e1fa92a5893cf60ebe5687` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-garmin-release-5429074` | `detached` | `5429074894a5b20e923ec42a49572defefd89147` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-garmin-release-654bf95` | `detached` | `654bf95dbb4bc240cac69f6da211e08e323cffa6` | registered |
| `~/Desktop/Apps/training-web-worktrees/closeout-week-score-context` | `fix/week-score-context` | `d19a1677376a2101e110ee5b4b0595c0c7ec86ec` | registered |
| `~/Desktop/Apps/training-web-worktrees/complete-1-health-fields-d30c` | `feat/health-fields-d30c` | `8c1f6a91639f11af772891a355a834b00439fda2` | registered |
| `~/Desktop/Apps/training-web-worktrees/complete-1-hidden-runs-c01` | `fix/hidden-runs-c01` | `cdc43b0a3452f25bc7ba2d355bd47f11a873c07e` | registered |
| `~/Desktop/Apps/training-web-worktrees/complete-1-safer-saving-c07` | `fix/safer-saving-c07` | `51ba67a42d87de9698e1ab55c3974d056eca816a` | registered |
| `~/Desktop/Apps/training-web-worktrees/complete-1-sync-status-c10` | `fix/sync-status-c10` | `915e8a7c00e3f6c2e107a5207e666b0403478d0b` | registered |
| `~/Desktop/Apps/training-web-worktrees/complete-1-training-quality` | `feat/training-quality` | `55b4e8122a746a83fa961e4ce879ddbba81059ad` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-d29b` | `gar-d29b-daily-health` | `672cc79c5b1a2f18d297005db2aacde2dbeea166` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-d29b-fix` | `gar-d29b-fix` | `b787287414becf00af5de035497aeab7bac68540` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-d29d` | `gar-d29d-replace-apple-runs` | `a8a0e6f05d56068e2814708663c4cb6c3fd74169` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-d31b-1` | `gar-d31b-1-run-readers` | `f3e149e9b979f60bb88e4cef389b80bf77e419eb` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-d31b-2` | `gar-d31b-2-all-runs` | `388894dd205cb85c0e0a6c2e305bf22c3c4d83c6` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-history-01` | `detached` | `e1a36b93bc85ed67af44677c07449768131b5f6b` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-history-02` | `codex/gar-history-02` | `610c4351f3d50f5b36b78b8e2d7b9f363207bdb6` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-laps` | `gar-laps-never-reject` | `40f8f1215d83428075156a6e038aab7183afddb4` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-01` | `codex/gar-metrics-01` | `f61aaeb9b43fb682253b2897d794f447d239b7c4` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-01-followup` | `detached` | `17f22618536aea3491b073fe341dfb6c6ec61868` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-02` | `codex/gar-metrics-02` | `3f4785a39a2395a4d491d8620deeb164155e4721` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-03-release-4b80398e` | `detached` | `4b80398e73b2aceaa5d74bb525bb8c5fa4790220` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-03-release-8cff7f40` | `detached` | `8cff7f4058526be8c63368bcf9a3bbf861552a0e` | registered |
| `~/Desktop/Apps/training-web-worktrees/gar-metrics-03a-hosted-runtime` | `codex/gar-metrics-03a-hosted-runtime` | `7a7e213f65196e0f893a43ffddc4d4bca43b447f` | registered |
| `~/Desktop/Apps/training-web-worktrees/garmin-audit` | `gar-d29a-investigation` | `822efed03bebf3231924d9df0e5d193b74c2eab5` | registered |
| `~/Desktop/apps/training-web-worktrees/release-garmin` | `detached` | `6e58ca419a816c4531c67ed7fa6b73bf243508a1` | registered |
| `~/Desktop/Apps/training-web-worktrees/rings-c04` | `fix/rings-health-c04` | `46328547b2486508c14fdf45aa36aa48306cfe7f` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-03b-fix-1` | `tw-03b-fix-1` | `106d12949c70f5f0af2d5a8dba932b17d74c0244` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-03b-fix-2` | `tw-03b-fix-2` | `5f66d79c628b989b4de08351d19aba0c15d47e37` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-03b-fix-3` | `tw-03b-fix-3` | `f9cccf2aebce679ab800a1dcdca1200e389bd9c1` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-03b-fix-4` | `tw-03b-fix-4` | `59f31cb99df5c4b2246990b3efea869b91a80576` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-03b-ui-foundations` | `codex/tw-03b-ui-foundations` | `f012e112a66199cc8f0eea09c10dece44c1bb6d5` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-annual-01` | `codex/tw-annual-01` | `e7e1f69140f22b8ed6234c2bdc17c6394e716645` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-annual-02` | `codex/tw-annual-02` | `9f4ddee6b04f62d3b6e8e3c0714ed1da81c78d7a` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-auto-01` | `codex/tw-auto-01` | `8a25566c228f72c6e1813f47e4c8628f294a14fb` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-health-02` | `codex/tw-health-02` | `505050b9acdc736b805808bc1b3ba84b8c5a708b` | registered |
| `~/Desktop/Apps/training-web-worktrees/tw-quality-03` | `codex/tw-quality-03` | `450e3b862d0c2d5220a6818d52379068540c206a` | registered |

Local listening-port inspection saw a current fixture server and another Node listener. Ports are allocated dynamically and neither existing process was stopped. Main/PR refs, branch state, ports and profile ownership must be refreshed by future assignments.

Verified PR #193 exact-head checks on recheck: Validate production build, Vercel and Vercel Preview Comments successful; PR remains OPEN. Current origin/main remained 8a25566. One designated production operator remains a future explicit owner assignment, not inferred from branch history.
