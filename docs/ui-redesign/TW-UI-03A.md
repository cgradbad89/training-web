# TW-UI-03A Plans, Calendar, Goals, Workout Session and Races

Local candidate stacked on independently reviewed UI-02C `a45313cdfb0fb4a9753146d6faea64bb98ee5cb3`. The controlling sources are TW-03A-HANDOFF-01 rev 1, the 03A product and production handoffs, and the immutable acceptance register. Frozen HTML SHA-256 `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`. Register SHA-256 `b67e50ec9f58cd06346a04e20312ae0d4b20ec73e19c282c5c65ea7efc574c43`.

## Local review evidence

| Scope | Behavior and synthetic evidence |
|---|---|
| Plans, PN01–PN09 | Running and workout plans retain their selector and active, draft and completed groups. Tiles show type, start date and selected state. The calendar opens the exact plan and its running-plan week, then returns to the originating day and focused control. Existing draft guard, lifecycle, editing, copy/export and writer paths remain in place. |
| Calendar, CL01–CL04 and FIN07 | Week, month and day detail use a single display projection of existing effective workouts, planned slots and recorded race dates. Filters apply to all three. Planned-run matching, recorded workout associations and their original dates use existing logic. An associated recording stays with its planned row. An ambiguous workout recording remains as a standalone actual on its recorded date. A same-date Apple recording, manual activity, multiple sessions and a race exercise the projection. Tests cover full, partial, missed, pending, upcoming and additional rows and the no-plan calendar. |
| Calendar navigation, FA02 and FIN07 | Calendar links use canonical run and race IDs. Workout links carry the existing route indices and exact entry ID. A linked entry stays exact after reordering within the day. A removed entry produces the unavailable view. Older positional links keep their existing behavior. Browser-like Back restores the calendar tab, week or month, category, selected day, inner scroll and focused originating row, including a delayed input case. A filtered-out or missing row falls back to the day close control or calendar heading. |
| Goals, GL01–GL06 | Existing running goals use the same effective run selection and calculation. The synthetic Plans test verifies correction, exclusion and cross-training separation at the Goals entry point. New goal types, archive coverage policy and race-goal methods require separate work. |
| Workout Session, PN06/PN07 and FA05 | Existing exercise order, prescriptions and session completion remain in place. Follow-along labels session-only set fields and reports a failed save while leaving the entries on screen. Sets, reps, weights and notes beyond existing records have no durable execution history. A verification test preserves the existing manual completion write and runs against a synthetic plan. |
| Races, RC01–RC08 | The calendar projects existing race dates onto their local civil dates. Race markers open and focus the exact existing race card after data loads. Existing date, goal, result, linking and confirmation paths remain in the Races surface. |

## Independent review remediation

Independent review of `b8889294263ec6abbab89ea6f761bd1d30625b16` at 2026-12-14 00:40:49 UTC found two defects. Calendar Back now restores the grid after the relevant inputs and rows settle, then restores the day pane and selected row. A user-selected date, view, category or scroll takes precedence over pending restoration. An offline Chromium fixture reproduced the original 228 px grid offset clamping to 112 px. The correction restored 228 px in the grid and 295 px in the day pane, with the originating row visible and focused. A missing row focuses the day Close control.

The calendar now suppresses an actual-only workout only when a single identifiable planned row receives its recording link. Same-day and cross-day conflicts and duplicate entry IDs leave the standalone recording visible once on its actual date. Existing plan completion status and saved links retain their original values. The existing dashboard projection and write paths retain their original behavior.

## Verification

- Production TypeScript passed. Repository lint reported 95 existing warnings and zero errors. Strict lint passed for the calendar components and reporting helpers.
- All 170 focused checks passed. The full application run passed 5,514 tests with 96 existing gated skips, and all 74 synthetic worker tests passed. The file-only Chromium fixture and application tests inherited outbound network denial.
- The exact credential-free webpack production build passed using offline Geist assets. Local Turbopack could not bind its font helper port under isolation. The standard Turbopack build remains required through the GitHub Quality Gate.

## Review boundaries and rollback

This increment covers dependency-ready presentation and leaves durable execution, new association storage, new goal/race formulas, contested historical counting, provider capabilities and Garmin activation gated. The earlier worktrees were preserved. Hosted GitHub and preview verification, visual comparison with production on device, and release acceptance are pending. Revert this remediation to restore the first UI-03A candidate. Revert that candidate afterward to return to the reviewed UI-02C state.
